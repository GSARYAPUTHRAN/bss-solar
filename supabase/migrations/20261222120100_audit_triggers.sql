-- ============================================================================
-- AUDIT LOG, part 2 (2026-12-22): attach the triggers, create the partitions.
--
-- THE ONE PLACE that says which tables are audited. To audit a new table add a
-- line to a migration; to leave one out on purpose, audit_exempt() it with the
-- reason. The coverage test fails for a public table that is neither.
--
-- Backward compatible: AFTER triggers that return nothing and change no row, so
-- no existing trigger, error message, RPC signature or the deletion log is
-- affected. No history is back-filled (there is none): the log starts here.
-- Idempotent (audit_attach replaces its trigger); one transaction that waits
-- at most 10 seconds for each table's lock.
-- ============================================================================

begin;
set local lock_timeout = '10s';

select audit_ensure_partitions(3);

-- Noise left out of every table: updated_at (touched on every write). On top:
--   projects            stage_entered_at (restamped by trigger from current_stage, which IS
--                       logged), the legacy copies of the first coordinator and of their
--                       incentive (the real rows are work_order_coordinators and
--                       coordinator_incentives)
--   work_orders         plant_capacity_kw (generated from plant_capacity)
--   project_milestones  updated_by (stamped from the session: it is the actor)
--   coordinator_incentives  updated_by, likewise
select audit_attach('work_orders', array['updated_at', 'plant_capacity_kw'],
  'The sale: client, plan, money terms, status, KSEB details.');
select audit_attach('work_order_coordinators', '{}',
  'Who is on a sale and in which order.');
select audit_attach('projects',
  array['updated_at', 'stage_entered_at', 'coordinator_id', 'coordinator_incentive', 'incentive_paid_on'],
  'The project: stage, completion, cancellation, equipment, documents.');
select audit_attach('project_milestones', array['updated_at', 'updated_by'],
  'The steps of a project (the empty rows seeded with a project are not logged separately: their first change is).');
select audit_attach('payments', array['updated_at'],
  'Every ledger entry: payments, refunds, write-offs, KSEB fees.');
select audit_attach('coordinator_incentives', array['updated_at', 'updated_by'],
  'The agreed incentive per coordinator and sale (empty placeholders are not logged).');
select audit_attach('coordinator_incentive_payments', array['updated_at'],
  'Instalments paid against an incentive.');
select audit_attach('service_tickets', array['updated_at'],
  'Service tickets: assignment, status, schedule, readings, charges.');
select audit_attach('service_plants', array['updated_at'],
  'Service-only plants.');
select audit_attach('collection_followups', '{}',
  'The collection desk''s follow-ups.');
select audit_attach('profiles', '{}',
  'Team members: name, phone, roles, the role worked in. Holds no secret (sign-in details live in Auth).');

select audit_exempt('notifications',
  'Derived, high-volume inbox rows written by the server from events the log already holds; users clear them.');
select audit_exempt('notification_dedupe',
  'Bookkeeping so the daily job does not notify twice.');
select audit_exempt('push_subscriptions',
  'Device endpoints and push keys (secrets): never copied into a log.');
select audit_exempt('deleted_records',
  'The deletion log itself (full snapshots of deleted rows); every delete is also in the audit log, linked by transaction.');
select audit_exempt('audit_log', 'The audit log itself.');
select audit_exempt('audit_registry', 'This list.');

insert into audit_log (source, table_name, operation, action, changed)
select 'sql', 'system', 'EVENT', 'audit.enabled',
       jsonb_build_object('note', 'Audit logging started. Nothing before this moment is recorded.')
where not exists (select 1 from audit_log where action = 'audit.enabled');

commit;
