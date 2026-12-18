-- ============================================================================
-- BSS Solar — Dashboard KPIs in one pass (2026-12-19)
-- ----------------------------------------------------------------------------
-- dashboard_metrics() read projects_list five times (commissioned and unpaid,
-- the balance outstanding, feasibilities expiring and expired, documents to
-- hand over), each time working out every project's ledger, team and
-- incentives again. It now reads projects_list once, work_orders once and
-- projects once, with FILTERed aggregates.
--
-- The same signature, OUT columns, order and casts, SECURITY INVOKER (each
-- caller's RLS, as before), STABLE and search_path: CREATE OR REPLACE keeps
-- the grants, and the previous build reads it unchanged. The figures are the
-- 2026-12-17 definition's (20261217120200): the money rules stay in
-- projects_list, nothing is re-derived from the base tables, and
-- tests/integration/dashboard-metrics-single-pass.test.ts keeps the old body
-- and compares the two, as every kind of user, on a varied set of sales.
--
-- Idempotent; safe to re-run.
-- ============================================================================

begin;
-- Fail fast rather than queue every request behind a long transaction.
set local lock_timeout = '10s';

create or replace function public.dashboard_metrics()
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
       where status in ('open', 'scheduled', 'in_progress'))::bigint,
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
    pl.documents::bigint
  from wo, pr, pl;
$$;

commit;
