-- ============================================================================
-- BSS Solar — One follow-up per submitted form (2026-12-21)
-- ----------------------------------------------------------------------------
-- The collection desk's follow-up form carries a request id the browser makes
-- when the dialog opens, as the money forms do (20261219120000). A double tap,
-- or a retry after a lost response on a weak mobile signal, sends the same id
-- again; the app then answers with the follow-up already logged instead of
-- writing a second one.
--
-- collection_followups.request_id: nullable, unique when set (partial unique
-- index), so the database itself refuses a second row for one submission even
-- when the two arrive together. NULL for every row logged before this and by
-- the previous build, which sends none and keeps working unchanged.
--
-- Grants: collection_followups grants INSERT at table level, so request_id
-- needs none; the table has no update grant, so a logged id is never rewritten.
--
-- Expand-only and idempotent; safe to re-run.
-- ============================================================================

begin;
-- Fail fast rather than queue every request behind a long transaction.
set local lock_timeout = '10s';

alter table public.collection_followups add column if not exists request_id uuid;
create unique index if not exists uniq_collection_followups_request_id
  on public.collection_followups (request_id)
  where request_id is not null;
comment on column public.collection_followups.request_id is
  'The submission that logged the follow-up (made by the browser when the form opens): one row per submission. NULL for follow-ups logged without one (the build before 2026-12-21).';

commit;
