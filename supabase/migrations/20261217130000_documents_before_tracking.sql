-- ============================================================================
-- BSS Solar — Documents handed over before the app tracked handovers
-- (2026-12-17)
-- ----------------------------------------------------------------------------
-- The invoices and certificates handover has only been recorded since
-- 2026-12-17, so every plant commissioned and paid up before then showed as
-- "Documents to hand over". The owner's decision: take those as handed over,
-- with no day and nobody recorded, and let the office undo it on any project
-- where they were not.
--
-- 1. projects.documents_handed_over_before_tracking (not null, default false),
--    set once, when the column is added, on every project that is then
--    commissioned, live, fully paid and without a recorded handover
--    (projects_list.documents_pending, read before the view is replaced below)
--    and was commissioned before 2026-12-17 00:00 IST — or has no
--    commissioning time (imported). A plant that still owes money is left
--    alone: its documents are due once it is settled. "Fully paid" is read
--    when this runs, not at the cutoff, so a plant that may have been settled
--    since is left alone too: one the build live since 2026-12-17 has already
--    announced as "Documents ready to hand over" (its once-only notice
--    claimed), and a sale entered before the cutoff with a contract payment,
--    refund or write-off recorded, corrected or deleted since, or its work
--    order (the contract terms) edited since. Those show as "Ready to hand
--    over"; the office marks them by hand. A sale entered on or after the
--    cutoff (an import of older plants) has no earlier state to compare
--    against: its records are taken as entered. The touch trigger stays off,
--    so updated_at keeps meaning "last edited".
--
-- 2. stamp_project_documents: a recorded handover day clears the flag (a
--    project has one or the other, never both), and a server-context insert
--    that does not carry it (a restore of a snapshot from before this column)
--    comes back without it rather than failing on NOT NULL.
--
-- 3. projects_list: documents_pending leaves flagged projects out — and so does
--    dashboard_metrics().documents_pending, which counts the view — and the
--    flag is appended. Every existing column keeps its name, type and position
--    (CREATE OR REPLACE; still SECURITY INVOKER).
--
-- Idempotent; safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The flag, and the one-time backfill
-- ---------------------------------------------------------------------------
do $$
declare
  -- When the app began recording handovers.
  v_cutoff constant timestamptz := timestamptz '2026-12-17 00:00:00+05:30';
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects'
      and column_name = 'documents_handed_over_before_tracking'
  ) then
    alter table public.projects
      add column documents_handed_over_before_tracking boolean not null default false;
    alter table public.projects disable trigger t_proj_updated;
    update public.projects p
       set documents_handed_over_before_tracking = true
     where p.id in (select l.id from public.projects_list l where l.documents_pending)
       and (p.completed_at is null or p.completed_at < v_cutoff)
       -- Not already announced as ready to hand over (notifications.ts:
       -- 'project.documents_ready:<project id>', claimed once per recipient).
       and not exists (
         select 1 from public.notification_dedupe d
          where d.dedupe_key = 'project.documents_ready:' || p.id::text)
       -- Not a sale entered before the cutoff whose balance may have changed
       -- since: its ledger (contract payments, refunds, write-offs) recorded,
       -- corrected or deleted, or its work order (the contract terms) edited.
       and not exists (
         select 1 from public.work_orders w
          where w.id = p.work_order_id
            and w.created_at < v_cutoff
            and (w.updated_at >= v_cutoff
                 or exists (
                   select 1 from public.payments x
                    where x.work_order_id = w.id
                      and x.purpose in ('contract', 'refund', 'write_off')
                      and (x.created_at >= v_cutoff or x.updated_at >= v_cutoff))
                 or exists (
                   select 1 from public.deleted_records r
                    where r.table_name = 'payments'
                      and r.snapshot ->> 'work_order_id' = w.id::text
                      and r.snapshot ->> 'purpose' in ('contract', 'refund', 'write_off')
                      and r.deleted_at >= v_cutoff)));
    alter table public.projects enable trigger t_proj_updated;
  end if;
end $$;

comment on column public.projects.documents_handed_over_before_tracking is
  'Handed over before the app tracked handovers: set once (2026-12-17) on every plant commissioned and fully paid before then (and not settled since), with no day and nobody recorded. A recorded day clears it (stamp_project_documents); the office undoes it where the documents were not handed over.';

-- ---------------------------------------------------------------------------
-- 2. Who marked it (20261217120100), and the flag gives way to a recorded day
-- ---------------------------------------------------------------------------
-- Who marked the documents handed over comes from the session, never from the
-- request: stamped when the date changes (cleared with it); otherwise a forged
-- value is put back, while the FK's ON DELETE SET NULL (a profile deleted)
-- passes untouched. A server context inserting a project (a restore from the
-- deletion log) keeps the name it brings while that member still exists.
-- "Handed over before the app tracked handovers" is cleared by a recorded day,
-- and a restored snapshot from before the flag existed comes back without it.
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
  new.documents_handed_over_before_tracking :=
    coalesce(new.documents_handed_over_before_tracking, false)
    and new.documents_handed_over_on is null;
  return new;
end;
$$;
drop trigger if exists t_proj_stamp_documents on public.projects;
create trigger t_proj_stamp_documents
  before insert or update of documents_handed_over_on, documents_handed_over_by,
    documents_handed_over_before_tracking on public.projects
  for each row execute function public.stamp_project_documents();

-- ---------------------------------------------------------------------------
-- 3. projects_list (20261217120200): documents_pending leaves flagged projects
--    out; the flag is appended.
-- ---------------------------------------------------------------------------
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
  pr.documents_handed_over_before_tracking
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

grant select on public.projects_list to anon, authenticated, service_role;

commit;
