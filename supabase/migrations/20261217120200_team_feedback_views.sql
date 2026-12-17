-- ============================================================================
-- BSS Solar — List views and KPIs for the team-feedback release (2026-12-17)
-- ----------------------------------------------------------------------------
-- projects_list: KSEB no longer renews a feasibility (valid 30 days, never
-- renewed). The previous build's feasibility columns keep their names, types
-- and positions with the new meaning — one period while a date is set, no
-- renewals, the deadline (date + 30), the days left to it for a live project
-- (negative once it has passed), no extension cost. Appended: the stage clock
-- (stage_entered_at, days_in_stage — NULL once commissioned or cancelled), the
-- plant brands, the documents handover and two flags (documents_pending:
-- commissioned, live, fully paid and not handed over yet; feasibility_expired:
-- a live project past its deadline).
--
-- work_orders_list: appends the work order's feasibility date and its days
-- left, for live sales only (pending, or approved with a live project).
--
-- service_tickets_list becomes a DEFINER view with an explicit access filter —
-- the office and supervisors every ticket, an engineer theirs, a coordinator
-- the tickets on their projects — so supervisors and coordinators get the
-- client's and the engineer's names without reading the sales tables. Selected
-- by signed-in users only. Appends who raised it, when it was last changed and
-- closed, the site details and the plant brands.
--
-- dashboard_metrics: feasibility_expiring counts 0..feasibility_warning_days()
-- days left, feasibility_extension_cost is always 0 (kept for the previous
-- build); appended feasibility_expired and documents_pending.
--
-- Every existing column keeps its name, type and position; new ones are
-- appended. DROP + CREATE in one transaction (readers never see them missing).
-- Idempotent; safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

drop function if exists public.dashboard_metrics();
drop view if exists public.work_orders_list;
drop view if exists public.projects_list;
drop view if exists public.service_tickets_list;

create view public.work_orders_list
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
  end as feasibility_days_left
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

create view public.projects_list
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
  -- handed over yet.
  (pr.is_completed and pr.cancellation is null and pr.documents_handed_over_on is null
    and coalesce(wo.total_cost, 0) - coalesce(wo.advance_amount, 0)
        - coalesce(pay.contract_total, 0) + coalesce(pay.refunded_total, 0)
        - coalesce(pay.written_off_total, 0) <= 0) as documents_pending,
  -- A live project past its feasibility deadline.
  (not pr.is_completed and pr.cancellation is null and pr.feasibility_date is not null
    and pr.feasibility_date + feasibility_validity_days() < ist_today()) as feasibility_expired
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

-- A DEFINER view: it reads the base tables as its owner, so the WHERE clause
-- is the access rule (ticket_select's, plus the supervisor) — keep the two in
-- step. Signed-in users only.
create view public.service_tickets_list
with (security_invoker = false) as
select
  t.id, t.ticket_no, t.ticket_type, t.status, t.scheduled_date, t.service_date,
  t.total, t.created_at, t.project_id,
  wo.client_name,
  t.assigned_to,
  eng.full_name as assignee_name,
  -- 2026-12-17
  t.updated_at,
  t.closed_at,
  t.created_by,
  creator.full_name as created_by_name,
  wo.client_phone,
  wo.address,
  wo.plant_capacity,
  wo.consumer_number,
  wo.kseb_section,
  pr.panel_brand,
  pr.inverter_brand
from service_tickets t
left join projects pr on pr.id = t.project_id
left join work_orders wo on wo.id = pr.work_order_id
left join profiles eng on eng.id = t.assigned_to
left join profiles creator on creator.id = t.created_by
where (select is_admin())
   or (select is_supervisor())
   or t.assigned_to = (select auth.uid())
   or t.project_id in (select my_project_ids());

revoke all on public.service_tickets_list from anon, authenticated, service_role;
grant select on public.service_tickets_list to authenticated;

-- KPIs (SECURITY INVOKER). Return type grows → drop + create; callers read by name.
create function public.dashboard_metrics()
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
  documents_pending bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    (select count(*) from work_orders)::bigint,
    (select count(*) from work_orders where status = 'pending')::bigint,
    (select count(*) from projects where not is_completed and cancellation is null)::bigint,
    (select count(*) from projects where is_completed and cancellation is null)::bigint,
    (select count(*) from service_tickets
       where status in ('open', 'scheduled', 'in_progress'))::bigint,
    coalesce(
      (select sum(w.total_cost) from work_orders w
        where w.status = 'approved'
          and not exists (
            select 1 from projects p
            where p.work_order_id = w.id and p.cancellation is not null)), 0
    )::numeric,
    (select count(*) from projects_list where payment_pending)::bigint,
    coalesce(
      (select sum(balance_due) from projects_list where payment_pending), 0
    )::numeric,
    (select count(*) from projects_list
       where feasibility_days_left between 0 and feasibility_warning_days())::bigint,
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
    (select count(*) from projects where cancellation = 'cancelled')::bigint,
    (select count(*) from projects where cancellation = 'refunded')::bigint,
    (select count(*) from projects_list where feasibility_expired)::bigint,
    (select count(*) from projects_list where documents_pending)::bigint;
$$;
grant execute on function public.dashboard_metrics() to anon, authenticated, service_role;

commit;
