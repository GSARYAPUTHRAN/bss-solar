-- ============================================================================
-- BSS Solar — Team feedback: supervisors, ticket access, feasibility on the
-- work order, the stage clock, plant brands, documents handover (2026-12-17)
-- ----------------------------------------------------------------------------
-- 1. Supervisor. is_supervisor() and can_manage_tickets() (= the office or a
--    supervisor; app twin TICKET_MANAGER_ROLES / canManageTickets()). A
--    supervisor has the office's powers inside the ticket module only — never
--    sales, money or deletes (is_admin() is unchanged). Admins delete
--    supervisors like other field roles; a member who owns or shares sales is
--    never made a supervisor (guard_profile_role).
--
-- 2. Service tickets. Supervisors read, raise and edit every ticket. A
--    coordinator raises one for a client of theirs: own project, own name,
--    open, unassigned — the request carries only the project, the type and the
--    complaint (guard_service_ticket empties the rest). closed_at records when
--    a ticket was completed or cancelled (the ticket timer). Supervisors and
--    coordinators read the service engineers' profile rows.
--
-- 3. KSEB feasibility on the work order. work_orders.feasibility_date (solar
--    only) is kept equal to projects.feasibility_date — still the clock's
--    column — by three triggers (a new project inherits it; a change on either
--    side is copied to the other, guarded with IS DISTINCT FROM so they cannot
--    loop). Once a work order has left 'pending' with a date, only the office
--    changes it, and a date a coordinator gives is never in the future. The
--    previous build's expiring-alert claims move to the work-order keys the
--    alerts now use. Approving a work order that has the date creates its project
--    with the three pre-feasibility milestones done (dated the feasibility day)
--    and the plant at material dispatch. A feasibility is valid 30 days and is
--    never renewed; feasibility_warning_days() = 10 is the expiring window.
--    feasibility_periods() / feasibility_renewal_fee() stay for the previous
--    build (deprecated).
--
-- 4. Projects. stage_entered_at (restamped whenever the stage changes, and on
--    reinstating or un-commissioning; the kanban's "days in stage").
--    panel_brand / inverter_brand: a solar plant is commissioned with both on
--    record (23514 otherwise, on the project and on its last open milestone;
--    inserts, custom plans and a project set up in the transaction that
--    created it — the import — are exempt). The invoices & certificates
--    handover: documents_handed_over_on / _by (stamped from the session) /
--    documents_note.
--
-- 5. equipment_brand_stats(), equipment_brands() and ticket_project_options
--    (definer view) for the ticket module; the list views and KPIs follow in
--    20261217120200.
--
-- Expand-only: the previous build keeps working against this schema until the
-- code deploys (its own commissioning of a solar plant without brands is
-- refused with the message above, before the last milestone is saved).
-- Idempotent; safe to re-run.
-- ============================================================================

begin;
-- Fail fast rather than queue every request behind a long transaction.
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------
-- Is the caller a supervisor (the service desk)? Compared as text, like
-- is_admin().
create or replace function public.is_supervisor()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and role::text = 'supervisor'
  );
$$;

-- May the caller run the ticket module — every ticket, raise, assign,
-- schedule, edit? The office and supervisors. App twin: TICKET_MANAGER_ROLES /
-- canManageTickets() in src/lib/domain/role.ts. Deleting a ticket stays the
-- office's.
create or replace function public.can_manage_tickets()
returns boolean language sql security definer stable set search_path = public as $$
  select public.is_admin() or public.is_supervisor();
$$;

grant execute on function public.is_supervisor() to anon, authenticated, service_role;
grant execute on function public.can_manage_tickets() to anon, authenticated, service_role;

-- The last days before a feasibility's deadline count as "expiring" (KPIs,
-- filters, badges). Mirrored as FEASIBILITY_WARNING_DAYS in lib/domain/kseb.ts.
create or replace function public.feasibility_warning_days()
returns integer language sql immutable as $$
  select 10;
$$;
grant execute on function public.feasibility_warning_days() to anon, authenticated, service_role;

comment on function public.feasibility_periods(date, date) is
  'DEPRECATED (2026-12-17): KSEB no longer renews a feasibility (valid 30 days from its date, never renewed). Kept for the previous build; drop in a later release.';
comment on function public.feasibility_renewal_fee() is
  'DEPRECATED (2026-12-17): KSEB no longer renews a feasibility, so there is no renewal fee. Kept for the previous build; drop in a later release.';

-- ---------------------------------------------------------------------------
-- 2. Profiles
-- ---------------------------------------------------------------------------
-- Supervisors assign engineers and coordinators see who services their
-- clients: both read the service engineers' profile rows (name, role, phone),
-- nobody else's.
drop policy if exists profiles_select_engineers on public.profiles;
create policy profiles_select_engineers on public.profiles for select using (
  role::text = 'service_engineer'
  and (select current_user_role())::text in ('supervisor', 'coordinator')
);

-- An Admin deletes the field roles (coordinators, engineers, supervisors),
-- never another Admin.
drop policy if exists profiles_delete on public.profiles;
create policy profiles_delete on public.profiles
  for delete using (
    can_delete()
    and role::text <> 'superadmin'
    and id <> auth.uid()
    and (is_superadmin() or role::text in ('coordinator', 'service_engineer', 'supervisor'))
  );

-- Role guard (20261125120000) with one more integrity rule: a member who owns
-- or shares sales is never made a supervisor either (supervisors own no sales).
create or replace function public.guard_profile_role()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and auth.uid() is not null then
    if not public.is_admin() then
      raise exception 'Only an administrator can change a user role'
        using errcode = '42501';
    end if;

    if new.role::text = 'superadmin' or old.role::text = 'superadmin' then
      raise exception 'The SuperAdmin role cannot be granted or revoked from the application'
        using errcode = '42501';
    end if;

    if old.role::text = 'admin' and not public.is_superadmin() then
      raise exception 'Only the Super Admin can change an admin''s role'
        using errcode = '42501';
    end if;
  end if;

  if new.role is distinct from old.role then
    if new.role::text in ('service_engineer', 'supervisor') and (
         exists (select 1 from work_order_coordinators where coordinator_id = new.id)
      or exists (select 1 from work_orders where coordinator_id = new.id)
      or exists (select 1 from projects where coordinator_id = new.id)
    ) then
      raise exception 'This member still owns or shares work orders or projects — take them off those sales before making them a %',
        replace(new.role::text, '_', ' ')
        using errcode = '23514';
    end if;
    if old.role::text = 'service_engineer' and exists (
      select 1 from service_tickets
      where assigned_to = new.id
        and status::text in ('open', 'scheduled', 'in_progress')
    ) then
      raise exception 'This engineer still holds open service tickets — reassign them before changing the role'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Service tickets
-- ---------------------------------------------------------------------------
-- closed_at: when a ticket was completed or cancelled. Backfilled once, when
-- the column is added: a closed ticket was closed at its last change at the
-- latest — and a completed one by the end of its service day (IST), since the
-- office often fills in the sheet days after the visit (never before the
-- ticket was raised). The touch and guard triggers stay off for it, so
-- updated_at keeps meaning "last edited" (the reports read it).
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'service_tickets'
      and column_name = 'closed_at'
  ) then
    alter table public.service_tickets add column closed_at timestamptz;
    alter table public.service_tickets
      disable trigger t_ticket_updated,
      disable trigger t_ticket_guard;
    update public.service_tickets
       set closed_at = case
         when status::text = 'completed' and service_date is not null then
           least(updated_at, greatest(
             created_at,
             ((service_date + 1)::timestamp at time zone 'Asia/Kolkata') - interval '1 second'))
         else updated_at
       end
     where status::text in ('completed', 'cancelled');
    alter table public.service_tickets
      enable trigger t_ticket_updated,
      enable trigger t_ticket_guard;
  end if;
end $$;

comment on column public.service_tickets.closed_at is
  'When the ticket was completed or cancelled (stamped by guard_service_ticket); NULL while it is open.';

-- A ticket's number is the system's: assigned on insert when none is given,
-- and always for a request raised by someone who does not manage tickets (a
-- coordinator), so a number can never be forged or taken ahead of the sequence.
create or replace function public.assign_ticket_no()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.ticket_no is null
     or (auth.uid() is not null and not public.can_manage_tickets()) then
    new.ticket_no :=
      'BSS-'
      || to_char((now() at time zone 'Asia/Kolkata'), 'YYMM')
      || '-'
      || lpad(nextval('service_ticket_no_seq')::text, 4, '0');
  end if;
  return new;
end;
$$;

-- Service tickets: (a) only a service engineer can hold one; (b) field staff
-- may change ONLY the status, and only to in_progress / completed — the trigger
-- diffs the whole row, so new columns are protected automatically; (c) a
-- request raised by someone who does not manage tickets starts with an empty
-- sheet; (d) completing a ticket without a service date stamps today (IST);
-- (e) closed_at follows the status.
create or replace function public.guard_service_ticket()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- (a) Only a service engineer can hold a ticket.
  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to)
     and not exists (
       select 1 from profiles
       where id = new.assigned_to and role = 'service_engineer'
     ) then
    raise exception 'A service ticket can only be assigned to a service engineer'
      using errcode = '23514';
  end if;

  -- (b) Field staff move the status; the rest of the sheet belongs to those who
  --     manage tickets (the office and supervisors). Server-side contexts
  --     (auth.uid() IS NULL) are exempt too.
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
  --     for a client of theirs) carries only the project, the type and the
  --     complaint: the service sheet, the charges and every date start empty.
  --     Whether they may raise it at all is ticket_coordinator_insert's.
  if tg_op = 'INSERT' and auth.uid() is not null and not can_manage_tickets() then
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

-- The office and supervisors read every ticket; the assigned engineer theirs;
-- a coordinator the tickets on their projects (every coordinator of the sale).
drop policy if exists ticket_select on public.service_tickets;
create policy ticket_select on public.service_tickets for select using (
  (select can_manage_tickets())
  or assigned_to = (select auth.uid())
  or project_id in (select my_project_ids())
);

-- Supervisors raise and edit tickets (the office already does through
-- ticket_admin_write). Deleting stays the office's (ticket_admin_write).
drop policy if exists ticket_manager_insert on public.service_tickets;
create policy ticket_manager_insert on public.service_tickets for insert
  with check ((select can_manage_tickets()));
drop policy if exists ticket_manager_update on public.service_tickets;
create policy ticket_manager_update on public.service_tickets for update
  using ((select can_manage_tickets()))
  with check ((select can_manage_tickets()));

-- A coordinator raises a ticket for a client of theirs: on one of their own
-- projects (shared sales included), in their own name, open and unassigned —
-- the office or a supervisor assigns an engineer. Coordinators never update or
-- delete tickets.
drop policy if exists ticket_coordinator_insert on public.service_tickets;
create policy ticket_coordinator_insert on public.service_tickets for insert
  with check (
    (select current_user_role())::text = 'coordinator'
    and project_id in (select my_project_ids())
    and created_by = (select auth.uid())
    and assigned_to is null
    and status = 'open'
  );

-- ---------------------------------------------------------------------------
-- 4. KSEB feasibility on the work order
-- ---------------------------------------------------------------------------
-- Backfilled once, when the column is added, from the projects that carry it
-- (the touch trigger stays off so updated_at keeps meaning "last edited").
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'work_orders'
      and column_name = 'feasibility_date'
  ) then
    alter table public.work_orders add column feasibility_date date;
    alter table public.work_orders disable trigger t_wo_updated;
    update public.work_orders w
       set feasibility_date = p.feasibility_date
      from public.projects p
     where p.work_order_id = w.id and p.feasibility_date is not null;
    alter table public.work_orders enable trigger t_wo_updated;
  end if;

  -- A custom plan has no KSEB process.
  if not exists (select 1 from pg_constraint where conname = 'work_orders_feasibility_solar_only') then
    alter table public.work_orders add constraint work_orders_feasibility_solar_only
      check (plan_type = 'solar' or feasibility_date is null);
  end if;
end $$;

comment on column public.work_orders.feasibility_date is
  'The KSEB feasibility date (solar only), captured with the sale. Kept equal to projects.feasibility_date — the clock''s column — by trigger. Valid 30 days, never renewed.';

-- Work-order guard (20261104120100) + the feasibility date locks like the
-- amounts: once an order has left 'pending' with a date, only the office
-- changes it (a coordinator may still add a missing one). A date a coordinator
-- gives — new or changed — is today or earlier (IST): it becomes the project's
-- clock.
create or replace function public.guard_work_order_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.plan_type is distinct from old.plan_type
     and exists (select 1 from projects p where p.work_order_id = new.id) then
    raise exception 'The plan is fixed once the work order has a project'
      using errcode = '23514';
  end if;

  if auth.uid() is not null and not public.is_admin() then
    if new.feasibility_date > ist_today()
       and (tg_op = 'INSERT' or new.feasibility_date is distinct from old.feasibility_date) then
      raise exception 'The KSEB feasibility date cannot be in the future'
        using errcode = '23514';
    end if;

    if tg_op = 'INSERT' then
      if new.status is distinct from 'pending' then
        raise exception 'A new work order starts as pending; only the office can approve or reject it'
          using errcode = '42501';
      end if;
      return new;
    end if;

    if new.status is distinct from old.status then
      raise exception 'Only an administrator can change a work order status'
        using errcode = '42501';
    end if;
    if new.coordinator_id is distinct from old.coordinator_id then
      raise exception 'Only an administrator can reassign a work order'
        using errcode = '42501';
    end if;
    if old.status <> 'pending'
       and (coalesce(new.advance_amount, 0) is distinct from coalesce(old.advance_amount, 0)
            or new.total_cost is distinct from old.total_cost
            or new.advance_method is distinct from old.advance_method
            or new.advance_paid_on is distinct from old.advance_paid_on
            or new.advance_reference is distinct from old.advance_reference) then
      raise exception 'Only the office can change the amounts of an approved or rejected work order'
        using errcode = '42501';
    end if;
    if old.status <> 'pending'
       and old.feasibility_date is not null
       and new.feasibility_date is distinct from old.feasibility_date then
      raise exception 'Only the office can change the KSEB feasibility date of an approved or rejected work order'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

-- (a) A new project takes its work order's feasibility date (approval, the
--     app's fallback insert) unless it brings its own (the import, the seed).
create or replace function public.inherit_work_order_feasibility()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.feasibility_date := coalesce(
    new.feasibility_date,
    (select w.feasibility_date from work_orders w where w.id = new.work_order_id)
  );
  return new;
end;
$$;

-- (b) A change on the work order (a coordinator's form, the office's) moves
--     its project's clock too — past the office-only project policies.
create or replace function public.sync_work_order_feasibility()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update projects
     set feasibility_date = new.feasibility_date
   where work_order_id = new.id
     and feasibility_date is distinct from new.feasibility_date;
  return null;
end;
$$;

-- (c) A project's date (the import, the office's correction, the date KSEB
--     clearance captures) is the work order's too.
create or replace function public.sync_project_feasibility()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update work_orders
     set feasibility_date = new.feasibility_date
   where id = new.work_order_id
     and feasibility_date is distinct from new.feasibility_date;
  return null;
end;
$$;

-- Named to run before t_proj_plan (BEFORE triggers fire in name order), which
-- refuses a date on a custom plan.
drop trigger if exists t_proj_feasibility_inherit on public.projects;
create trigger t_proj_feasibility_inherit
  before insert on public.projects
  for each row execute function public.inherit_work_order_feasibility();

drop trigger if exists t_wo_sync_feasibility on public.work_orders;
create trigger t_wo_sync_feasibility
  after update of feasibility_date on public.work_orders
  for each row when (old.feasibility_date is distinct from new.feasibility_date)
  execute function public.sync_work_order_feasibility();

drop trigger if exists t_proj_sync_feasibility on public.projects;
create trigger t_proj_sync_feasibility
  after insert or update of feasibility_date on public.projects
  for each row execute function public.sync_project_feasibility();

-- The expiring alerts are now claimed per work order, not per project
-- ('feasibility.expiring:<work order>:<deadline>:d<step>'). The previous
-- build's claims ('feasibility.expiring:<project>:<deadline>:d7' / ':d1') are
-- carried over to the new keys, so an alert already sent is not sent again
-- after the deploy. Re-running adds nothing (the primary key).
insert into public.notification_dedupe (recipient_id, dedupe_key, created_at)
select d.recipient_id,
       'feasibility.expiring:' || p.work_order_id
         || substr(d.dedupe_key, length('feasibility.expiring:' || p.id) + 1),
       d.created_at
from public.notification_dedupe d
join public.projects p on p.id::text = split_part(d.dedupe_key, ':', 2)
where d.dedupe_key like 'feasibility.expiring:%'
on conflict (recipient_id, dedupe_key) do nothing;

-- Approval creates the project (20260709120000). A solar sale approved with its
-- KSEB feasibility already has the steps before it done: they are completed
-- (dated the feasibility day, 00:00 IST) and the plant starts at material
-- dispatch. The project took the date from its work order (trigger above).
create or replace function public.create_project_on_approval()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_project uuid;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    insert into public.projects (work_order_id, coordinator_id)
    values (new.id, new.coordinator_id)
    on conflict (work_order_id) do nothing
    returning id into v_project;

    if v_project is not null and new.plan_type = 'solar' and new.feasibility_date is not null then
      update public.project_milestones
         set status = 'completed',
             completed_at = new.feasibility_date::timestamp at time zone 'Asia/Kolkata'
       where project_id = v_project
         and stage in ('site_feasibility_survey', 'kseb_portal_registration', 'kseb_feasibility_clearance');
      update public.projects
         set current_stage = 'material_dispatch'
       where id = v_project;
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Projects: the stage clock, plant brands, documents handover
-- ---------------------------------------------------------------------------
-- stage_entered_at, backfilled once when the column is added: the latest
-- completion among the milestones before the current stage, never earlier than
-- the start (imported projects have no milestone dates: their start).
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects'
      and column_name = 'stage_entered_at'
  ) then
    alter table public.projects
      add column stage_entered_at timestamptz not null default now();
    alter table public.projects disable trigger t_proj_updated;
    update public.projects p
       set stage_entered_at = greatest(p.started_at, (
         select max(m.completed_at)
         from public.project_milestones m
         join public.project_milestones cur
           on cur.project_id = m.project_id and cur.stage = p.current_stage
         where m.project_id = p.id
           and m.status = 'completed'
           and m.sort_order < cur.sort_order
       ));
    alter table public.projects enable trigger t_proj_updated;
  end if;
end $$;

comment on column public.projects.stage_entered_at is
  'When the project entered its current stage (restamped by trigger whenever current_stage changes, and when a project is reinstated or un-commissioned).';

alter table public.projects
  add column if not exists panel_brand text,
  add column if not exists inverter_brand text,
  add column if not exists documents_handed_over_on date,
  add column if not exists documents_handed_over_by uuid
    references public.profiles(id) on delete set null,
  add column if not exists documents_note text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'projects_panel_brand_valid') then
    alter table public.projects add constraint projects_panel_brand_valid
      check (panel_brand is null
             or (panel_brand = btrim(panel_brand) and char_length(panel_brand) between 1 and 80));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'projects_inverter_brand_valid') then
    alter table public.projects add constraint projects_inverter_brand_valid
      check (inverter_brand is null
             or (inverter_brand = btrim(inverter_brand) and char_length(inverter_brand) between 1 and 80));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'projects_documents_note_length') then
    alter table public.projects add constraint projects_documents_note_length
      check (documents_note is null or char_length(documents_note) <= 500);
  end if;
end $$;

comment on column public.projects.panel_brand is
  'The plant''s solar panel brand. A solar plant is commissioned with both brands on record (guard_project_commissioning).';
comment on column public.projects.inverter_brand is
  'The plant''s inverter brand. A solar plant is commissioned with both brands on record (guard_project_commissioning).';
comment on column public.projects.documents_handed_over_on is
  'The day every invoice and certificate was handed to the customer (after commissioning and full payment).';
comment on column public.projects.documents_handed_over_by is
  'Who marked the documents handed over (stamped from the session by stamp_project_documents).';

-- A new project keeps the stage_entered_at it is given (a restore from the
-- deletion log; otherwise the default, now()) — a snapshot from before this
-- column falls back to started_at. A project set up in the transaction that
-- created it (the import, approval) is dated like the backfill above: the
-- latest completion before its stage, never earlier than its start. After
-- that, every change of stage restamps it, and so does coming back into the
-- pipeline — reinstated, or un-commissioned — so the time spent cancelled or
-- commissioned is not counted as time in the stage.
create or replace function public.stamp_project_stage_entered()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.stage_entered_at := coalesce(new.stage_entered_at, new.started_at, now());
  elsif old.created_at = now() then
    new.stage_entered_at := greatest(new.started_at, (
      select max(m.completed_at)
      from project_milestones m
      join project_milestones cur
        on cur.project_id = m.project_id and cur.stage = new.current_stage
      where m.project_id = new.id
        and m.status = 'completed'
        and m.sort_order < cur.sort_order
    ));
  elsif new.current_stage is distinct from old.current_stage
     or (old.cancellation is not null and new.cancellation is null)
     or (old.is_completed and not new.is_completed) then
    new.stage_entered_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists t_proj_stage_entered on public.projects;
create trigger t_proj_stage_entered
  before insert or update of current_stage, cancellation, is_completed on public.projects
  for each row execute function public.stamp_project_stage_entered();

-- A solar plant is commissioned with its panel and inverter brands on record.
-- Custom plans are exempt; so is a project set up in the transaction that
-- created it (the onboarding import inserts the row, then moves it to its
-- stage), and inserts never pass here.
create or replace function public.guard_project_commissioning()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.panel_brand is null or new.inverter_brand is null)
     and old.created_at <> now()
     and (select w.plan_type from work_orders w where w.id = new.work_order_id) = 'solar' then
    raise exception 'Record the panel and inverter brands before commissioning'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists t_proj_guard_commissioning on public.projects;
create trigger t_proj_guard_commissioning
  before update on public.projects
  for each row when (new.is_completed and not old.is_completed)
  execute function public.guard_project_commissioning();

-- The same rule one step earlier, on the last open milestone. The previous
-- build commissions in two requests — the milestone, then the project — so
-- without this its milestone would be saved and only the project refused,
-- leaving every step done on a plant that is not commissioned. The app records
-- the brands before it writes the milestone. Exempt like the guard above (custom
-- plans, the transaction that created the project: the import, approval), and
-- cancelled projects, whose milestones are locked in the app.
create or replace function public.guard_milestone_commissioning()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (
       select 1
       from projects p
       join work_orders w on w.id = p.work_order_id
       where p.id = new.project_id
         and w.plan_type = 'solar'
         and not p.is_completed
         and p.cancellation is null
         and p.created_at <> now()
         and (p.panel_brand is null or p.inverter_brand is null)
     )
     and not exists (
       select 1 from project_milestones m
       where m.project_id = new.project_id
         and m.id <> new.id
         and m.status <> 'completed'
     ) then
    raise exception 'Record the panel and inverter brands before commissioning'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists t_ms_guard_commissioning on public.project_milestones;
create trigger t_ms_guard_commissioning
  before update on public.project_milestones
  for each row when (new.status = 'completed' and old.status is distinct from 'completed')
  execute function public.guard_milestone_commissioning();

-- Who marked the documents handed over comes from the session, never from the
-- request: stamped when the date changes (cleared with it); otherwise a forged
-- value is put back, while the FK's ON DELETE SET NULL (a profile deleted)
-- passes untouched. A server context inserting a project (a restore from the
-- deletion log) keeps the name it brings while that member still exists.
create or replace function public.stamp_project_documents()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' and auth.uid() is null then
    if new.documents_handed_over_on is null
       or not exists (select 1 from profiles where id = new.documents_handed_over_by) then
      new.documents_handed_over_by := null;
    end if;
  elsif tg_op = 'INSERT'
     or new.documents_handed_over_on is distinct from old.documents_handed_over_on then
    new.documents_handed_over_by := case
      when new.documents_handed_over_on is null then null
      else auth.uid()
    end;
  elsif new.documents_handed_over_by is not null
        and new.documents_handed_over_by is distinct from old.documents_handed_over_by then
    new.documents_handed_over_by := old.documents_handed_over_by;
  end if;
  return new;
end;
$$;
drop trigger if exists t_proj_stamp_documents on public.projects;
create trigger t_proj_stamp_documents
  before insert or update of documents_handed_over_on, documents_handed_over_by on public.projects
  for each row execute function public.stamp_project_documents();

-- ---------------------------------------------------------------------------
-- 6. The ticket module's reads
-- ---------------------------------------------------------------------------
-- Live commissioned plants per panel and inverter brand: the ticket filters,
-- the services report's "Complaints by brand" and the brand suggestions. One
-- brand typed in two cases is one row, shown in its most common spelling. The
-- office and supervisors (and server contexts); nobody else.
create or replace function public.equipment_brand_stats()
returns table (kind text, brand text, plants bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is not null and not can_manage_tickets() then
    raise exception 'Only the office and supervisors can read the brand figures'
      using errcode = '42501';
  end if;
  return query
    select 'panel'::text, mode() within group (order by p.panel_brand), count(*)::bigint
    from projects p
    where p.is_completed and p.cancellation is null and p.panel_brand is not null
    group by lower(p.panel_brand)
    union all
    select 'inverter'::text, mode() within group (order by p.inverter_brand), count(*)::bigint
    from projects p
    where p.is_completed and p.cancellation is null and p.inverter_brand is not null
    group by lower(p.inverter_brand)
    order by 1, 3 desc, 2;
end;
$$;
revoke execute on function public.equipment_brand_stats() from public, anon;
grant execute on function public.equipment_brand_stats() to authenticated, service_role;

-- Every brand on record, whatever the plant's status (in progress, cancelled
-- or commissioned): what a typed brand is matched against, so one brand keeps
-- one spelling from its first plant on. The office and supervisors (and server
-- contexts); nobody else.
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
    select 'inverter'::text, p.inverter_brand from projects p where p.inverter_brand is not null
    order by 1, 2;
end;
$$;
revoke execute on function public.equipment_brands() from public, anon;
grant execute on function public.equipment_brands() to authenticated, service_role;

-- The projects a ticket may be raised for (the ticket form's picker): all of
-- them for the office and supervisors, a coordinator's own (shared sales
-- included). A definer view with its own access filter, so a supervisor gets
-- the client's name without reading the sales tables — and no money.
create or replace view public.ticket_project_options
with (security_invoker = false) as
select
  pr.id, wo.client_name, wo.client_phone, wo.address, wo.plant_capacity,
  pr.is_completed, pr.cancellation
from projects pr
join work_orders wo on wo.id = pr.work_order_id
where (select can_manage_tickets())
   or pr.id in (select my_project_ids());

revoke all on public.ticket_project_options from anon, authenticated, service_role;
grant select on public.ticket_project_options to authenticated;

commit;
