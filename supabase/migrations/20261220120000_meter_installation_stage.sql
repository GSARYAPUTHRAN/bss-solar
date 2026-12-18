-- ============================================================================
-- BSS Solar — The meter installation stage (2026-12-20), step 1 of 2
-- ----------------------------------------------------------------------------
-- "KSEB Inspection & Bi-directional Meter" is split in two: Meter Installation
-- (a coordinator of the sale may update it) and KSEB Inspection (the office).
-- The new value goes in its own migration: a value added to an enum cannot be
-- used until the transaction that added it has committed, and the next
-- migration (20261220120100) uses it.
--
-- Nothing is renamed or dropped: the previous build keeps reading
-- 'kseb_inspection_meter' (now the KSEB Inspection step) and the two removed
-- steps' values stay in the type, unused. The new value sorts just before
-- 'kseb_inspection_meter'.
--
-- Idempotent; safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

alter type public.project_stage
  add value if not exists 'meter_installation' before 'kseb_inspection_meter';

commit;
