-- ============================================================================
-- BSS Solar — The system type on the sale, and who handles the loan (2026-12-23)
-- ----------------------------------------------------------------------------
-- 1. work_orders.system_type ('on_grid' | 'off_grid' | 'hybrid'; solar plans
--    only): chosen when the sale is logged (the app asks On-grid or Hybrid for
--    a new solar order). Nullable: older sales have none.
--    - A new project takes its work order's system type
--      (t_proj_system_type_inherit), unless it brings its own.
--    - An edit of the work order's system type moves its project's too, but
--      only where the project still had the work order's old value or none: a
--      project value the office set differently in the equipment dialog is the
--      plant as built, and is never overwritten. The project's dialog never
--      writes back to the work order (the sale records what was sold).
--    - A coordinator may set it while the order is pending, and add a missing
--      one later; once the office has reviewed the order, only the office
--      changes a recorded one (the KSEB feasibility date's rule).
--
-- 2. work_orders.loan_handled_by: the name of the person in the office who
--    looks after the loan (free text, trimmed, 1..100 characters) — until
--    staff profiles exist. Only the office (is_admin()) sets or changes it; a
--    loan sale only.
--
--    Both "only on" rules clear rather than refuse, in guard_work_order_update:
--    a sale that is not (or no longer) on a loan has no loan handler, and a
--    plan that is not solar has no system type. The previous build, which
--    names neither column, therefore still saves a switch to self-financed or
--    to a custom plan. The two CHECK constraints hold after that.
--
-- 3. work_orders_list appends system_type and loan_handled_by (SECURITY
--    INVOKER restated). loan_handler_names(): the names in use, for the
--    list's filter and the form's suggestions (INVOKER: RLS applies).
--
-- 4. import_projects (same signature) takes an optional system_type.
--
-- Expand-only: nullable columns, appended view columns, new functions and
-- triggers; the guard only adds refusals for the new column a non-office user
-- cannot send from the previous build. Idempotent; safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The columns
-- ---------------------------------------------------------------------------
alter table public.work_orders
  add column if not exists system_type text
    constraint work_orders_system_type_valid
    check (system_type is null or system_type in ('on_grid', 'off_grid', 'hybrid')),
  add column if not exists loan_handled_by text
    constraint work_orders_loan_handled_by_valid
    check (loan_handled_by is null
           or (loan_handled_by = btrim(loan_handled_by)
               and char_length(loan_handled_by) between 1 and 100));

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'work_orders_system_type_solar_only') then
    alter table public.work_orders add constraint work_orders_system_type_solar_only
      check (plan_type = 'solar' or system_type is null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'work_orders_loan_handler_loan_only') then
    alter table public.work_orders add constraint work_orders_loan_handler_loan_only
      check (financing_type = 'loan' or loan_handled_by is null);
  end if;
end $$;

comment on column public.work_orders.system_type is
  'On-grid, off-grid or hybrid (solar only), chosen with the sale. A new project takes it; an edit moves the project''s too while the project still had the old value or none.';
comment on column public.work_orders.loan_handled_by is
  'The name of the office person who looks after the loan (loan sales only). Set by the office only.';

-- ---------------------------------------------------------------------------
-- 2. The guard: the "only on" rules, and who may change the new columns
-- ---------------------------------------------------------------------------
create or replace function public.guard_work_order_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.plan_type is distinct from old.plan_type
     and exists (select 1 from projects p where p.work_order_id = new.id) then
    raise exception 'The plan is fixed once the work order has a project'
      using errcode = '23514';
  end if;

  -- In every context: a sale that is not on a loan has no loan handler, and a
  -- plan that is not solar has no system type. Cleared, not refused, so a
  -- write that does not name them (the previous build) still saves.
  if new.financing_type is distinct from 'loan' then
    new.loan_handled_by := null;
  end if;
  if new.plan_type is distinct from 'solar' then
    new.system_type := null;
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
      if new.loan_handled_by is not null then
        raise exception 'Only the office can choose who handles the loan'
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
    if old.status <> 'pending'
       and old.system_type is not null
       and new.system_type is distinct from old.system_type then
      raise exception 'Only the office can change the system type of an approved or rejected work order'
        using errcode = '42501';
    end if;
    -- Still a loan, and the name changed (a switch away from a loan clears it
    -- above, which is not the coordinator choosing a handler).
    if new.financing_type = 'loan'
       and new.loan_handled_by is distinct from old.loan_handled_by then
      raise exception 'Only the office can choose who handles the loan'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The project's system type follows the sale's
-- ---------------------------------------------------------------------------
-- (a) A new project takes its work order's system type (approval, the import)
--     unless it brings its own.
create or replace function public.inherit_work_order_system_type()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.system_type := coalesce(
    new.system_type,
    (select w.system_type from work_orders w where w.id = new.work_order_id)
  );
  return new;
end;
$$;

drop trigger if exists t_proj_system_type_inherit on public.projects;
create trigger t_proj_system_type_inherit
  before insert on public.projects
  for each row execute function public.inherit_work_order_system_type();

-- (b) An edit of the sale's system type moves the project's while the project
--     still had the old value or none — never one the office set differently
--     (the plant as built). Clearing the sale's leaves the project's alone.
create or replace function public.sync_work_order_system_type()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update projects
     set system_type = new.system_type
   where work_order_id = new.id
     and new.system_type is not null
     and (system_type is null or system_type = old.system_type);
  return null;
end;
$$;

drop trigger if exists t_wo_sync_system_type on public.work_orders;
create trigger t_wo_sync_system_type
  after update of system_type on public.work_orders
  for each row when (old.system_type is distinct from new.system_type)
  execute function public.sync_work_order_system_type();

-- ---------------------------------------------------------------------------
-- 4. The sales list, and the names in use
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
  digits_only(w.consumer_number) as consumer_digits,
  -- 2026-12-23
  w.system_type,
  w.loan_handled_by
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

-- The loan handlers' names in use, A to Z — the list's filter and the form's
-- suggestions. INVOKER: the caller's RLS on work_orders applies.
create or replace function public.loan_handler_names()
returns setof text
language sql stable security invoker set search_path = public as $$
  select distinct w.loan_handled_by
  from work_orders w
  where w.loan_handled_by is not null
  order by 1;
$$;
revoke execute on function public.loan_handler_names() from public, anon;
grant execute on function public.loan_handler_names() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. The importer: an optional system_type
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
      if v_plan = 'custom' and nullif(r->>'system_type', '') is not null then
        raise exception 'A custom plan has no system type';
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
        kseb_section, financing_type, loan_bank_name, notes, site_survey_on,
        system_type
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
        v_survey,
        nullif(r->>'system_type', '')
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
