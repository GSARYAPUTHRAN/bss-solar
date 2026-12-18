-- ============================================================================
-- BSS Solar — A plant's full details, for the engineer (2026-12-21)
-- ----------------------------------------------------------------------------
-- 1. The equipment in detail, on service-only plants AND on BSS projects (all
--    optional, solar sense): the system type (on-grid / off-grid / hybrid),
--    the panel model or wattage and how many panels, the inverter model or
--    capacity, and the battery — whether there is one, its brand, model,
--    capacity (kWh or Ah, as written) and how many. The panel and inverter
--    BRANDS stay where they are (panel_brand, inverter_brand).
--
-- 2. Where the engineer reads a site, the new columns are appended:
--    service_tickets_list, service_plants_list and engineer_tickets() (DROP +
--    CREATE: its OUT columns grow; same grants).
--
-- 3. ticket_site_card(kind, id) and ticket_site_tickets(kind, id): one site's
--    full card and its latest tickets, for the new-ticket form once a site is
--    picked — for whoever may raise a ticket for it (ticket_site_options'
--    rule: the office and supervisors any site, a coordinator their own
--    projects). DEFINER, so a supervisor reads the site without the sales
--    tables, and no money.
--
-- Expand-only: nullable columns, appended view and function columns, new
-- functions. The previous build names none of them. Idempotent; safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The equipment
-- ---------------------------------------------------------------------------
alter table public.service_plants
  add column if not exists system_type text
    constraint service_plants_system_type_valid
    check (system_type is null or system_type in ('on_grid', 'off_grid', 'hybrid')),
  add column if not exists panel_model text
    constraint service_plants_panel_model_valid
    check (panel_model is null
           or (panel_model = btrim(panel_model) and char_length(panel_model) between 1 and 100)),
  add column if not exists panel_count integer
    constraint service_plants_panel_count_valid
    check (panel_count is null or panel_count between 1 and 10000),
  add column if not exists inverter_model text
    constraint service_plants_inverter_model_valid
    check (inverter_model is null
           or (inverter_model = btrim(inverter_model) and char_length(inverter_model) between 1 and 100)),
  add column if not exists has_battery boolean,
  add column if not exists battery_brand text
    constraint service_plants_battery_brand_valid
    check (battery_brand is null
           or (battery_brand = btrim(battery_brand) and char_length(battery_brand) between 1 and 80)),
  add column if not exists battery_model text
    constraint service_plants_battery_model_valid
    check (battery_model is null
           or (battery_model = btrim(battery_model) and char_length(battery_model) between 1 and 100)),
  add column if not exists battery_capacity text
    constraint service_plants_battery_capacity_valid
    check (battery_capacity is null
           or (battery_capacity = btrim(battery_capacity) and char_length(battery_capacity) between 1 and 50)),
  add column if not exists battery_count integer
    constraint service_plants_battery_count_valid
    check (battery_count is null or battery_count between 1 and 1000);

alter table public.projects
  add column if not exists system_type text
    constraint projects_system_type_valid
    check (system_type is null or system_type in ('on_grid', 'off_grid', 'hybrid')),
  add column if not exists panel_model text
    constraint projects_panel_model_valid
    check (panel_model is null
           or (panel_model = btrim(panel_model) and char_length(panel_model) between 1 and 100)),
  add column if not exists panel_count integer
    constraint projects_panel_count_valid
    check (panel_count is null or panel_count between 1 and 10000),
  add column if not exists inverter_model text
    constraint projects_inverter_model_valid
    check (inverter_model is null
           or (inverter_model = btrim(inverter_model) and char_length(inverter_model) between 1 and 100)),
  add column if not exists has_battery boolean,
  add column if not exists battery_brand text
    constraint projects_battery_brand_valid
    check (battery_brand is null
           or (battery_brand = btrim(battery_brand) and char_length(battery_brand) between 1 and 80)),
  add column if not exists battery_model text
    constraint projects_battery_model_valid
    check (battery_model is null
           or (battery_model = btrim(battery_model) and char_length(battery_model) between 1 and 100)),
  add column if not exists battery_capacity text
    constraint projects_battery_capacity_valid
    check (battery_capacity is null
           or (battery_capacity = btrim(battery_capacity) and char_length(battery_capacity) between 1 and 50)),
  add column if not exists battery_count integer
    constraint projects_battery_count_valid
    check (battery_count is null or battery_count between 1 and 1000);

-- No battery: none of its details.
alter table public.service_plants
  drop constraint if exists service_plants_battery_details;
alter table public.service_plants
  add constraint service_plants_battery_details
  check (has_battery is distinct from false
         or (battery_brand is null and battery_model is null
             and battery_capacity is null and battery_count is null));
alter table public.projects
  drop constraint if exists projects_battery_details;
alter table public.projects
  add constraint projects_battery_details
  check (has_battery is distinct from false
         or (battery_brand is null and battery_model is null
             and battery_capacity is null and battery_count is null));


-- ---------------------------------------------------------------------------
-- 2. Where a site is read
-- ---------------------------------------------------------------------------
-- See 20261218120200 for the access rule (a DEFINER view: the WHERE clause).
create or replace view public.service_tickets_list
with (security_invoker = false) as
select
  t.id, t.ticket_no, t.ticket_type, t.status, t.scheduled_date, t.service_date,
  t.total, t.created_at, t.project_id,
  coalesce(wo.client_name, sp.client_name) as client_name,
  t.assigned_to,
  eng.full_name as assignee_name,
  -- 2026-12-17
  t.updated_at,
  t.closed_at,
  t.created_by,
  creator.full_name as created_by_name,
  coalesce(wo.client_phone, sp.client_phone) as client_phone,
  coalesce(wo.address, sp.address) as address,
  coalesce(wo.plant_capacity, sp.plant_capacity) as plant_capacity,
  coalesce(wo.consumer_number, sp.consumer_number) as consumer_number,
  coalesce(wo.kseb_section, sp.kseb_section) as kseb_section,
  coalesce(pr.panel_brand, sp.panel_brand) as panel_brand,
  coalesce(pr.inverter_brand, sp.inverter_brand) as inverter_brand,
  -- 2026-12-18
  t.service_plant_id,
  case when t.project_id is not null then 'project'
       when t.service_plant_id is not null then 'service_plant'
  end as site_kind,
  wo.plan_type,
  case when t.project_id is not null then 'BSS' else sp.installer end as installer,
  case when t.project_id is not null
       then case when pr.is_completed then (pr.completed_at at time zone 'Asia/Kolkata')::date end
       else sp.installed_on
  end as commissioned_on,
  coalesce(wo.location_url, sp.location_url) as location_url,
  consumer_key(coalesce(wo.consumer_number, sp.consumer_number)) as consumer_key,
  digits_only(coalesce(wo.client_phone, sp.client_phone)) as client_phone_digits,
  case when t.project_id is not null then pr.is_completed
       when t.service_plant_id is not null then true
  end as site_completed,
  digits_only(coalesce(wo.consumer_number, sp.consumer_number)) as consumer_digits,
  -- 2026-12-21
  coalesce(pr.system_type, sp.system_type) as system_type,
  coalesce(pr.panel_model, sp.panel_model) as panel_model,
  coalesce(pr.panel_count, sp.panel_count) as panel_count,
  coalesce(pr.inverter_model, sp.inverter_model) as inverter_model,
  coalesce(pr.has_battery, sp.has_battery) as has_battery,
  coalesce(pr.battery_brand, sp.battery_brand) as battery_brand,
  coalesce(pr.battery_model, sp.battery_model) as battery_model,
  coalesce(pr.battery_capacity, sp.battery_capacity) as battery_capacity,
  coalesce(pr.battery_count, sp.battery_count) as battery_count
from service_tickets t
left join projects pr on pr.id = t.project_id
left join work_orders wo on wo.id = pr.work_order_id
left join service_plants sp on sp.id = t.service_plant_id
left join profiles eng on eng.id = t.assigned_to
left join profiles creator on creator.id = t.created_by
where (select is_admin())
   or (select is_supervisor())
   or (t.assigned_to = (select auth.uid()) and (select is_service_engineer()))
   or t.project_id in (select my_project_ids());

revoke all on public.service_tickets_list from anon, authenticated, service_role;
grant select on public.service_tickets_list to authenticated;

create or replace view public.service_plants_list
with (security_invoker = true) as
select
  sp.id, sp.client_name, sp.client_phone, sp.address, sp.location_url,
  sp.consumer_number, sp.kseb_section, sp.plant_capacity,
  sp.panel_brand, sp.inverter_brand, sp.installer, sp.installed_on, sp.notes,
  sp.created_by, sp.created_at, sp.updated_at,
  consumer_key(sp.consumer_number) as consumer_key,
  digits_only(sp.client_phone) as client_phone_digits,
  coalesce(tk.total_count, 0)::integer as tickets_total,
  coalesce(tk.open_count, 0)::integer as open_tickets,
  tk.open_ticket_no,
  tk.last_visit_on,
  tk.last_ticket_at,
  digits_only(sp.consumer_number) as consumer_digits,
  -- 2026-12-21
  sp.system_type,
  sp.panel_model,
  sp.panel_count,
  sp.inverter_model,
  sp.has_battery,
  sp.battery_brand,
  sp.battery_model,
  sp.battery_capacity,
  sp.battery_count
from service_plants sp
left join lateral (
  select
    count(*) as total_count,
    count(*) filter (where t.status in ('open', 'scheduled', 'in_progress')) as open_count,
    (array_agg(t.ticket_no order by t.created_at desc, t.id desc)
       filter (where t.status in ('open', 'scheduled', 'in_progress')))[1] as open_ticket_no,
    max(t.service_date) filter (where t.status = 'completed') as last_visit_on,
    max(t.created_at) as last_ticket_at
  from service_tickets t
  where t.service_plant_id = sp.id
) tk on true;

revoke all on public.service_plants_list from anon;
grant select on public.service_plants_list to authenticated, service_role;

-- The engineer's worklist (see 20261218120200): the equipment appended.
drop function if exists public.engineer_tickets();
create function public.engineer_tickets()
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  status ticket_status,
  scheduled_date date,
  service_date date,
  nature_of_complaint text,
  created_at timestamptz,
  project_id uuid,
  client_name text,
  client_phone text,
  address text,
  plant_capacity text,
  consumer_number text,
  kseb_section text,
  -- 2026-12-18
  panel_brand text,
  inverter_brand text,
  commissioned_on date,
  plan_type plan_type,
  site_kind text,
  service_plant_id uuid,
  location_url text,
  consumer_key text,
  client_phone_digits text,
  installer text,
  site_completed boolean,
  consumer_digits text,
  -- 2026-12-21
  system_type text,
  panel_model text,
  panel_count integer,
  inverter_model text,
  has_battery boolean,
  battery_brand text,
  battery_model text,
  battery_capacity text,
  battery_count integer
)
language sql stable security definer set search_path = public as $$
  select
    t.id, t.ticket_no, t.ticket_type, t.status, t.scheduled_date,
    t.service_date, t.nature_of_complaint, t.created_at, t.project_id,
    coalesce(wo.client_name, sp.client_name),
    coalesce(wo.client_phone, sp.client_phone),
    coalesce(wo.address, sp.address),
    coalesce(wo.plant_capacity, sp.plant_capacity),
    coalesce(wo.consumer_number, sp.consumer_number),
    coalesce(wo.kseb_section, sp.kseb_section),
    coalesce(p.panel_brand, sp.panel_brand),
    coalesce(p.inverter_brand, sp.inverter_brand),
    case when t.project_id is not null
         then case when p.is_completed then (p.completed_at at time zone 'Asia/Kolkata')::date end
         else sp.installed_on
    end,
    wo.plan_type,
    case when t.project_id is not null then 'project'
         when t.service_plant_id is not null then 'service_plant'
    end,
    t.service_plant_id,
    coalesce(wo.location_url, sp.location_url),
    consumer_key(coalesce(wo.consumer_number, sp.consumer_number)),
    digits_only(coalesce(wo.client_phone, sp.client_phone)),
    case when t.project_id is not null then 'BSS' else sp.installer end,
    case when t.project_id is not null then p.is_completed
         when t.service_plant_id is not null then true
    end,
    digits_only(coalesce(wo.consumer_number, sp.consumer_number)),
    coalesce(p.system_type, sp.system_type),
    coalesce(p.panel_model, sp.panel_model),
    coalesce(p.panel_count, sp.panel_count),
    coalesce(p.inverter_model, sp.inverter_model),
    coalesce(p.has_battery, sp.has_battery),
    coalesce(p.battery_brand, sp.battery_brand),
    coalesce(p.battery_model, sp.battery_model),
    coalesce(p.battery_capacity, sp.battery_capacity),
    coalesce(p.battery_count, sp.battery_count)
  from service_tickets t
  left join projects p on p.id = t.project_id
  left join work_orders wo on wo.id = p.work_order_id
  left join service_plants sp on sp.id = t.service_plant_id
  where t.assigned_to = auth.uid() and (select is_service_engineer());
$$;
revoke execute on function public.engineer_tickets() from public, anon;
grant execute on function public.engineer_tickets() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. One site's card and its tickets (the new-ticket form)
-- ---------------------------------------------------------------------------
-- Whoever may raise a ticket for the site (ticket_site_options' rule): the
-- office and supervisors any project or plant, a coordinator the projects of
-- their own sales. Anything else — or a site that is gone — is no row.
create or replace function public.ticket_site_card(p_kind text, p_id uuid)
returns table (
  kind text,
  id uuid,
  client_name text,
  client_phone text,
  address text,
  location_url text,
  consumer_number text,
  kseb_section text,
  plant_capacity text,
  plan_type plan_type,
  panel_brand text,
  inverter_brand text,
  installer text,
  commissioned_on date,
  site_completed boolean,
  cancellation project_cancellation,
  system_type text,
  panel_model text,
  panel_count integer,
  inverter_model text,
  has_battery boolean,
  battery_brand text,
  battery_model text,
  battery_capacity text,
  battery_count integer,
  notes text
)
language sql stable security definer set search_path = public as $$
  select
    'project'::text, pr.id, wo.client_name, wo.client_phone, wo.address,
    wo.location_url, wo.consumer_number, wo.kseb_section, wo.plant_capacity,
    wo.plan_type, pr.panel_brand, pr.inverter_brand, 'BSS'::text,
    case when pr.is_completed then (pr.completed_at at time zone 'Asia/Kolkata')::date end,
    pr.is_completed, pr.cancellation,
    pr.system_type, pr.panel_model, pr.panel_count, pr.inverter_model,
    pr.has_battery, pr.battery_brand, pr.battery_model, pr.battery_capacity,
    pr.battery_count, null::text
  from projects pr
  join work_orders wo on wo.id = pr.work_order_id
  where p_kind = 'project'
    and pr.id = p_id
    and ((select can_manage_tickets()) or pr.id in (select my_project_ids()))
  union all
  select
    'service_plant'::text, sp.id, sp.client_name, sp.client_phone, sp.address,
    sp.location_url, sp.consumer_number, sp.kseb_section, sp.plant_capacity,
    null::plan_type, sp.panel_brand, sp.inverter_brand, sp.installer,
    sp.installed_on, true, null::project_cancellation,
    sp.system_type, sp.panel_model, sp.panel_count, sp.inverter_model,
    sp.has_battery, sp.battery_brand, sp.battery_model, sp.battery_capacity,
    sp.battery_count, sp.notes
  from service_plants sp
  where p_kind = 'service_plant'
    and sp.id = p_id
    and (select can_manage_tickets());
$$;
revoke execute on function public.ticket_site_card(text, uuid) from public, anon;
grant execute on function public.ticket_site_card(text, uuid) to authenticated, service_role;

-- The site's latest 10 tickets, newest first: when, what for and how it
-- stands (never the sheet's charges). Same rule as ticket_site_card().
create or replace function public.ticket_site_tickets(p_kind text, p_id uuid)
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  status ticket_status,
  created_at timestamptz,
  scheduled_date date,
  service_date date,
  nature_of_complaint text
)
language sql stable security definer set search_path = public as $$
  select
    t.id, t.ticket_no, t.ticket_type, t.status, t.created_at,
    t.scheduled_date, t.service_date, t.nature_of_complaint
  from service_tickets t
  where (p_kind = 'project'
         and t.project_id = p_id
         and ((select can_manage_tickets()) or p_id in (select my_project_ids())))
     or (p_kind = 'service_plant'
         and t.service_plant_id = p_id
         and (select can_manage_tickets()))
  order by coalesce(t.service_date, (t.created_at at time zone 'Asia/Kolkata')::date) desc,
           t.created_at desc,
           t.id
  limit 10;
$$;
revoke execute on function public.ticket_site_tickets(text, uuid) from public, anon;
grant execute on function public.ticket_site_tickets(text, uuid) to authenticated, service_role;

commit;
