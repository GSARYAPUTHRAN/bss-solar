-- ============================================================================
-- BSS Solar — Search by consumer number and phone, and the site of every
-- ticket (2026-12-18)
-- ----------------------------------------------------------------------------
-- work_orders_list, projects_list (SECURITY INVOKER — restated, so RLS keeps
-- applying) append consumer_key (the consumer number as it is compared),
-- client_phone_digits (every digit of the phone field), location_url and
-- consumer_digits (every digit of the consumer number field: what a number
-- search looks in, so "1,145,459,024,941" or a stray en dash cannot hide one).
-- projects_list keeps 20261217130000's documents_handed_over_before_tracking
-- in its place before them, and its documents_pending still leaves those
-- plants out.
--
-- service_tickets_list (DEFINER, the same access filter) takes a ticket's site
-- from its BSS project or its service-only plant: the existing site columns
-- keep their names, types and positions and fall back to the plant. Appended:
-- service_plant_id, site_kind ('project' | 'service_plant'; NULL for a ticket
-- with no site), plan_type, installer ('BSS' for a BSS project), the day it
-- was commissioned (a plant: installed), location_url, the two search
-- keys, site_completed (a BSS project commissioned, or a plant; a commissioned
-- project's date may not be on record) and consumer_digits. project_id stays
-- a BSS project's only.
--
-- service_plants_list (INVOKER): the service-only plants with their search
-- keys, ticket counts, newest open ticket and last visit — the office and
-- supervisors (RLS on service_plants), nobody else.
--
-- ticket_site_options (DEFINER): every site a ticket may be raised for — BSS
-- projects (the office and supervisors all, a coordinator their own) and
-- service-only plants (the office and supervisors) — with the search keys and
-- the open tickets on each. No money. ticket_project_options stays for the
-- previous build.
--
-- engineer_tickets(): the same site, plant brands, commissioning, plan, site
-- kind, map pin, search keys, installer, site_completed and consumer_digits,
-- appended (DROP + CREATE + grants
-- in this transaction: the return type grows). Like ticket_select, the
-- assigned tickets are returned only while the caller works as an engineer.
--
-- ticket_site_history(ticket): the other visits to a ticket's site, newest
-- first, last 10 — for whoever may read that ticket. No charges.
--
-- ticket_switch_role(ticket): which other role the caller holds would show
-- them a ticket the role they work in cannot — a ticket link (notifications go
-- to every role a person holds) is then offered as a switch, not a 404.
--
-- Every existing column keeps its name, type and position (the previous build
-- reads them by name). Idempotent; safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The sales lists (SECURITY INVOKER)
-- ---------------------------------------------------------------------------
create or replace view public.work_orders_list
with (security_invoker = true) as
select
  w.id, w.coordinator_id, w.client_name, w.client_phone, w.address,
  w.plant_capacity, w.plant_capacity_kw, w.advance_amount, w.total_cost,
  w.order_date, w.status, w.created_at, w.updated_at,
  team.label as coordinator_name,
  pr.id as project_id, pr.current_stage, pr.is_completed,
  w.consumer_number, w.notes, w.kseb_section,
  w.financing_type, w.loan_bank_name,
  coalesce(pay.contract_total, 0)::numeric(12,2) as payments_total,
  coalesce(pay.contract_count, 0)::integer as payment_count,
  pay.last_paid_on as last_payment_on,
  -- Net of refunds: money handed back is no longer received.
  (coalesce(w.advance_amount, 0) + coalesce(pay.contract_total, 0)
     - coalesce(pay.refunded_total, 0))::numeric(12,2)
    as amount_received,
  -- Net received and written-off both reduce what is still due.
  (w.total_cost - coalesce(w.advance_amount, 0) - coalesce(pay.contract_total, 0)
     + coalesce(pay.refunded_total, 0) - coalesce(pay.written_off_total, 0))::numeric(12,2)
    as balance_due,
  -- 2026-10-22
  coalesce(team.ids, '{}'::uuid[]) as coordinator_ids,
  coalesce(team.names, '{}'::text[]) as coordinator_names,
  w.plan_type,
  pr.cancellation,
  pr.cancelled_on,
  -- 2026-11-04
  coalesce(pay.refunded_total, 0)::numeric(12,2) as refunded_total,
  coalesce(pay.written_off_total, 0)::numeric(12,2) as written_off_total,
  coalesce(pay.kseb_collected, 0)::numeric(12,2) as kseb_fees_collected,
  coalesce(pay.kseb_by_office, 0)::numeric(12,2) as kseb_fees_by_office,
  -- 2026-12-17: the clock runs from the sale, before approval too — for a live
  -- sale only (pending, or approved with a live project).
  w.feasibility_date,
  case when w.feasibility_date is not null
        and (w.status = 'pending'
             or (w.status = 'approved' and pr.id is not null
                 and not pr.is_completed and pr.cancellation is null))
       then (w.feasibility_date + feasibility_validity_days()) - ist_today()
  end as feasibility_days_left,
  -- 2026-12-18: the search keys (consumer number and phone as they are
  -- compared) and the site's map pin.
  consumer_key(w.consumer_number) as consumer_key,
  digits_only(w.client_phone) as client_phone_digits,
  w.location_url,
  digits_only(w.consumer_number) as consumer_digits
from work_orders w
left join projects pr on pr.work_order_id = w.id
left join lateral (
  -- RLS: the office sees everyone; a member sees the sale's team and partners.
  select
    array_agg(c.coordinator_id order by c.sort_order, c.created_at, c.coordinator_id) as ids,
    array_agg(coalesce(p.full_name, 'Unknown') order by c.sort_order, c.created_at, c.coordinator_id) as names,
    string_agg(coalesce(p.full_name, 'Unknown'), ', ' order by c.sort_order, c.created_at, c.coordinator_id) as label
  from work_order_coordinators c
  left join profiles p on p.id = c.coordinator_id
  where c.work_order_id = w.id
) team on true
left join lateral (
  select
    sum(p.amount) filter (where p.purpose = 'contract') as contract_total,
    count(*) filter (where p.purpose = 'contract') as contract_count,
    max(p.paid_on) filter (where p.purpose = 'contract') as last_paid_on,
    sum(p.amount) filter (where p.purpose = 'refund') as refunded_total,
    sum(p.amount) filter (where p.purpose = 'write_off') as written_off_total,
    sum(p.amount) filter (where p.purpose = 'kseb_fees' and not p.paid_by_office) as kseb_collected,
    sum(p.amount) filter (where p.purpose = 'kseb_fees' and p.paid_by_office) as kseb_by_office
  from payments p
  where p.work_order_id = w.id
) pay on true;

create or replace view public.projects_list
with (security_invoker = true) as
select
  pr.id, pr.coordinator_id, pr.work_order_id, pr.current_stage, pr.is_completed,
  pr.created_at, pr.started_at, pr.completed_at,
  wo.client_name, wo.client_phone, wo.address,
  wo.plant_capacity, wo.plant_capacity_kw, wo.total_cost, wo.advance_amount,
  team.label as coordinator_name,
  (select count(*) from project_milestones m
     where m.project_id = pr.id and m.status = 'completed') as milestones_done,
  (select count(*) from project_milestones m
     where m.project_id = pr.id) as milestones_total,
  wo.consumer_number, wo.kseb_section, wo.financing_type, wo.loan_bank_name,
  coalesce(pay.contract_total, 0)::numeric(12,2) as payments_total,
  coalesce(pay.contract_count, 0)::integer as payment_count,
  pay.last_paid_on as last_payment_on,
  (coalesce(wo.advance_amount, 0) + coalesce(pay.contract_total, 0)
     - coalesce(pay.refunded_total, 0))::numeric(12,2)
    as amount_received,
  (coalesce(wo.total_cost, 0) - coalesce(wo.advance_amount, 0)
     - coalesce(pay.contract_total, 0) + coalesce(pay.refunded_total, 0)
     - coalesce(pay.written_off_total, 0))::numeric(12,2) as balance_due,
  -- Commissioned, not fully collected, and not cancelled / refunded (whose
  -- balance is no longer receivable).
  (pr.is_completed and pr.cancellation is null
    and coalesce(wo.total_cost, 0) - coalesce(wo.advance_amount, 0)
        - coalesce(pay.contract_total, 0) + coalesce(pay.refunded_total, 0)
        - coalesce(pay.written_off_total, 0) > 0) as payment_pending,
  pr.feasibility_date,
  -- No renewals since 2026-12-17: one period while a date is set, no renewal,
  -- the deadline, the days left to it for a live project (negative once it
  -- has passed), no extension cost. Kept for the previous build.
  case when pr.feasibility_date is not null then 1 end as feasibility_periods,
  case when pr.feasibility_date is not null then 0 end as feasibility_renewals,
  (pr.feasibility_date + feasibility_validity_days()) as feasibility_valid_until,
  case when not pr.is_completed and pr.cancellation is null and pr.feasibility_date is not null
       then (pr.feasibility_date + feasibility_validity_days()) - ist_today()
  end as feasibility_days_left,
  0::numeric(12,2) as feasibility_extension_cost,
  -- DEPRECATED compat (read only by the build before 2026-10-22): the
  -- incentives the caller may see, and their paid date once all are paid.
  inc.total::numeric(12,2) as coordinator_incentive,
  case when inc.set_count > 0 and inc.unpaid_count = 0 then inc.last_paid_on end
    as incentive_paid_on,
  -- 2026-10-22. An incentive is unpaid while its instalments fall short of its
  -- agreed amount.
  coalesce(team.ids, '{}'::uuid[]) as coordinator_ids,
  coalesce(team.names, '{}'::text[]) as coordinator_names,
  wo.plan_type,
  pr.cancellation,
  pr.cancelled_on,
  pr.cancellation_remarks,
  inc.total::numeric(12,2) as incentive_total,
  coalesce(inc.unpaid, 0)::numeric(12,2) as incentive_unpaid,
  coalesce(inc.set_count, 0)::integer as incentive_count,
  coalesce(inc.unpaid_count, 0)::integer as incentive_unpaid_count,
  coalesce(inc.unpaid_ids, '{}'::uuid[]) as incentive_unpaid_coordinator_ids,
  coalesce(inc.paid_ids, '{}'::uuid[]) as incentive_paid_coordinator_ids,
  -- 2026-11-04
  coalesce(pay.refunded_total, 0)::numeric(12,2) as refunded_total,
  coalesce(pay.written_off_total, 0)::numeric(12,2) as written_off_total,
  coalesce(pay.kseb_collected, 0)::numeric(12,2) as kseb_fees_collected,
  coalesce(pay.kseb_by_office, 0)::numeric(12,2) as kseb_fees_by_office,
  coalesce(inc.paid, 0)::numeric(12,2) as incentive_paid,
  -- 2026-12-17. Days in the current stage: none once commissioned or cancelled.
  pr.stage_entered_at,
  case when not pr.is_completed and pr.cancellation is null
       then ist_today() - (pr.stage_entered_at at time zone 'Asia/Kolkata')::date
  end as days_in_stage,
  pr.panel_brand,
  pr.inverter_brand,
  pr.documents_handed_over_on,
  -- Commissioned, live and fully paid, and the invoices and certificates not
  -- handed over yet — neither on a recorded day nor before the app tracked
  -- handovers.
  (pr.is_completed and pr.cancellation is null and pr.documents_handed_over_on is null
    and not pr.documents_handed_over_before_tracking
    and coalesce(wo.total_cost, 0) - coalesce(wo.advance_amount, 0)
        - coalesce(pay.contract_total, 0) + coalesce(pay.refunded_total, 0)
        - coalesce(pay.written_off_total, 0) <= 0) as documents_pending,
  -- A live project past its feasibility deadline.
  (not pr.is_completed and pr.cancellation is null and pr.feasibility_date is not null
    and pr.feasibility_date + feasibility_validity_days() < ist_today()) as feasibility_expired,
  -- 2026-12-17 (later). Handed over before the app tracked handovers.
  pr.documents_handed_over_before_tracking,
  -- 2026-12-18: the search keys (consumer number and phone as they are
  -- compared) and the site's map pin.
  consumer_key(wo.consumer_number) as consumer_key,
  digits_only(wo.client_phone) as client_phone_digits,
  wo.location_url,
  digits_only(wo.consumer_number) as consumer_digits
from projects pr
left join work_orders wo on wo.id = pr.work_order_id
left join lateral (
  select
    array_agg(c.coordinator_id order by c.sort_order, c.created_at, c.coordinator_id) as ids,
    array_agg(coalesce(p.full_name, 'Unknown') order by c.sort_order, c.created_at, c.coordinator_id) as names,
    string_agg(coalesce(p.full_name, 'Unknown'), ', ' order by c.sort_order, c.created_at, c.coordinator_id) as label
  from work_order_coordinators c
  left join profiles p on p.id = c.coordinator_id
  where c.work_order_id = pr.work_order_id
) team on true
left join lateral (
  select
    sum(p.amount) filter (where p.purpose = 'contract') as contract_total,
    count(*) filter (where p.purpose = 'contract') as contract_count,
    max(p.paid_on) filter (where p.purpose = 'contract') as last_paid_on,
    sum(p.amount) filter (where p.purpose = 'refund') as refunded_total,
    sum(p.amount) filter (where p.purpose = 'write_off') as written_off_total,
    sum(p.amount) filter (where p.purpose = 'kseb_fees' and not p.paid_by_office) as kseb_collected,
    sum(p.amount) filter (where p.purpose = 'kseb_fees' and p.paid_by_office) as kseb_by_office
  from payments p
  where p.work_order_id = pr.work_order_id
) pay on true
left join lateral (
  -- RLS: the office sees everyone's; a coordinator only their own (instalments
  -- included).
  select
    sum(x.amount) as total,
    sum(x.paid) as paid,
    sum(x.amount - x.paid) as unpaid,
    count(*) as set_count,
    count(*) filter (where x.paid < x.amount) as unpaid_count,
    max(x.paid_on) as last_paid_on,
    array_agg(x.coordinator_id order by x.coordinator_id) filter (where x.paid < x.amount) as unpaid_ids,
    array_agg(x.coordinator_id order by x.coordinator_id) filter (where x.paid >= x.amount) as paid_ids
  from (
    select
      i.coordinator_id, i.amount, i.paid_on,
      coalesce((
        select sum(ip.amount)
        from coordinator_incentive_payments ip
        where ip.work_order_id = i.work_order_id and ip.coordinator_id = i.coordinator_id
      ), 0) as paid
    from coordinator_incentives i
    where i.work_order_id = pr.work_order_id and i.amount is not null
  ) x
) inc on true;

grant select on public.work_orders_list, public.projects_list
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Tickets and their sites
-- ---------------------------------------------------------------------------
-- A DEFINER view: it reads the base tables as its owner, so the WHERE clause
-- is the access rule (ticket_select's, plus the supervisor) — keep the two in
-- step. Signed-in users only. A ticket's site is its BSS project or its
-- service-only plant (never both); a plant's tickets reach the office,
-- supervisors and the engineer assigned, never a coordinator.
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
  digits_only(coalesce(wo.consumer_number, sp.consumer_number)) as consumer_digits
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

-- The service-only plants list (/projects/service-plants). SECURITY INVOKER:
-- the caller's RLS decides — the office and supervisors see every plant and
-- ticket, anyone else nothing. A last visit is a completed ticket's service
-- date.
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
  digits_only(sp.consumer_number) as consumer_digits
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

-- Every site a ticket may be raised for (the ticket form's picker): BSS
-- projects — all of them for the office and supervisors, a coordinator's own
-- (shared sales included) — and service-only plants for the office and
-- supervisors. A DEFINER view with its own access filter, so a supervisor gets
-- the client's name and consumer number without reading the sales tables —
-- and no money. A plant is installed, so it reads as completed. open_tickets
-- counts the site's open, scheduled and in-progress tickets; open_ticket_no is
-- the newest of them.
create or replace view public.ticket_site_options
with (security_invoker = false) as
select
  'project'::text as kind,
  pr.id,
  wo.client_name,
  wo.client_phone,
  wo.address,
  wo.consumer_number,
  consumer_key(wo.consumer_number) as consumer_key,
  digits_only(wo.client_phone) as client_phone_digits,
  wo.kseb_section,
  wo.plant_capacity,
  pr.cancellation,
  pr.is_completed,
  coalesce(o.open_tickets, 0)::integer as open_tickets,
  o.open_ticket_no,
  digits_only(wo.consumer_number) as consumer_digits
from projects pr
join work_orders wo on wo.id = pr.work_order_id
left join lateral (
  select
    count(*) as open_tickets,
    (array_agg(t.ticket_no order by t.created_at desc, t.id desc))[1] as open_ticket_no
  from service_tickets t
  where t.project_id = pr.id
    and t.status in ('open', 'scheduled', 'in_progress')
) o on true
where (select can_manage_tickets())
   or pr.id in (select my_project_ids())
union all
select
  'service_plant'::text,
  sp.id,
  sp.client_name,
  sp.client_phone,
  sp.address,
  sp.consumer_number,
  consumer_key(sp.consumer_number),
  digits_only(sp.client_phone),
  sp.kseb_section,
  sp.plant_capacity,
  null::project_cancellation,
  true,
  coalesce(o.open_tickets, 0)::integer,
  o.open_ticket_no,
  digits_only(sp.consumer_number)
from service_plants sp
left join lateral (
  select
    count(*) as open_tickets,
    (array_agg(t.ticket_no order by t.created_at desc, t.id desc))[1] as open_ticket_no
  from service_tickets t
  where t.service_plant_id = sp.id
    and t.status in ('open', 'scheduled', 'in_progress')
) o on true
where (select can_manage_tickets());

revoke all on public.ticket_site_options from anon, authenticated, service_role;
grant select on public.ticket_site_options to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The engineer's worklist and the site's earlier visits
-- ---------------------------------------------------------------------------
-- A service engineer's worklist, with just enough site detail to do the job:
-- the BSS project's or the service-only plant's. Engineers get NO table access
-- to work_orders / projects / service_plants, so contract values, payments and
-- coordinator incentives never reach them. Filterable, orderable and paginated
-- by PostgREST like a view. Columns are only ever appended. The tickets are
-- the caller's only while they work as an engineer (ticket_select's rule): a
-- coordinator who also holds the engineer's role sees none here until they
-- switch.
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
  consumer_digits text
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
    digits_only(coalesce(wo.consumer_number, sp.consumer_number))
  from service_tickets t
  left join projects p on p.id = t.project_id
  left join work_orders wo on wo.id = p.work_order_id
  left join service_plants sp on sp.id = t.service_plant_id
  where t.assigned_to = auth.uid() and (select is_service_engineer());
$$;
revoke execute on function public.engineer_tickets() from public, anon;
grant execute on function public.engineer_tickets() to authenticated, service_role;

-- The other tickets of a ticket's site (its BSS project or its service-only
-- plant), newest visit first, the last 10: what was found and done, by whom,
-- and the equipment the sheet recorded — never the charges. Keyed by a ticket
-- the caller may read (ticket_select's rule: the office and supervisors, the
-- engineer assigned while working as one, a coordinator of the project; and
-- server contexts), so nobody can list an arbitrary site; anything else reads
-- as no history. A ticket with no site has none.
create or replace function public.ticket_site_history(p_ticket_id uuid)
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  status ticket_status,
  created_at timestamptz,
  scheduled_date date,
  service_date date,
  closed_at timestamptz,
  nature_of_complaint text,
  defects_found text,
  action_taken text,
  engineer_name text,
  sys_make text,
  sys_model text,
  sys_serial_no text,
  spv_make text
)
language sql stable security definer set search_path = public as $$
  with anchor as (
    select a.id, a.project_id, a.service_plant_id
    from service_tickets a
    where a.id = p_ticket_id
      and (auth.uid() is null
           or (select can_manage_tickets())
           or (a.assigned_to = auth.uid() and (select is_service_engineer()))
           or a.project_id in (select my_project_ids()))
  )
  select
    t.id, t.ticket_no, t.ticket_type, t.status, t.created_at, t.scheduled_date,
    t.service_date, t.closed_at, t.nature_of_complaint, t.defects_found,
    t.action_taken, e.full_name, t.sys_make, t.sys_model, t.sys_serial_no,
    t.spv_make
  from anchor a
  join service_tickets t
    on t.id <> a.id
   and ((a.project_id is not null and t.project_id = a.project_id)
        or (a.service_plant_id is not null and t.service_plant_id = a.service_plant_id))
  left join profiles e on e.id = t.assigned_to
  order by coalesce(t.service_date, (t.created_at at time zone 'Asia/Kolkata')::date) desc,
           t.created_at desc,
           t.id
  limit 10;
$$;
revoke execute on function public.ticket_site_history(uuid) from public, anon;
grant execute on function public.ticket_site_history(uuid) to authenticated, service_role;

-- A ticket the role the caller works in cannot see may be one another role
-- they HOLD can: a ticket link from a notification (they go to every role a
-- person holds) opened in the wrong role. Which role, so the ticket page can
-- offer the switch: the engineer's when the ticket is assigned to them (their
-- job), else the supervisor's (the whole desk), else the coordinator's when
-- it is on one of their clients' projects — each as ticket_select shows it in
-- that role. NULL when the role worked in already shows it, when no other
-- role held would, and for anything else (no such ticket, signed out): the
-- page then shows the ticket, or not found. Only a role comes back, never
-- anything of the ticket.
create or replace function public.ticket_switch_role(p_ticket_id uuid)
returns user_role
language sql stable security definer set search_path = public as $$
  with seen_as as (
    select r.pref, r.role, r.role = me.role as working
    from profiles me
    join service_tickets t on t.id = p_ticket_id
    cross join lateral (values
      (1, 'service_engineer'::user_role, t.assigned_to = me.id),
      (2, 'supervisor'::user_role, true),
      (2, 'admin'::user_role, true),
      (2, 'superadmin'::user_role, true),
      (3, 'coordinator'::user_role,
         t.project_id is not null and t.project_id in (select my_project_ids()))
    ) as r (pref, role, sees)
    where me.id = auth.uid()
      and r.sees
      and r.role = any (me.roles)
  )
  select s.role
  from seen_as s
  where not exists (select 1 from seen_as w where w.working)
  order by s.pref
  limit 1;
$$;
revoke execute on function public.ticket_switch_role(uuid) from public, anon;
grant execute on function public.ticket_switch_role(uuid) to authenticated;

commit;
