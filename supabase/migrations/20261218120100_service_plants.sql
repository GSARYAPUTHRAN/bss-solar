-- ============================================================================
-- BSS Solar — Plants BSS services but did not install (2026-12-18)
-- ----------------------------------------------------------------------------
-- 1. consumer_key(text): a KSEB consumer number as it is compared — spaces,
--    "-", "/" and "." taken out, lower-cased — or NULL unless a digit 1-9 is
--    left ("NA", "Nil", "Applied", "0", "000" are what a sheet says when there
--    is no number). The SQL twin of normaliseConsumerNumber()
--    (src/lib/domain/duplicate-sales.ts); an integration test pins the two
--    together. digits_only(text): every digit of a field run together, NULL
--    for none — a phone field may hold two numbers, so a phone search matches
--    a run of digits anywhere in it.
--
-- 2. service_plants: a plant BSS services but did not install (or installed
--    before the app). A client name plus a consumer number or a phone; one
--    plant per consumer number; never the consumer number of a live BSS
--    project (its tickets are raised on that project). The office and
--    supervisors read, record and edit them; deleting is can_delete()'s, only
--    for a plant with no tickets, and logged like every delete. Engineers see
--    a plant only through their tickets, coordinators never.
--
-- 3. service_tickets.service_plant_id: a ticket is for a BSS project or a
--    service-only plant — at most one (a ticket from before, or whose project
--    was deleted, may have neither). Only the service desk raises a ticket for
--    a plant or moves a ticket to another site (guard_service_ticket()).
--
-- 4. work_orders.location_url: an optional Google Maps link (https only) to
--    the site — addresses are often vague — for the service engineer.
--
-- 5. Plant brands: equipment_brands() matches a typed brand against the
--    plants' brands too, so a brand keeps one spelling; equipment_brand_stats()
--    stays BSS projects only (a service-only plant arrives because of a
--    complaint, so it would skew the complaints-per-plant rate).
--    fill_site_equipment() lets the desk and the ticket's engineer record a
--    panel or inverter brand missing on the ticket's site — never overwriting
--    one on record.
--
-- Expand-only: the previous build never names the new columns, and inserts
-- tickets without a plant. Idempotent; safe to re-run.
-- ============================================================================

begin;
-- Fail fast rather than queue every request behind a long transaction.
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Search keys
-- ---------------------------------------------------------------------------
-- A consumer number as it is compared (see the header). Mirrored in
-- normaliseConsumerNumber() — change both together. IMMUTABLE: it backs the
-- unique index on service_plants.
create or replace function public.consumer_key(p_number text)
returns text language sql immutable strict parallel safe as $$
  select case when k ~ '[1-9]' then k end
  from (select lower(regexp_replace(p_number, '[\s/.-]+', '', 'g')) as k) s;
$$;
comment on function public.consumer_key(text) is
  'A consumer number as it is compared: spaces, "-", "/" and "." removed, lower-cased; NULL unless a digit 1-9 is left (placeholders such as NA, Nil, 0). Twin of normaliseConsumerNumber() in src/lib/domain/duplicate-sales.ts.';

-- Every digit of a field, run together; NULL when there is none.
create or replace function public.digits_only(p_value text)
returns text language sql immutable strict parallel safe as $$
  select nullif(regexp_replace(p_value, '[^0-9]', '', 'g'), '');
$$;

-- ---------------------------------------------------------------------------
-- 2. Service-only plants
-- ---------------------------------------------------------------------------
-- installer: 'BSS' for a plant BSS installed before the app, else the
-- installer's name (NULL when not known). Brands as on projects.
create table if not exists public.service_plants (
  id uuid primary key default gen_random_uuid(),
  client_name text not null,
  client_phone text,
  address text,
  location_url text,
  consumer_number text,
  kseb_section text,
  plant_capacity text,
  panel_brand text,
  inverter_brand text,
  installer text,
  installed_on date,
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_plants_client_name_valid
    check (client_name = btrim(client_name) and char_length(client_name) between 1 and 200),
  -- Someone to find it by: a consumer number or a phone.
  constraint service_plants_reachable
    check (public.consumer_key(consumer_number) is not null
           or public.digits_only(client_phone) is not null),
  constraint service_plants_client_phone_length
    check (client_phone is null or char_length(client_phone) <= 100),
  constraint service_plants_address_length
    check (address is null or char_length(address) <= 1000),
  constraint service_plants_location_url_https
    check (location_url is null
           or (location_url ~ '^https://[^[:space:]]+$' and char_length(location_url) <= 2000)),
  constraint service_plants_consumer_number_length
    check (consumer_number is null or char_length(consumer_number) <= 50),
  -- One connection, one number: no list ("…941, …942") and no sheet's
  -- trailing commas, so its key is the number itself.
  constraint service_plants_one_consumer_number
    check (consumer_number is null or consumer_number !~ '[,;&|\r\n]'),
  constraint service_plants_kseb_section_length
    check (kseb_section is null or char_length(kseb_section) <= 100),
  constraint service_plants_plant_capacity_length
    check (plant_capacity is null or char_length(plant_capacity) <= 100),
  constraint service_plants_panel_brand_valid
    check (panel_brand is null
           or (panel_brand = btrim(panel_brand) and char_length(panel_brand) between 1 and 80)),
  constraint service_plants_inverter_brand_valid
    check (inverter_brand is null
           or (inverter_brand = btrim(inverter_brand) and char_length(inverter_brand) between 1 and 80)),
  constraint service_plants_installer_valid
    check (installer is null
           or (installer = btrim(installer) and char_length(installer) between 1 and 200)),
  constraint service_plants_notes_length
    check (notes is null or char_length(notes) <= 1000)
);
comment on table public.service_plants is
  'Plants BSS services but did not install (or installed before the app): the site of their service tickets. The office and supervisors record and edit them; can_delete() deletes one with no tickets.';
comment on column public.service_plants.installer is
  'Who installed the plant: ''BSS'' for a plant BSS installed before the app, else the installer''s name; NULL when not known.';
comment on column public.service_plants.location_url is
  'An optional Google Maps link to the site (https only).';

-- One plant per consumer number, whatever spaces or dashes it was typed with.
create unique index if not exists uniq_service_plants_consumer_key
  on public.service_plants (public.consumer_key(consumer_number))
  where public.consumer_key(consumer_number) is not null;

-- Only the service desk records a plant — checked first, before the consumer
-- number is looked up: this BEFORE trigger runs ahead of the insert policy,
-- so anyone else would otherwise learn from the error whether a number is a
-- BSS client's. (An update reaches the trigger only for rows the update
-- policy lets through; fill_site_equipment() updates a plant's brands for its
-- engineer.) Who recorded a plant, and when, come from the session and never
-- change — not to another member, not to nobody; a server context (the seed,
-- a restore from the deletion log) keeps what it brings while that member
-- still exists, and the FK's ON DELETE SET NULL (the member's profile is
-- already gone) passes. In every context a consumer number of a live BSS
-- project (not cancelled or refunded) is refused when it is given or
-- changed: that plant's tickets are raised on its project. A sale's field
-- may hold more than one number ("…941, …942") or trail a sheet's commas
-- ("…941,,,,"): each number in it counts.
create or replace function public.guard_service_plant()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_key text := consumer_key(new.consumer_number);
begin
  if tg_op = 'INSERT' and auth.uid() is not null and not can_manage_tickets() then
    raise exception 'Only the service desk can record a service-only plant'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.created_by := auth.uid();
      new.created_at := now();
      new.updated_at := now();
    elsif new.created_by is not null
          and not exists (select 1 from profiles where id = new.created_by) then
      new.created_by := null;
    end if;
  else
    if new.created_by is distinct from old.created_by
       and (new.created_by is not null
            or exists (select 1 from profiles where id = old.created_by)) then
      new.created_by := old.created_by;
    end if;
    if auth.uid() is not null then
      new.created_at := old.created_at;
    end if;
  end if;

  if v_key is not null
     and (tg_op = 'INSERT' or v_key is distinct from consumer_key(old.consumer_number))
     and exists (
       select 1
       from projects p
       join work_orders w on w.id = p.work_order_id
       cross join lateral regexp_split_to_table(w.consumer_number, '[,;&|\r\n]+') as piece
       where p.cancellation is null
         and consumer_key(piece) = v_key
     ) then
    raise exception 'This consumer number belongs to a BSS project: raise the ticket on that project'
      using errcode = '23505',
            hint = 'Search for the consumer number when raising the ticket and pick the project.';
  end if;
  return new;
end;
$$;
drop trigger if exists t_service_plants_guard on public.service_plants;
create trigger t_service_plants_guard before insert or update on public.service_plants
  for each row execute function public.guard_service_plant();
drop trigger if exists t_service_plants_updated on public.service_plants;
create trigger t_service_plants_updated before update on public.service_plants
  for each row execute function public.touch_updated_at();

-- Deleted plants are logged like every other delete (a plant with tickets
-- cannot be deleted: service_tickets.service_plant_id is ON DELETE RESTRICT).
drop trigger if exists t_service_plants_log_delete on public.service_plants;
create trigger t_service_plants_log_delete after delete on public.service_plants
  for each row execute function public.log_deletion();
comment on table public.deleted_records is
  'Every delete made by a signed-in user, with a full snapshot of the row (written by log_deletion()): work orders, projects (with service_ticket_ids, the tickets linked at the time), milestones, payments, service tickets, service-only plants, who shared a deleted sale, incentives, instalments and profiles. Rows of one delete share its tx. Restore with SQL from the snapshot (DEPLOY.md, "Restoring a deleted sale").';

-- The office and supervisors (the service desk) read, record and edit them;
-- deleting is the one delete switch's. Engineers read a plant only through
-- their tickets (definer views and RPCs), coordinators never.
alter table public.service_plants enable row level security;
drop policy if exists service_plants_select on public.service_plants;
create policy service_plants_select on public.service_plants for select
  using ((select can_manage_tickets()));
drop policy if exists service_plants_insert on public.service_plants;
create policy service_plants_insert on public.service_plants for insert
  with check ((select can_manage_tickets()));
drop policy if exists service_plants_update on public.service_plants;
create policy service_plants_update on public.service_plants for update
  using ((select can_manage_tickets()))
  with check ((select can_manage_tickets()));
drop policy if exists service_plants_delete on public.service_plants;
create policy service_plants_delete on public.service_plants for delete
  using ((select can_delete()));
revoke all on public.service_plants from anon;

-- ---------------------------------------------------------------------------
-- 3. A ticket's site: a BSS project or a service-only plant
-- ---------------------------------------------------------------------------
alter table public.service_tickets
  add column if not exists service_plant_id uuid
    references public.service_plants(id) on delete restrict;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'service_tickets_one_site') then
    alter table public.service_tickets add constraint service_tickets_one_site
      check (project_id is null or service_plant_id is null);
  end if;
end $$;
create index if not exists idx_tickets_service_plant
  on public.service_tickets (service_plant_id)
  where service_plant_id is not null;
comment on column public.service_tickets.service_plant_id is
  'The service-only plant the ticket is for (a ticket is for a BSS project or a plant, never both). Set and changed by the service desk only.';

-- Service tickets: as before (20261218120000), and (c) a request raised by
-- someone who does not manage tickets is for a BSS project: only the service
-- desk raises a ticket for a service-only plant. Moving a ticket to another
-- site is the desk's too — (b) already keeps field staff to the status.
create or replace function public.guard_service_ticket()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- (a) Only a service engineer can hold a ticket: someone who HOLDS the role,
  --     whichever of their roles they are working in. FOR SHARE: an office
  --     edit taking the role away waits for this ticket, or this ticket waits
  --     for the edit and then finds the role gone — never both.
  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    perform 1 from profiles
     where id = new.assigned_to and 'service_engineer' = any (roles)
       for share;
    if not found then
      raise exception 'A service ticket can only be assigned to a service engineer'
        using errcode = '23514';
    end if;
  end if;

  -- (b) Field staff move the status; the rest of the sheet — and which site
  --     the ticket is for — belongs to those who manage tickets (the office
  --     and supervisors). Server-side contexts (auth.uid() IS NULL) are exempt
  --     too.
  if tg_op = 'UPDATE' and auth.uid() is not null and not can_manage_tickets() then
    if (to_jsonb(new) - array['status', 'updated_at'])
       is distinct from (to_jsonb(old) - array['status', 'updated_at']) then
      raise exception 'Service engineers can only change a ticket''s status'
        using errcode = '42501';
    end if;
    if new.status is distinct from old.status then
      -- A closed ticket stays closed; reopening is the office's decision.
      if old.status::text not in ('open', 'scheduled', 'in_progress') then
        raise exception 'Service engineers cannot reopen a completed or cancelled ticket'
          using errcode = '42501';
      end if;
      if new.status::text not in ('in_progress', 'completed') then
        raise exception 'Service engineers can only mark a ticket in progress or completed'
          using errcode = '42501';
      end if;
    end if;
  end if;

  -- (c) A request raised by someone who does not manage tickets (a coordinator,
  --     for a client of theirs) is for a BSS project and carries only the
  --     project, the type and the complaint: the service sheet, the charges
  --     and every date start empty. Whether they may raise it at all is
  --     ticket_coordinator_insert's.
  if tg_op = 'INSERT' and auth.uid() is not null and not can_manage_tickets() then
    if new.service_plant_id is not null then
      raise exception 'Only the service desk can raise a ticket for a service-only plant'
        using errcode = '42501';
    end if;
    new.scheduled_date := null;
    new.service_date := null;
    new.sys_capacity := null;
    new.sys_loading_capacity := null;
    new.sys_make := null;
    new.sys_model := null;
    new.sys_serial_no := null;
    new.bat_capacity_ah := null;
    new.bat_make := null;
    new.bat_model := null;
    new.bat_qty := null;
    new.bat_bank_nos := null;
    new.spv_module_capacity := null;
    new.spv_make := null;
    new.spv_voc := null;
    new.spv_total_nos := null;
    new.spv_total_watts := null;
    new.spv_no_of_strings := null;
    new.spv_string_readings := '[]'::jsonb;
    new.mppt_readings := '[]'::jsonb;
    new.battery_voltage := null;
    new.charging_current := null;
    new.battery_water_level := null;
    new.defects_found := null;
    new.action_taken := null;
    new.service_charge := 0;
    new.cost_of_spares := 0;
    new.amc_charge := 0;
    new.total := 0;
    new.created_at := now();
    new.updated_at := now();
  end if;

  -- (d) Completing a ticket without a service date stamps today (IST). Runs
  --     after (b) so the engineer's own change set is still status-only.
  if new.status = 'completed' and new.service_date is null
     and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    new.service_date := ist_today();
  end if;

  -- (e) closed_at: stamped when the status moves into completed or cancelled,
  --     cleared when a closed ticket is reopened, never set by hand. A server
  --     context may date a ticket it inserts already closed (the seed); a
  --     restored snapshot from before closed_at existed was closed at its last
  --     change at the latest (as the backfill dates it).
  if new.status::text not in ('completed', 'cancelled') then
    new.closed_at := null;
  elsif tg_op = 'INSERT' then
    new.closed_at := case
      when auth.uid() is null then coalesce(new.closed_at, new.updated_at, now())
      else now()
    end;
  elsif old.status::text not in ('completed', 'cancelled') then
    new.closed_at := now();
  else
    new.closed_at := old.closed_at;
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. The site's map pin on a sale
-- ---------------------------------------------------------------------------
alter table public.work_orders add column if not exists location_url text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'work_orders_location_url_https') then
    alter table public.work_orders add constraint work_orders_location_url_https
      check (location_url is null
             or (location_url ~ '^https://[^[:space:]]+$' and char_length(location_url) <= 2000));
  end if;
end $$;
comment on column public.work_orders.location_url is
  'An optional Google Maps link to the site (https only), for the service engineer.';

-- ---------------------------------------------------------------------------
-- 5. Plant brands
-- ---------------------------------------------------------------------------
-- Every brand on record, on BSS projects (whatever their status) and on
-- service-only plants: what a typed brand is matched against, so one brand
-- keeps one spelling from its first plant on. The office and supervisors (and
-- server contexts); nobody else.
create or replace function public.equipment_brands()
returns table (kind text, brand text)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is not null and not can_manage_tickets() then
    raise exception 'Only the office and supervisors can read the brand figures'
      using errcode = '42501';
  end if;
  return query
    select 'panel'::text, p.panel_brand from projects p where p.panel_brand is not null
    union
    select 'panel'::text, s.panel_brand from service_plants s where s.panel_brand is not null
    union
    select 'inverter'::text, p.inverter_brand from projects p where p.inverter_brand is not null
    union
    select 'inverter'::text, s.inverter_brand from service_plants s where s.inverter_brand is not null
    order by 1, 2;
end;
$$;
revoke execute on function public.equipment_brands() from public, anon;
grant execute on function public.equipment_brands() to authenticated, service_role;

-- Records a panel and/or inverter brand missing on a ticket's site (its BSS
-- project or service-only plant) and returns the site's brands. A brand on
-- record is never overwritten; a typed brand is tidied (spaces) and takes the
-- spelling of a brand on record that matches it whatever its case (the one
-- with capitals and small letters first, then in capitals, then in small
-- letters, as recordedBrandsOf() orders them). The office and supervisors,
-- and the engineer the ticket is assigned to while working as one (and server
-- contexts); a ticket the caller may not work on reads as refused.
create or replace function public.fill_site_equipment(
  p_ticket_id uuid,
  p_panel text default null,
  p_inverter text default null
)
returns table (panel_brand text, inverter_brand text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_project uuid;
  v_plant uuid;
  v_panel text := nullif(btrim(regexp_replace(coalesce(p_panel, ''), '\s+', ' ', 'g')), '');
  v_inverter text := nullif(btrim(regexp_replace(coalesce(p_inverter, ''), '\s+', ' ', 'g')), '');
begin
  select t.project_id, t.service_plant_id
    into v_project, v_plant
  from service_tickets t
  where t.id = p_ticket_id
    and (auth.uid() is null
         or can_manage_tickets()
         or (t.assigned_to = auth.uid() and is_service_engineer()));
  if not found then
    raise exception 'Only the service desk or the engineer on this ticket can record the plant''s brands'
      using errcode = '42501';
  end if;
  if v_project is null and v_plant is null then
    raise exception 'This ticket is not linked to a plant' using errcode = '22023';
  end if;
  if char_length(v_panel) > 80 or char_length(v_inverter) > 80 then
    raise exception 'A brand can be at most 80 characters' using errcode = '23514';
  end if;

  select coalesce((
    select k.brand
    from (
      select p.panel_brand as brand from projects p where p.panel_brand is not null
      union
      select s.panel_brand from service_plants s where s.panel_brand is not null
    ) k
    where lower(regexp_replace(k.brand, '\s+', ' ', 'g')) = lower(v_panel)
    order by case when k.brand <> lower(k.brand) and k.brand <> upper(k.brand) then 0
                  when k.brand <> lower(k.brand) then 1
                  else 2 end,
             k.brand
    limit 1), v_panel)
    into v_panel;
  select coalesce((
    select k.brand
    from (
      select p.inverter_brand as brand from projects p where p.inverter_brand is not null
      union
      select s.inverter_brand from service_plants s where s.inverter_brand is not null
    ) k
    where lower(regexp_replace(k.brand, '\s+', ' ', 'g')) = lower(v_inverter)
    order by case when k.brand <> lower(k.brand) and k.brand <> upper(k.brand) then 0
                  when k.brand <> lower(k.brand) then 1
                  else 2 end,
             k.brand
    limit 1), v_inverter)
    into v_inverter;

  if v_project is not null then
    update projects p
       set panel_brand = coalesce(p.panel_brand, v_panel),
           inverter_brand = coalesce(p.inverter_brand, v_inverter)
     where p.id = v_project
       and ((p.panel_brand is null and v_panel is not null)
            or (p.inverter_brand is null and v_inverter is not null));
    return query
      select p.panel_brand, p.inverter_brand from projects p where p.id = v_project;
  else
    update service_plants s
       set panel_brand = coalesce(s.panel_brand, v_panel),
           inverter_brand = coalesce(s.inverter_brand, v_inverter)
     where s.id = v_plant
       and ((s.panel_brand is null and v_panel is not null)
            or (s.inverter_brand is null and v_inverter is not null));
    return query
      select s.panel_brand, s.inverter_brand from service_plants s where s.id = v_plant;
  end if;
end;
$$;
revoke execute on function public.fill_site_equipment(uuid, text, text) from public, anon;
grant execute on function public.fill_site_equipment(uuid, text, text) to authenticated, service_role;

commit;
