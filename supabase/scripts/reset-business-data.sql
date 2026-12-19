-- ============================================================================
-- BSS Solar — RESET: delete ALL business data and every account NOT listed in
-- keep_emails below. Irreversible: take a backup first, and run
-- reset-business-data-preview.sql (with the same list) to see what goes.
-- Afterwards, recreate the team's accounts BEFORE the bulk upload: the
-- importer matches each row's coordinator cell (a name or an e-mail) to an
-- existing account.
-- To keep every account and only clear the business data, use
-- wipe-business-data.sql instead.
-- ============================================================================
do $reset$
declare
  -- ▶ EDIT ME: the exact login email of every account to KEEP, one per line.
  --   Every other account is deleted.
  keep_emails constant text[] := array[
    'admin@bsssolar.in',
    'gsputhran@yahoo.com'
  ]::text[];

  -- Wiped completely, children before parents so each count is exact (the
  -- foreign keys would cascade anyway). The deletion log (snapshots of business
  -- rows) goes last; the reset runs without a signed-in user, so its own
  -- deletes are not logged. The audit log is KEPT: its per-row entries are
  -- muted for this transaction and one 'data.reset' event records what went
  -- (and which accounts).
  business_tables constant text[] := array[
    'notification_dedupe', 'notifications', 'coordinator_incentive_payments',
    'coordinator_incentives', 'work_order_coordinators', 'payments', 'collection_followups',
    'service_tickets', 'service_plants', 'project_milestones', 'projects',
    'work_orders', 'deleted_records'
  ];

  wanted text[];
  missing text[];
  keep_ids uuid[];
  tbl text;
  still_has_rows boolean;
  n bigint;
  deleted jsonb := '{}';
  removed jsonb;
begin
  -- -------------------------------------------------------------------------
  -- 1. Validate. Every check runs before anything is touched, and any failure
  --    aborts the whole block — nothing is deleted.
  -- -------------------------------------------------------------------------
  select coalesce(array_agg(distinct e order by e), '{}')
    into wanted
  from (select lower(btrim(x)) as e from unnest(keep_emails) as x) s
  where e <> '';

  if cardinality(wanted) = 0 then
    raise exception 'Reset aborted: the keep-list is empty, so every account would be deleted.'
      using hint = 'List the accounts to keep in keep_emails at the top of the script.';
  end if;

  -- A typo would otherwise silently delete the very account it meant to keep.
  select coalesce(array_agg(w order by w), '{}')
    into missing
  from unnest(wanted) as w
  where not exists (select 1 from auth.users u where lower(u.email) = w);

  if cardinality(missing) > 0 then
    raise exception 'Reset aborted: no account has the email(s) %.', array_to_string(missing, ', ')
      using hint = 'Fix the keep-list (typo?) — nothing was deleted.';
  end if;

  select array_agg(u.id)
    into keep_ids
  from auth.users u
  where lower(u.email) = any (wanted);

  if not exists (
    select 1 from public.profiles p
    where p.id = any (keep_ids) and p.role::text in ('admin', 'superadmin')
  ) then
    raise exception 'Reset aborted: none of the kept accounts is an admin or the Super Admin, so nobody could run the office afterwards.'
      using hint = 'Keep at least one admin account.';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = any (keep_ids) and p.role::text = 'superadmin'
  ) then
    raise warning 'No Super Admin is kept: the Super Admin''s own powers (such as deleting an admin account or changing an admin''s role) stay unavailable until production-bootstrap.sql appoints one.';
  end if;

  -- -------------------------------------------------------------------------
  -- 2. Hold off the app's writes for the few seconds this takes (reads carry
  --    on), so nothing is created half-way through. Gives up rather than
  --    queueing behind a long transaction.
  -- -------------------------------------------------------------------------
  perform set_config('lock_timeout', '10s', true);
  lock table public.work_orders, public.work_order_coordinators,
    public.coordinator_incentives, public.coordinator_incentive_payments,
    public.projects, public.project_milestones,
    public.service_tickets, public.service_plants, public.payments, public.collection_followups,
    public.notifications,
    public.notification_dedupe, public.push_subscriptions, public.profiles,
    public.deleted_records
    in exclusive mode;

  -- -------------------------------------------------------------------------
  -- 3. Delete (the audit log's row triggers muted; see the event below).
  -- -------------------------------------------------------------------------
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', p.full_name,
                                               'role', p.role) order by p.full_name), '[]')
    into removed
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id <> all (keep_ids);
  perform set_config('bss.audit_mute', 'on', true);

  foreach tbl in array business_tables loop
    execute format('delete from public.%I', tbl);
    get diagnostics n = row_count;
    deleted := deleted || jsonb_build_object(tbl, n);
    raise notice '%: % deleted', tbl, n;
  end loop;

  -- A push subscription is a kept user's device setting, not business data:
  -- removing it would silently stop their push alerts. Only the departing
  -- accounts' devices go (their profiles would cascade them anyway).
  delete from public.push_subscriptions where user_id <> all (keep_ids);
  get diagnostics n = row_count;
  raise notice 'push_subscriptions (removed accounts): % deleted', n;

  -- Profiles, sessions, identities and MFA factors cascade from auth.users.
  delete from auth.users where id <> all (keep_ids);
  get diagnostics n = row_count;
  raise notice 'auth.users (accounts not kept): % deleted', n;

  -- The next service ticket is BSS-YYMM-0001 again.
  alter sequence public.service_ticket_no_seq restart;
  raise notice 'service_ticket_no_seq: restarted';

  -- -------------------------------------------------------------------------
  -- 4. Fail closed: a table added after this script was written must be
  --    handled here deliberately, never survive (or vanish) by accident.
  -- -------------------------------------------------------------------------
  for tbl in
    select c.relname
    from pg_class c
    where c.relnamespace = 'public'::regnamespace
      and c.relkind in ('r', 'p')
      and c.relname not in ('profiles', 'push_subscriptions', 'audit_log', 'audit_registry')
  loop
    execute format('select exists (select 1 from public.%I)', tbl) into still_has_rows;
    if still_has_rows then
      raise exception 'Reset aborted: table public.% still has rows after the reset.', tbl
        using hint = 'Add it to business_tables in this script (or exclude it on purpose). Everything was rolled back.';
    end if;
  end loop;

  -- The reset itself, in the audit log (kept).
  perform set_config('bss.audit_mute', 'off', true);
  perform public.log_audit_event(null, 'data.reset', 'system', null, null,
    jsonb_build_object('deleted', deleted, 'accounts_removed', removed,
                       'accounts_kept', cardinality(keep_ids),
                       'database_user', session_user::text), 'sql');

  raise notice 'Reset complete: % account(s) kept.', cardinality(keep_ids);
end
$reset$;

-- What remains: the kept accounts, then every table's row count (the business
-- tables should all read 0).
select 'account' as kind, u.email as name, coalesce(p.role::text, 'no profile') as detail
from auth.users u
left join public.profiles p on p.id = u.id
union all
select 'table', t.name, t.row_count::text
from (values
  ('collection_followups', (select count(*) from public.collection_followups)),
  ('coordinator_incentive_payments', (select count(*) from public.coordinator_incentive_payments)),
  ('coordinator_incentives', (select count(*) from public.coordinator_incentives)),
  ('deleted_records', (select count(*) from public.deleted_records)),
  ('notification_dedupe', (select count(*) from public.notification_dedupe)),
  ('notifications', (select count(*) from public.notifications)),
  ('payments', (select count(*) from public.payments)),
  ('profiles', (select count(*) from public.profiles)),
  ('project_milestones', (select count(*) from public.project_milestones)),
  ('projects', (select count(*) from public.projects)),
  ('push_subscriptions', (select count(*) from public.push_subscriptions)),
  ('service_plants', (select count(*) from public.service_plants)),
  ('service_tickets', (select count(*) from public.service_tickets)),
  ('work_order_coordinators', (select count(*) from public.work_order_coordinators)),
  ('work_orders', (select count(*) from public.work_orders))
) as t(name, row_count)
order by kind, name;
