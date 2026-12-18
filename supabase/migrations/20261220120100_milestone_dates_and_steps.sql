-- ============================================================================
-- BSS Solar — Milestone dates, the meter step, the survey on the work order
-- (2026-12-20), step 2 of 2 (step 1: the 'meter_installation' enum value)
-- ----------------------------------------------------------------------------
-- 1. Every milestone gets the day it was really done (completed_on) and when
--    and by whom it was last changed (updated_at, updated_by). completed_on is
--    never in the future (IST), only a completed step has one, and a step
--    completed without a day (the previous build) is dated from completed_at
--    (IST). updated_by/updated_at are stamped from the session, never from
--    the request; a forged value is put back.
--
-- 2. The solar steps become eight: Portal Registration -> Material Dispatch
--    -> Structure Fabrication -> Panel Installation -> WCR Submitted -> Meter
--    Installation -> KSEB Inspection -> Plant Commissioning. The Site
--    Feasibility Survey and KSEB Feasibility Clearance steps are removed from
--    the projects; 'kseb_inspection_meter' (the combined step) stays in the
--    type and is now the KSEB Inspection step. A custom plan keeps its one
--    Handover step.
--
-- 3. The site survey moves to the work order: work_orders.site_survey_on (solar
--    only, never in the future), recorded by a coordinator of the sale while
--    it is pending (the office any time). A solar work order cannot be
--    approved without BOTH its site survey date and its KSEB feasibility
--    date. Approval no longer completes any step: Portal Registration starts
--    pending, and projects start there.
--
-- 4. set_meter_installation(): the only way a coordinator changes a milestone
--    — the Meter Installation step of a live solar project of their own sale
--    (or the office). No coordinator write policy on project_milestones.
--
-- 5. import_projects(): a row may carry site_survey_on; the removed steps'
--    values (sent by the previous build) mean Portal Registration.
--
-- Backward compatible with the build still deployed while this runs: nothing
-- is renamed or dropped, the new columns are nullable, the functions keep their
-- signatures, and a milestone written without completed_on is dated by trigger.
-- The previous build does not know 'meter_installation' (such a project sits
-- in no board lane until the new build is live) and its approval of a solar
-- work order is refused until the two dates are recorded.
--
-- Existing data (idempotent; safe to re-run):
--   - work_orders.site_survey_on is backfilled from the completed survey step
--     (the IST day of completed_at);
--   - the two removed milestone rows are deleted from every project (the
--     deletion log is not written: this is a restructure, not a delete);
--   - a project that stood at a removed step moves to its next open step,
--     keeping stage_entered_at; one that stood at the old combined step stands
--     at Meter Installation with Inspection still to do, keeping it too; a
--     completed combined step is both completed, with the same dates;
--   - sort_order is renumbered 1..8 (a custom plan's single step: 8);
--   - completed_on is the IST day of completed_at (no completed_at: none).
-- ============================================================================

begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
alter table public.project_milestones
  add column if not exists completed_on date,
  add column if not exists updated_at timestamptz,
  add column if not exists updated_by uuid references public.profiles(id) on delete set null;

comment on column public.project_milestones.completed_on is
  'The day the step was really done (IST), as the person recording it says; never in the future. NULL while the step is open, and for a completed step whose day was never recorded.';
comment on column public.project_milestones.updated_at is
  'When the step was last changed by a signed-in person (stamped by stamp_milestone_update); NULL until then.';
comment on column public.project_milestones.updated_by is
  'Who last changed the step (stamped from the session by stamp_milestone_update).';

alter table public.work_orders
  add column if not exists site_survey_on date;

comment on column public.work_orders.site_survey_on is
  'The day the site survey was done (solar only, never in the future). Recorded by a coordinator of the sale (the office too); a solar work order is approved only with this and the KSEB feasibility date.';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.work_orders'::regclass
      and conname = 'work_orders_site_survey_solar_only'
  ) then
    alter table public.work_orders
      add constraint work_orders_site_survey_solar_only
      check (plan_type = 'solar' or site_survey_on is null);
  end if;
end $$;

-- A new project starts at Portal Registration (the survey step is gone).
alter table public.projects
  alter column current_stage set default 'kseb_portal_registration';

-- ---------------------------------------------------------------------------
-- 2. Existing data. Every user trigger is off for the duration: this is a
--    restructure, so nothing is stamped, logged or re-dated by it.
-- ---------------------------------------------------------------------------
alter table public.work_orders disable trigger user;
alter table public.projects disable trigger user;
alter table public.project_milestones disable trigger user;

-- 2a. The survey day moves to the work order (never past today).
update public.work_orders w
   set site_survey_on = least(
         (m.completed_at at time zone 'Asia/Kolkata')::date,
         public.ist_today())
  from public.projects p
  join public.project_milestones m
    on m.project_id = p.id
   and m.stage = 'site_feasibility_survey'
   and m.status = 'completed'
   and m.completed_at is not null
 where p.work_order_id = w.id
   and w.plan_type = 'solar'
   and w.site_survey_on is null;

-- 2b. The old combined step becomes Meter Installation + KSEB Inspection: the
--     meter step takes its status and dates, the inspection (the existing row)
--     keeps its notes and, when the old step was only in progress, waits. Only
--     projects not split yet (a re-run leaves a live inspection alone).
drop table if exists _split;
create temporary table _split on commit drop as
select m.project_id
  from public.project_milestones m
 where m.stage = 'kseb_inspection_meter'
   and not exists (
     select 1 from public.project_milestones x
      where x.project_id = m.project_id and x.stage = 'meter_installation');

insert into public.project_milestones
  (project_id, stage, sort_order, status, completed_at)
select m.project_id, 'meter_installation', 6, m.status, m.completed_at
  from public.project_milestones m
  join _split s on s.project_id = m.project_id
 where m.stage = 'kseb_inspection_meter';

update public.project_milestones m
   set status = 'pending'
  from _split s
 where s.project_id = m.project_id
   and m.stage = 'kseb_inspection_meter'
   and m.status = 'in_progress'
   and not exists (select 1 from public.projects p where p.id = m.project_id and p.is_completed);

-- 2c. A project standing at a removed step (or at the combined step) moves to
--     its next open step. Worked out BEFORE the rows go: the first open step
--     that is not a removed one. The in-progress flag moves with it.
drop table if exists _restage;
create temporary table _restage on commit drop as
select p.id as project_id,
       (select m.stage
          from public.project_milestones m
         where m.project_id = p.id
           and m.status <> 'completed'
           and m.stage not in ('site_feasibility_survey', 'kseb_feasibility_clearance')
         order by case m.stage
                    when 'kseb_portal_registration' then 1
                    when 'material_dispatch' then 2
                    when 'structure_fabrication' then 3
                    when 'panel_installation' then 4
                    when 'wcr_submitted' then 5
                    when 'meter_installation' then 6
                    when 'kseb_inspection_meter' then 7
                    when 'plant_commissioning' then 8
                  end
         limit 1) as next_stage
  from public.projects p
 where p.current_stage in
       ('site_feasibility_survey', 'kseb_feasibility_clearance', 'kseb_inspection_meter')
   and not p.is_completed;

update public.projects p
   set current_stage = r.next_stage
  from _restage r
 where r.project_id = p.id
   and r.next_stage is not null
   and p.current_stage is distinct from r.next_stage;

update public.project_milestones m
   set status = 'in_progress'
  from _restage r, public.projects p
 where r.project_id = m.project_id
   and p.id = m.project_id
   and m.stage = r.next_stage
   and m.status = 'pending'
   and exists (
     select 1 from public.project_milestones x
      where x.project_id = m.project_id
        and x.stage in ('site_feasibility_survey', 'kseb_feasibility_clearance')
        and x.status = 'in_progress');

-- 2d. The two steps go; the rest are numbered 1..8.
delete from public.project_milestones
 where stage in ('site_feasibility_survey', 'kseb_feasibility_clearance');
drop table if exists _restage;
drop table if exists _split;

update public.project_milestones
   set sort_order = case stage
         when 'kseb_portal_registration' then 1
         when 'material_dispatch' then 2
         when 'structure_fabrication' then 3
         when 'panel_installation' then 4
         when 'wcr_submitted' then 5
         when 'meter_installation' then 6
         when 'kseb_inspection_meter' then 7
         when 'plant_commissioning' then 8
       end
 where sort_order is distinct from case stage
         when 'kseb_portal_registration' then 1
         when 'material_dispatch' then 2
         when 'structure_fabrication' then 3
         when 'panel_installation' then 4
         when 'wcr_submitted' then 5
         when 'meter_installation' then 6
         when 'kseb_inspection_meter' then 7
         when 'plant_commissioning' then 8
       end;

-- 2e. The day each completed step was done: the IST day it was recorded.
update public.project_milestones
   set completed_on = (completed_at at time zone 'Asia/Kolkata')::date
 where status = 'completed'
   and completed_at is not null
   and completed_on is null;

alter table public.work_orders enable trigger user;
alter table public.projects enable trigger user;
alter table public.project_milestones enable trigger user;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.project_milestones'::regclass
      and conname = 'project_milestones_done_on_needs_completed'
  ) then
    alter table public.project_milestones
      add constraint project_milestones_done_on_needs_completed
      check (completed_on is null or status = 'completed');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. The steps a new project is seeded with
-- ---------------------------------------------------------------------------
create or replace function public.seed_project_milestones()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select w.plan_type from work_orders w where w.id = new.work_order_id) = 'custom' then
    -- No KSEB process: one Handover step.
    insert into project_milestones (project_id, stage, sort_order)
    values (new.id, 'plant_commissioning', 8);
  else
    insert into project_milestones (project_id, stage, sort_order) values
      (new.id, 'kseb_portal_registration', 1),
      (new.id, 'material_dispatch', 2),
      (new.id, 'structure_fabrication', 3),
      (new.id, 'panel_installation', 4),
      (new.id, 'wcr_submitted', 5),
      (new.id, 'meter_installation', 6),
      (new.id, 'kseb_inspection_meter', 7),
      (new.id, 'plant_commissioning', 8);
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Who changed a milestone, and the day it was done
-- ---------------------------------------------------------------------------
create or replace function public.stamp_milestone_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- The day done: only a completed step has one; a step completed without a
  -- day (the previous build) is dated from when it was recorded; a day given
  -- or changed is never in the future (IST).
  if new.status is distinct from 'completed' then
    new.completed_on := null;
  elsif new.completed_on is null then
    if (tg_op = 'INSERT' or old.status is distinct from 'completed')
       and new.completed_at is not null then
      new.completed_on := (new.completed_at at time zone 'Asia/Kolkata')::date;
    end if;
  elsif (tg_op = 'INSERT' or new.completed_on is distinct from old.completed_on)
        and new.completed_on > ist_today() then
    raise exception 'The day a step was done cannot be in the future'
      using errcode = '23514';
  end if;

  -- Who changed it and when: the session's, never the request's. A server
  -- context (a restore from the deletion log, a migration) keeps what it brings
  -- while that member exists.
  if auth.uid() is null then
    if new.updated_by is not null
       and not exists (select 1 from profiles where id = new.updated_by) then
      new.updated_by := null;
    end if;
  elsif tg_op = 'INSERT' then
    new.updated_at := null;
    new.updated_by := null;
  elsif (new.status, new.notes, new.completed_on, new.completed_at)
        is distinct from (old.status, old.notes, old.completed_on, old.completed_at) then
    new.updated_at := now();
    new.updated_by := auth.uid();
  else
    -- Nothing changed: a forged value is put back, while the FK's ON DELETE
    -- SET NULL (new value NULL, a profile deleted) passes untouched.
    new.updated_at := old.updated_at;
    if new.updated_by is not null and new.updated_by is distinct from old.updated_by then
      new.updated_by := old.updated_by;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists t_ms_stamp on public.project_milestones;
create trigger t_ms_stamp
  before insert or update on public.project_milestones
  for each row execute function public.stamp_milestone_update();

-- ---------------------------------------------------------------------------
-- 5. The work order: the survey day, and the approval gate
-- ---------------------------------------------------------------------------
create or replace function public.guard_work_order_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.plan_type is distinct from old.plan_type
     and exists (select 1 from projects p where p.work_order_id = new.id) then
    raise exception 'The plan is fixed once the work order has a project'
      using errcode = '23514';
  end if;

  -- In every context: the survey day is never in the future, and a solar work
  -- order is approved only with its site survey date AND its KSEB feasibility
  -- date. (An order INSERTed as approved — the import, the seed, a restore —
  -- is not an approval.)
  if new.site_survey_on > ist_today()
     and (tg_op = 'INSERT' or new.site_survey_on is distinct from old.site_survey_on) then
    raise exception 'The site survey date cannot be in the future'
      using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and new.status = 'approved' and old.status is distinct from 'approved'
     and new.plan_type = 'solar'
     and (new.site_survey_on is null or new.feasibility_date is null) then
    raise exception 'Record % before approving this work order',
      case
        when new.site_survey_on is null and new.feasibility_date is null
          then 'the site survey date and the KSEB feasibility date'
        when new.site_survey_on is null then 'the site survey date'
        else 'the KSEB feasibility date'
      end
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
    if old.status <> 'pending'
       and new.site_survey_on is distinct from old.site_survey_on then
      raise exception 'Only the office can change the site survey date of an approved or rejected work order'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

-- Approval creates the project and nothing else: no step is completed for it.
create or replace function public.create_project_on_approval()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    insert into public.projects (work_order_id, coordinator_id)
    values (new.id, new.coordinator_id)
    on conflict (work_order_id) do nothing;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. The coordinator's one write: the Meter Installation step
-- ---------------------------------------------------------------------------
-- The office, or a coordinator of the project's sale (working as one), sets the
-- meter step of a live solar project: pending, in progress or completed (on a
-- day, default today IST). Refused for anyone else — an engineer, a
-- supervisor, another coordinator, anon — and for a cancelled, refunded or
-- commissioned project, a custom plan, a day in the future or before WCR was
-- submitted, completing the meter before WCR is, and reopening it after the
-- KSEB inspection is done. The caller who is not allowed learns nothing about
-- whether the project exists. Derives the project's stage (restamping its
-- clock when it moves). Returns what the step was and is, so the app can
-- announce a real transition.
create or replace function public.set_meter_installation(
  p_project uuid,
  p_status milestone_status,
  p_completed_on date default null
)
returns table (
  milestone_id uuid,
  previous_status milestone_status,
  new_status milestone_status,
  done_on date
)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_plan plan_type;
  v_completed boolean;
  v_cancellation project_cancellation;
  v_ms project_milestones%rowtype;
  v_wcr_status milestone_status;
  v_wcr_on date;
  v_insp_status milestone_status;
  v_on date;
  v_stage project_stage;
begin
  if v_uid is not null
     and not (public.is_admin()
              or (public.current_user_role() = 'coordinator'
                  and p_project in (select my_project_ids()))) then
    raise exception 'Only the office or a coordinator of this sale can update the meter installation'
      using errcode = '42501';
  end if;

  select w.plan_type, p.is_completed, p.cancellation
    into v_plan, v_completed, v_cancellation
  from projects p
  join work_orders w on w.id = p.work_order_id
  where p.id = p_project
  for update of p;
  if not found then
    raise exception 'Project not found' using errcode = '22023';
  end if;
  if v_plan <> 'solar' then
    raise exception 'A custom plan has no meter installation step' using errcode = '23514';
  end if;
  if v_cancellation is not null then
    raise exception 'This project is % — its steps are locked', v_cancellation
      using errcode = '23514';
  end if;
  if v_completed then
    raise exception 'The plant is already commissioned' using errcode = '23514';
  end if;

  select * into v_ms
  from project_milestones m
  where m.project_id = p_project and m.stage = 'meter_installation'
  for update;
  if not found then
    raise exception 'This project has no meter installation step' using errcode = '23514';
  end if;
  select m.status, m.completed_on into v_wcr_status, v_wcr_on
  from project_milestones m where m.project_id = p_project and m.stage = 'wcr_submitted';
  select m.status into v_insp_status
  from project_milestones m where m.project_id = p_project and m.stage = 'kseb_inspection_meter';

  if p_status = 'completed' then
    if v_wcr_status is distinct from 'completed' then
      raise exception 'WCR has to be submitted before the meter is installed'
        using errcode = '23514';
    end if;
    v_on := coalesce(p_completed_on, ist_today());
    if v_on > ist_today() then
      raise exception 'The meter installation day cannot be in the future'
        using errcode = '23514';
    end if;
    if v_wcr_on is not null and v_on < v_wcr_on then
      raise exception 'The meter cannot be installed before WCR was submitted (%)',
        to_char(v_wcr_on, 'DD Mon YYYY')
        using errcode = '23514';
    end if;
  else
    v_on := null;
    if v_insp_status = 'completed' then
      raise exception 'KSEB inspection is already done — the meter step cannot be reopened'
        using errcode = '23514';
    end if;
  end if;

  update project_milestones m
     set status = p_status,
         completed_at = case when p_status = 'completed' then coalesce(m.completed_at, now()) end,
         completed_on = v_on
   where m.id = v_ms.id;

  select m.stage into v_stage
  from project_milestones m
  where m.project_id = p_project and m.status <> 'completed'
  order by m.sort_order
  limit 1;
  if v_stage is not null then
    update projects p set current_stage = v_stage
     where p.id = p_project and p.current_stage is distinct from v_stage;
  end if;

  return query select v_ms.id, v_ms.status, p_status, v_on;
end;
$$;
revoke execute on function public.set_meter_installation(uuid, milestone_status, date)
  from public, anon;
grant execute on function public.set_meter_installation(uuid, milestone_status, date)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. The importer
-- ---------------------------------------------------------------------------
create or replace function public.import_projects(
  p_rows jsonb,
  p_default_coordinator uuid,
  p_skip_existing boolean default true
)
returns table (row_no integer, status text, message text, work_order_id uuid)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  r jsonb;
  pay jsonb;
  inc jsonb;
  ins jsonb;
  v_row integer;
  v_email text;
  v_ids uuid[];
  v_problem text;
  v_consumer text;
  v_existing text;
  v_wo uuid;
  v_project uuid;
  v_plan plan_type;
  v_stage project_stage;
  v_target integer;
  v_completed boolean;
  v_completed_at timestamptz;
  v_order_date date;
  v_feasibility date;
  v_survey date;
  v_cancellation project_cancellation;
  v_cancelled_on date;
  v_remarks text;
  v_incentive_for uuid;
  v_incentive_seen uuid[];
  v_incentive_amount numeric;
  v_purpose payment_purpose;
  v_notes text;
begin
  if not is_admin() then
    raise exception 'Only office staff can import projects' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array' using errcode = '22023';
  end if;
  -- The people a batch names are locked FOR SHARE as they are checked (see
  -- set_work_order_coordinators()): an office edit taking their role away
  -- waits for the import, or the import waits for it and reads the roles left.
  perform 1 from profiles
   where id = p_default_coordinator
     and roles && '{coordinator,admin,superadmin}'::user_role[]
     for share;
  if not found then
    raise exception 'The default coordinator must be a coordinator or office account'
      using errcode = '22023';
  end if;

  -- One import at a time (a double submit, a second tab): a concurrent batch
  -- waits here until this one commits, so its skip-existing check below sees
  -- every consumer number this batch imported.
  perform pg_advisory_xact_lock(hashtext('import_projects'));

  for r in select value from jsonb_array_elements(p_rows) loop
    v_row := (r->>'row_no')::integer;

    begin
      -- 1. Who shares the sale. This build sends resolved, ordered ids; the
      --    build before it sends coordinator_email (blank = the default).
      v_ids := null;
      if jsonb_typeof(r->'coordinator_ids') = 'array'
         and jsonb_array_length(r->'coordinator_ids') > 0 then
        select array_agg(t.x::uuid order by t.ord) into v_ids
        from jsonb_array_elements_text(r->'coordinator_ids') with ordinality t(x, ord);
        if cardinality(v_ids) > max_sale_coordinators() then
          raise exception 'A sale can have at most % coordinators', max_sale_coordinators();
        end if;
        if cardinality(v_ids) <> (select count(distinct u.x) from unnest(v_ids) as u(x)) then
          raise exception 'A coordinator is listed twice';
        end if;
        perform 1 from profiles p where p.id = any (v_ids) order by p.id for share;
        select string_agg(coalesce(p.full_name, u.x::text), ', ' order by u.ord) into v_problem
        from unnest(v_ids) with ordinality u(x, ord)
        left join profiles p on p.id = u.x
        where p.id is null or not (p.roles && '{coordinator,admin,superadmin}'::user_role[]);
        if v_problem is not null then
          raise exception 'Not a coordinator or office account: %', v_problem;
        end if;
      else
        v_email := nullif(lower(btrim(r->>'coordinator_email')), '');
        if v_email is null then
          v_ids := array[p_default_coordinator];
        else
          select array[p.id] into v_ids
          from auth.users u
          join profiles p on p.id = u.id
          where lower(u.email) = v_email
            and p.roles && '{coordinator,admin,superadmin}'::user_role[]
          for share of p;
          if v_ids is null then
            raise exception 'coordinator_email "%" is not a coordinator or office account', v_email;
          end if;
        end if;
      end if;

      -- 2. Skip a consumer number already in the system (unchanged).
      v_consumer := nullif(btrim(r->>'consumer_number'), '');
      if p_skip_existing and v_consumer is not null then
        -- Compare ignoring whitespace: "1156 789" and "1156789" are one connection.
        select w.client_name into v_existing
        from work_orders w
        where regexp_replace(w.consumer_number, '\s', '', 'g')
            = regexp_replace(v_consumer, '\s', '', 'g')
        limit 1;
        if found then
          row_no := v_row;
          status := 'skipped';
          message := format('Consumer number %s already exists (%s)', v_consumer, v_existing);
          work_order_id := null;
          return next;
          continue;
        end if;
      end if;

      -- 3. Plan, completion, clock and cancellation, checked together.
      v_plan := coalesce(nullif(r->>'plan_type', '')::plan_type, 'solar');
      v_order_date := coalesce(nullif(r->>'order_date', '')::date, ist_today());
      v_feasibility := nullif(r->>'feasibility_date', '')::date;
      v_survey := nullif(r->>'site_survey_on', '')::date;
      v_completed := coalesce((r->>'is_completed')::boolean, false);
      v_cancellation := nullif(r->>'cancellation', '')::project_cancellation;
      v_cancelled_on := nullif(r->>'cancelled_on', '')::date;
      v_remarks := nullif(btrim(r->>'cancellation_remarks'), '');
      if v_plan = 'custom' and v_feasibility is not null then
        raise exception 'A custom plan has no KSEB feasibility date';
      end if;
      if v_plan = 'custom' and v_survey is not null then
        raise exception 'A custom plan has no site survey date';
      end if;
      if v_completed and v_feasibility is not null
         and nullif(r->>'commissioned_on', '') is null then
        raise exception 'commissioned_on is required when a commissioned project has a feasibility_date';
      end if;
      if v_cancellation is null and (v_cancelled_on is not null or v_remarks is not null) then
        raise exception 'cancelled_on and cancellation_remarks need a cancellation';
      end if;
      if v_cancellation is not null and v_feasibility is not null and v_cancelled_on is null then
        raise exception 'cancelled_on is required when a cancelled project has a feasibility_date';
      end if;

      insert into work_orders (
        coordinator_id, client_name, client_phone, address, plant_capacity, plan_type,
        advance_amount, advance_method, advance_paid_on, advance_reference,
        total_cost, order_date, status, consumer_number,
        kseb_section, financing_type, loan_bank_name, notes, site_survey_on
      ) values (
        v_ids[1],
        btrim(r->>'client_name'),
        nullif(btrim(r->>'client_phone'), ''),
        nullif(btrim(r->>'address'), ''),
        btrim(r->>'plant_capacity'),
        v_plan,
        coalesce(nullif(r->>'advance_amount', '')::numeric, 0),
        nullif(r->>'advance_method', '')::payment_method,
        nullif(r->>'advance_paid_on', '')::date,
        nullif(btrim(r->>'advance_reference'), ''),
        (r->>'total_cost')::numeric,
        v_order_date,
        'approved',
        v_consumer,
        nullif(btrim(r->>'kseb_section'), ''),
        coalesce(nullif(r->>'financing_type', '')::financing_type, 'self'),
        nullif(btrim(r->>'loan_bank_name'), ''),
        nullif(btrim(r->>'notes'), ''),
        v_survey
      )
      returning id into v_wo;

      -- The insert trigger added v_ids[1] as first member; add the partners.
      insert into work_order_coordinators (work_order_id, coordinator_id, sort_order, added_by)
      select v_wo, u.x, u.ord::smallint, auth.uid()
      from unnest(v_ids) with ordinality u(x, ord)
      where u.ord > 1;

      -- A commissioning date the sheet does not give stays unknown (never invented).
      v_completed_at := case when v_completed then
        (nullif(r->>'commissioned_on', '')::date + time '12:00') at time zone 'Asia/Kolkata'
      end;

      -- coordinator_id comes from the work order (t_proj_coordinator); the
      -- milestones from the plan (on_project_created).
      insert into projects (work_order_id, started_at, feasibility_date)
      values (v_wo, v_order_date::timestamp at time zone 'Asia/Kolkata', v_feasibility)
      returning id into v_project;

      v_stage := case
        when v_completed then 'plant_commissioning'::project_stage
        else coalesce(
          nullif(r->>'current_stage', '')::project_stage,
          (select m.stage from project_milestones m
            where m.project_id = v_project order by m.sort_order limit 1))
      end;
      -- The survey and the feasibility clearance are no longer steps (the
      -- previous build still names them): the project starts at its portal
      -- registration.
      if v_stage in ('site_feasibility_survey', 'kseb_feasibility_clearance') then
        v_stage := 'kseb_portal_registration';
      end if;
      select m.sort_order into v_target
      from project_milestones m
      where m.project_id = v_project and m.stage = v_stage;
      if v_target is null then
        raise exception 'current_stage % does not apply to a % plan', v_stage, v_plan;
      end if;

      update project_milestones
         set status = 'completed', completed_at = v_completed_at
       where project_id = v_project and (v_completed or sort_order < v_target);
      if not v_completed then
        update project_milestones
           set status = 'in_progress', completed_at = null
         where project_id = v_project and sort_order = v_target;
      end if;

      update projects
         set current_stage = v_stage,
             is_completed = v_completed,
             completed_at = v_completed_at,
             cancellation = v_cancellation,
             cancelled_on = v_cancelled_on,
             cancellation_remarks = v_remarks
       where id = v_project;

      -- 4. Incentives, one per coordinator: the agreed amount first, then each
      --    dated instalment (coordinator_incentive_payments' triggers refuse an
      --    instalment before the amount, or beyond it). The previous build's
      --    single incentive belongs to its only coordinator.
      if jsonb_typeof(r->'incentives') = 'array' then
        v_incentive_seen := '{}';
        for inc in select value from jsonb_array_elements(r->'incentives') loop
          v_incentive_for := (inc->>'coordinator_id')::uuid;
          if not (v_incentive_for = any (v_ids)) then
            raise exception 'An incentive names someone who is not a coordinator on this sale';
          end if;
          if v_incentive_for = any (v_incentive_seen) then
            raise exception 'An incentive is listed twice for one coordinator';
          end if;
          v_incentive_seen := v_incentive_seen || v_incentive_for;
          if jsonb_typeof(inc->'payments') = 'array'
             and nullif(inc->>'paid_on', '') is not null then
            raise exception 'An incentive takes payments or paid_on, not both';
          end if;

          v_incentive_amount := nullif(inc->>'amount', '')::numeric;
          update coordinator_incentives
             set amount = v_incentive_amount
           where work_order_id = v_wo and coordinator_id = v_incentive_for;

          if jsonb_typeof(inc->'payments') = 'array' then
            for ins in select value from jsonb_array_elements(inc->'payments') loop
              insert into coordinator_incentive_payments
                (work_order_id, coordinator_id, amount, paid_on, note)
              values (
                v_wo, v_incentive_for,
                (ins->>'amount')::numeric,
                (ins->>'paid_on')::date,
                nullif(btrim(ins->>'note'), '')
              );
            end loop;
          elsif nullif(inc->>'paid_on', '') is not null then
            -- The v3 shape: an amount with a paid date is paid in full that day.
            -- A zero incentive has nothing to pay; no amount cannot be paid.
            if v_incentive_amount is null then
              raise exception 'An incentive cannot be paid without an amount';
            elsif v_incentive_amount > 0 then
              insert into coordinator_incentive_payments
                (work_order_id, coordinator_id, amount, paid_on)
              values (v_wo, v_incentive_for, v_incentive_amount, (inc->>'paid_on')::date);
            end if;
          end if;
        end loop;
      elsif nullif(r->>'coordinator_incentive', '') is not null
         or nullif(r->>'incentive_paid_on', '') is not null then
        -- The previous build's single incentive belongs to its only coordinator;
        -- never guess a split. It is written where its project page still reads
        -- it, and the temporary legacy mirror carries it to that coordinator's
        -- own row (a paid date becomes the settling instalment). Dropped with
        -- the mirror in the contract release.
        if cardinality(v_ids) > 1 then
          raise exception 'A shared sale takes its incentives per coordinator (incentives), not coordinator_incentive';
        end if;
        update projects
           set coordinator_incentive = nullif(r->>'coordinator_incentive', '')::numeric,
               incentive_paid_on = nullif(r->>'incentive_paid_on', '')::date
         where id = v_project;
      end if;

      -- 5. Payments. A write-off's reason is its notes (the sheet's reference
      --    column carries it when no notes are given).
      for pay in
        select value from jsonb_array_elements(coalesce(r->'payments', '[]'::jsonb))
      loop
        v_purpose := coalesce(nullif(pay->>'purpose', '')::payment_purpose, 'contract');
        v_notes := nullif(btrim(pay->>'notes'), '');
        if v_purpose = 'write_off' then
          v_notes := coalesce(v_notes, nullif(btrim(pay->>'reference'), ''));
        end if;
        insert into payments (
          work_order_id, amount, paid_on, method, purpose, reference, notes,
          paid_by_office, recorded_by
        ) values (
          v_wo,
          (pay->>'amount')::numeric,
          (pay->>'paid_on')::date,
          coalesce(nullif(pay->>'method', '')::payment_method, 'other'),
          v_purpose,
          nullif(btrim(pay->>'reference'), ''),
          v_notes,
          coalesce((nullif(pay->>'paid_by_office', ''))::boolean, false),
          auth.uid()
        );
      end loop;

      row_no := v_row;
      status := 'imported';
      message := null;
      work_order_id := v_wo;
      return next;
    exception when others then
      -- The row's subtransaction (membership, incentives included) rolls back.
      row_no := v_row;
      status := 'failed';
      message := sqlerrm;
      work_order_id := null;
      return next;
    end;
  end loop;
end;
$$;

commit;
