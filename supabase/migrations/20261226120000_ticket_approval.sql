-- ============================================================================
-- BSS Solar — A coordinator's ticket needs approval (2026-12-26)
-- ----------------------------------------------------------------------------
-- A coordinator only asks for a service visit (the project, the type and the
-- complaint); a supervisor or the office approves or rejects the request.
--
-- 1. service_tickets.approval (pending / approved / rejected, default
--    approved), approval_by, approval_at, rejection_reason, and request_id (one
--    ticket per submitted form). Every existing ticket is approved. The
--    ticket_status enum is untouched: a request waits as 'open' and a rejected
--    one is 'cancelled'. A CHECK keeps a waiting or rejected request without an
--    engineer, a date or progress, whoever writes it.
-- 2. guard_ticket_approval(): a coordinator's insert is always 'pending'; a
--    signed-in caller never writes the decision, nor anything on a request that
--    is not approved, except through
-- 3. approve_ticket_request() / reject_ticket_request() (role checked, row
--    locked, who and when from the session) and ticket_requests_waiting().
-- 4. service_tickets_list and ticket_site_options append columns;
--    ticket_site_history(), ticket_site_tickets() and dashboard_metrics()
--    append one (DROP + CREATE: a result type cannot be replaced). Open-ticket
--    counts leave requests out; an engineer's site history does too.
--
-- Backward compatible: the previous build inserts a coordinator's ticket as
-- 'open' without the new columns, and it becomes a request; it shows a waiting
-- request as an unassigned open ticket (assigning it is refused, in words) and
-- a rejected one as cancelled. Nothing it reads is renamed or removed.
-- Idempotent: safe to re-run.
-- ============================================================================

begin;
-- Fail fast rather than queue every request behind a long transaction.
set local lock_timeout = '10s';

do $$ begin
  create type ticket_approval as enum ('pending', 'approved', 'rejected');
exception when duplicate_object then null;
end $$;

-- A constant default: the table is not rewritten.
alter table service_tickets
  add column if not exists approval ticket_approval not null default 'approved',
  add column if not exists approval_by uuid references profiles(id) on delete set null,
  add column if not exists approval_at timestamptz,
  add column if not exists rejection_reason text,
  add column if not exists request_id uuid;
alter table service_tickets drop constraint if exists service_tickets_approval_state;
alter table service_tickets add constraint service_tickets_approval_state check (
    case approval
      when 'approved' then rejection_reason is null
      when 'pending' then status = 'open' and assigned_to is null
        and scheduled_date is null and service_plant_id is null
        and approval_at is null and rejection_reason is null
      when 'rejected' then status = 'cancelled' and assigned_to is null
        and scheduled_date is null and service_plant_id is null
        and rejection_reason is not null
        and char_length(btrim(rejection_reason)) between 1 and 500
    end
  );
comment on column service_tickets.approval is
  'pending: a coordinator''s request waiting for a supervisor or the office; approved: a service job (every ticket raised by the desk, and every ticket from before 2026-12-26); rejected: a request turned down, kept with its reason (status cancelled). Changed only by approve_ticket_request() and reject_ticket_request().';
comment on column service_tickets.approval_by is
  'Who approved or rejected the request; NULL while it waits, and for a ticket that never needed approval.';
comment on column service_tickets.approval_at is
  'When the request was approved or rejected; NULL while it waits, and for a ticket that never needed approval.';
comment on column service_tickets.rejection_reason is
  'Why the request was rejected (1 to 500 characters), as the coordinator reads it; NULL otherwise.';
comment on column service_tickets.request_id is
  'The submission that raised the request (made by the browser when the form opens): one ticket per submission. NULL for tickets raised without one.';
create index if not exists idx_tickets_waiting on service_tickets (created_at)
  where approval = 'pending';
create index if not exists idx_tickets_rejected_by_raiser on service_tickets (created_by)
  where approval = 'rejected';
create unique index if not exists uniq_tickets_request_id on service_tickets (request_id)
  where request_id is not null;

-- A coordinator's ticket is a request (2026-12-26): it waits for a supervisor
-- or the office. Raised by someone who does not manage tickets it is 'pending',
-- whatever the caller says; raised by the desk it is 'approved' with no
-- decision on it; a server context (the seed, a restore from the deletion log,
-- whose snapshot may be from before approvals) keeps what it brings, else
-- 'approved'. After that a signed-in caller never writes the decision, nor
-- anything else on a request that is waiting or was rejected: only
-- approve_ticket_request() and reject_ticket_request() do.
-- SECURITY INVOKER on purpose: a direct write runs as the caller's database
-- role, those two functions (and a foreign key's SET NULL) as the tables'
-- owner, and a caller cannot pass one for the other. Named to run before the
-- other ticket triggers.
create or replace function guard_ticket_approval()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is null then
      new.approval := coalesce(new.approval, 'approved');
    else
      new.approval := case when can_manage_tickets() then 'approved' else 'pending' end;
      new.approval_by := null;
      new.approval_at := null;
      new.rejection_reason := null;
    end if;
    return new;
  end if;

  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if (new.approval, new.approval_by, new.approval_at, new.rejection_reason)
     is distinct from (old.approval, old.approval_by, old.approval_at, old.rejection_reason) then
    raise exception 'A request is approved or rejected with Approve and Reject, not by editing the ticket'
      using errcode = '42501';
  end if;
  if old.approval = 'pending' then
    raise exception 'This request is waiting for approval. Approve or reject it first.'
      using errcode = '42501';
  elsif old.approval = 'rejected' then
    raise exception 'This request was rejected. Approve it first to work on it.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function guard_ticket_approval() from public, anon, authenticated;
create or replace trigger t_ticket_approval before insert or update on service_tickets
  for each row execute function guard_ticket_approval();

-- ---- What lists and counts tickets --------------------------------------------
create or replace view service_tickets_list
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
  coalesce(pr.battery_count, sp.battery_count) as battery_count,
  -- 2026-12-26
  t.approval,
  t.approval_by,
  decider.full_name as approval_by_name,
  t.approval_at,
  t.rejection_reason
from service_tickets t
left join projects pr on pr.id = t.project_id
left join work_orders wo on wo.id = pr.work_order_id
left join service_plants sp on sp.id = t.service_plant_id
left join profiles eng on eng.id = t.assigned_to
left join profiles creator on creator.id = t.created_by
left join profiles decider on decider.id = t.approval_by
where (select is_admin())
   or (select is_supervisor())
   or (t.assigned_to = (select auth.uid()) and (select is_service_engineer()))
   or t.project_id in (select my_project_ids());

revoke all on service_tickets_list from anon, authenticated, service_role;
grant select on service_tickets_list to authenticated;

create or replace view ticket_site_options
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
  digits_only(wo.consumer_number) as consumer_digits,
  -- 2026-12-26
  w.pending_ticket_id,
  w.pending_ticket_no
from projects pr
join work_orders wo on wo.id = pr.work_order_id
left join lateral (
  select
    count(*) as open_tickets,
    (array_agg(t.ticket_no order by t.created_at desc, t.id desc))[1] as open_ticket_no
  from service_tickets t
  where t.project_id = pr.id
    and t.approval = 'approved'
    and t.status in ('open', 'scheduled', 'in_progress')
) o on true
left join lateral (
  select t.id as pending_ticket_id, t.ticket_no as pending_ticket_no
  from service_tickets t
  where t.project_id = pr.id and t.approval = 'pending'
  order by t.created_at desc, t.id desc
  limit 1
) w on true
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
  digits_only(sp.consumer_number),
  null::uuid,
  null::text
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

revoke all on ticket_site_options from anon, authenticated, service_role;
grant select on ticket_site_options to authenticated;

drop function if exists dashboard_metrics();
create function dashboard_metrics()
returns table (
  total_work_orders bigint,
  pending_approvals bigint,
  active_projects bigint,
  commissioned bigint,
  open_tickets bigint,
  approved_pipeline numeric,
  commissioned_unpaid bigint,
  outstanding_amount numeric,
  feasibility_expiring bigint,
  feasibility_extension_cost numeric,
  incentive_pending numeric,
  cancelled_projects bigint,
  refunded_projects bigint,
  feasibility_expired bigint,
  documents_pending bigint,
  -- 2026-12-26: coordinators' requests waiting for approval (not open tickets).
  ticket_requests_pending bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  -- One pass over each source: projects_list (its ledger, team and incentive
  -- LATERALs) is read once, not five times. The figures are the 2026-12-17
  -- definition's (tests/integration/dashboard-metrics-single-pass.test.ts
  -- keeps that body and compares the two as every kind of user).
  with wo as (
    select
      count(*) as total,
      count(*) filter (where w.status = 'pending') as pending,
      sum(w.total_cost) filter (
        where w.status = 'approved'
          and not exists (
            select 1 from projects p
            where p.work_order_id = w.id and p.cancellation is not null)
      ) as pipeline
    from work_orders w
  ),
  pr as (
    select
      count(*) filter (where not p.is_completed and p.cancellation is null) as active,
      count(*) filter (where p.is_completed and p.cancellation is null) as commissioned,
      count(*) filter (where p.cancellation = 'cancelled') as cancelled,
      count(*) filter (where p.cancellation = 'refunded') as refunded
    from projects p
  ),
  pl as (
    select
      count(*) filter (where l.payment_pending) as unpaid,
      sum(l.balance_due) filter (where l.payment_pending) as outstanding,
      count(*) filter (
        where l.feasibility_days_left between 0 and feasibility_warning_days()
      ) as expiring,
      count(*) filter (where l.feasibility_expired) as expired,
      count(*) filter (where l.documents_pending) as documents
    from projects_list l
  )
  select
    wo.total::bigint,
    wo.pending::bigint,
    pr.active::bigint,
    pr.commissioned::bigint,
    (select count(*) from service_tickets
       where approval = 'approved'
         and status in ('open', 'scheduled', 'in_progress'))::bigint,
    coalesce(wo.pipeline, 0)::numeric,
    pl.unpaid::bigint,
    coalesce(pl.outstanding, 0)::numeric,
    pl.expiring::bigint,
    -- DEPRECATED: KSEB no longer renews a feasibility, so nothing is borne.
    0.00::numeric,
    -- Every coordinator's agreed incentive not yet paid out in instalments (a
    -- coordinator's call: their own).
    coalesce(
      (select sum(i.amount - coalesce((
                select sum(ip.amount) from coordinator_incentive_payments ip
                where ip.work_order_id = i.work_order_id
                  and ip.coordinator_id = i.coordinator_id), 0))
         from coordinator_incentives i
         join projects p on p.work_order_id = i.work_order_id
        where i.amount is not null), 0
    )::numeric,
    pr.cancelled::bigint,
    pr.refunded::bigint,
    pl.expired::bigint,
    pl.documents::bigint,
    (select count(*) from service_tickets where approval = 'pending')::bigint
  from wo, pr, pl;
$$;
grant execute on function dashboard_metrics() to anon, authenticated, service_role;

drop function if exists ticket_site_history(uuid);
create function ticket_site_history(p_ticket_id uuid)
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
  spv_make text,
  approval ticket_approval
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
    t.spv_make, t.approval
  from anchor a
  join service_tickets t
    on t.id <> a.id
   and (t.approval = 'approved' or not (select is_service_engineer()))
   and ((a.project_id is not null and t.project_id = a.project_id)
        or (a.service_plant_id is not null and t.service_plant_id = a.service_plant_id))
  left join profiles e on e.id = t.assigned_to
  order by coalesce(t.service_date, (t.created_at at time zone 'Asia/Kolkata')::date) desc,
           t.created_at desc,
           t.id
  limit 10;
$$;
revoke execute on function ticket_site_history(uuid) from public, anon;
grant execute on function ticket_site_history(uuid) to authenticated, service_role;

drop function if exists ticket_site_tickets(text, uuid);
create function ticket_site_tickets(p_kind text, p_id uuid)
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  status ticket_status,
  created_at timestamptz,
  scheduled_date date,
  service_date date,
  nature_of_complaint text,
  approval ticket_approval
)
language sql stable security definer set search_path = public as $$
  select
    t.id, t.ticket_no, t.ticket_type, t.status, t.created_at,
    t.scheduled_date, t.service_date, t.nature_of_complaint, t.approval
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
revoke execute on function ticket_site_tickets(text, uuid) from public, anon;
grant execute on function ticket_site_tickets(text, uuid) to authenticated, service_role;

-- ---- Coordinators' requests: approve, reject, the waiting list (2026-12-26) ----
-- The only way a request is decided. SECURITY DEFINER: who may is checked here
-- (the office and supervisors, in the role they are working in), the row is
-- locked so two people deciding at once cannot both succeed, and who decided
-- and when come from the session, never from the request. A supervisor who
-- raised the request while working as a coordinator does not decide it; the
-- office may.

-- Locks the request and refuses whoever may not decide it (internal).
create or replace function lock_ticket_request(p_ticket_id uuid)
returns service_tickets language plpgsql security definer set search_path = public as $$
declare
  v_ticket service_tickets;
begin
  if auth.uid() is null or not can_manage_tickets() then
    raise exception 'Only a supervisor or the office can approve or reject a request'
      using errcode = '42501';
  end if;
  select * into v_ticket from service_tickets where id = p_ticket_id for update;
  if not found then
    raise exception 'This request no longer exists.';
  end if;
  if v_ticket.created_by = auth.uid() and not is_admin() then
    raise exception 'You raised this request, so another supervisor or the office must decide it.'
      using errcode = '42501';
  end if;
  return v_ticket;
end;
$$;
revoke execute on function lock_ticket_request(uuid) from public, anon, authenticated, service_role;

-- Approve a request: it becomes a service job, with an engineer and a visit
-- date when they are given (guard_service_ticket checks who may hold it). A
-- rejected request can be approved after all — p_was_rejected says the caller
-- knows it was, so an approval never quietly undoes a rejection made a moment
-- before. The rejection stays in the audit log.
create or replace function approve_ticket_request(
  p_ticket_id uuid,
  p_assigned_to uuid default null,
  p_scheduled_date date default null,
  p_was_rejected boolean default false
)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_ticket service_tickets := lock_ticket_request(p_ticket_id);
  v_by text := coalesce((select full_name from profiles where id = v_ticket.approval_by), 'someone else');
begin
  if v_ticket.approval = 'approved' then
    if v_ticket.approval_at is null then
      raise exception 'This ticket does not need approval.';
    end if;
    raise exception 'This request was already approved by %.', v_by;
  end if;
  if v_ticket.approval = 'rejected' and not coalesce(p_was_rejected, false) then
    raise exception 'This request was already rejected by %.', v_by;
  end if;
  if v_ticket.project_id is null then
    raise exception 'The project of this request was deleted, so it cannot be approved.';
  end if;

  update service_tickets
     set approval = 'approved',
         approval_by = auth.uid(),
         approval_at = now(),
         rejection_reason = null,
         status = case when p_scheduled_date is null then 'open' else 'scheduled' end::ticket_status,
         assigned_to = p_assigned_to,
         scheduled_date = p_scheduled_date
   where id = p_ticket_id;
end;
$$;
revoke execute on function approve_ticket_request(uuid, uuid, date, boolean) from public, anon, service_role;
grant execute on function approve_ticket_request(uuid, uuid, date, boolean) to authenticated;

-- Reject a request that is waiting, with the reason the coordinator reads. It
-- is kept, cancelled; nothing deletes it.
create or replace function reject_ticket_request(p_ticket_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_ticket service_tickets := lock_ticket_request(p_ticket_id);
  v_by text := coalesce((select full_name from profiles where id = v_ticket.approval_by), 'someone else');
  v_reason text := btrim(coalesce(p_reason, ''), E' \t\r\n');
begin
  if v_ticket.approval = 'approved' then
    if v_ticket.approval_at is null then
      raise exception 'This ticket does not need approval.';
    end if;
    raise exception 'This request was already approved by %.', v_by;
  end if;
  if v_ticket.approval = 'rejected' then
    raise exception 'This request was already rejected by %.', v_by;
  end if;
  if char_length(v_reason) not between 1 and 500 then
    raise exception 'Give the reason for rejecting, in 500 characters or fewer.'
      using errcode = '22023';
  end if;

  update service_tickets
     set approval = 'rejected',
         approval_by = auth.uid(),
         approval_at = now(),
         rejection_reason = v_reason,
         status = 'cancelled'
   where id = p_ticket_id;
end;
$$;
revoke execute on function reject_ticket_request(uuid, text) from public, anon, service_role;
grant execute on function reject_ticket_request(uuid, text) to authenticated;

-- The requests waiting for a decision, the longest wait first: who raised it
-- and when, the client and how to call them, the complaint, how many of that
-- person's requests were rejected before, and the plant's other latest tickets
-- and requests (site_tickets, the last 3 of site_ticket_count) — a repeat shows.
-- The office and supervisors only; no charges.
create or replace function ticket_requests_waiting()
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  created_at timestamptz,
  nature_of_complaint text,
  project_id uuid,
  client_name text,
  client_phone text,
  address text,
  plant_capacity text,
  created_by uuid,
  created_by_name text,
  rejected_before integer,
  site_ticket_count integer,
  site_tickets jsonb
)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not can_manage_tickets() then
    raise exception 'Only a supervisor or the office can see the requests waiting for approval'
      using errcode = '42501';
  end if;
  return query
    select
      t.id, t.ticket_no, t.ticket_type, t.created_at, t.nature_of_complaint,
      t.project_id, wo.client_name, wo.client_phone, wo.address, wo.plant_capacity,
      t.created_by, creator.full_name,
      (select count(*) from service_tickets r
        where r.created_by = t.created_by and r.approval = 'rejected')::integer,
      (select count(*) from service_tickets o
        where o.project_id = t.project_id and o.id <> t.id)::integer,
      coalesce((
        select jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id)
        from (
          select o.id, o.ticket_no, o.ticket_type, o.status, o.approval, o.created_at,
                 o.service_date, o.nature_of_complaint
          from service_tickets o
          where o.project_id = t.project_id and o.id <> t.id
          order by o.created_at desc, o.id
          limit 3
        ) x), '[]'::jsonb)
    from service_tickets t
    left join projects pr on pr.id = t.project_id
    left join work_orders wo on wo.id = pr.work_order_id
    left join profiles creator on creator.id = t.created_by
    where t.approval = 'pending'
    order by t.created_at, t.id;
end;
$$;
revoke execute on function ticket_requests_waiting() from public, anon, service_role;
grant execute on function ticket_requests_waiting() to authenticated;

commit;
