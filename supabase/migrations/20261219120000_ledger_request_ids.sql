-- ============================================================================
-- BSS Solar — One ledger row per submitted form (2026-12-19)
-- ----------------------------------------------------------------------------
-- A money form (record a payment, KSEB fee or refund; write a balance off;
-- pay an incentive instalment) carries a request id the browser makes when
-- the dialog opens. A double tap, or a retry after a lost response on a weak
-- mobile signal, sends the same id again; the app then answers with the entry
-- already recorded instead of writing a second one.
--
-- payments.request_id and coordinator_incentive_payments.request_id: nullable,
-- unique when set (partial unique indexes), so the database itself refuses a
-- second row for one submission even when the two arrive together. NULL for
-- every row recorded before this and by the previous build, which never sends
-- one and keeps working unchanged; imports and the backfills send none either.
--
-- Grants: payments keeps its table-level grants (RLS: the office inserts).
-- coordinator_incentive_payments grants INSERT by column, so request_id joins
-- the columns a client may set on insert — never on update: a recorded
-- instalment keeps the id it was recorded with.
--
-- Expand-only and idempotent; safe to re-run.
-- ============================================================================

begin;
-- Fail fast rather than queue every request behind a long transaction.
set local lock_timeout = '10s';

alter table public.payments add column if not exists request_id uuid;
create unique index if not exists uniq_payments_request_id
  on public.payments (request_id)
  where request_id is not null;
comment on column public.payments.request_id is
  'The submission that recorded the entry (made by the browser when the form opens): one row per submission. NULL for entries recorded without one (imports, backfills, the build before 2026-12-19).';

alter table public.coordinator_incentive_payments add column if not exists request_id uuid;
create unique index if not exists uniq_incentive_payments_request_id
  on public.coordinator_incentive_payments (request_id)
  where request_id is not null;
comment on column public.coordinator_incentive_payments.request_id is
  'The submission that recorded the instalment (made by the browser when the form opens): one row per submission. NULL for instalments recorded without one.';

grant insert (request_id) on public.coordinator_incentive_payments to authenticated;

commit;
