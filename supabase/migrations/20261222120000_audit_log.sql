-- ============================================================================
-- AUDIT LOG (2026-12-22): who changed what, to which value, and when.
--
-- Additive only: new tables and functions, nothing that exists changes. The
-- triggers that feed the log are attached by the next migration
-- (20261222120100_audit_triggers.sql), through audit_attach().
--
-- Design (docs/AUDIT.md):
--  * Captured IN THE DATABASE by one generic AFTER row trigger, so no app
--    path, RPC or later code can skip it. An UPDATE stores only the changed
--    columns as {col: {old, new}}; an INSERT or DELETE the row's non-null
--    columns. Updates that change nothing but noise columns store nothing.
--  * Append-only and Super Admin-only: nobody can UPDATE / DELETE / TRUNCATE
--    audit rows through the API (privileges revoked, plus a trigger that
--    raises), nobody INSERTs except the triggers and the definer functions
--    below, and only the Super Admin reads (RLS).
--  * Range-partitioned by month on `at`, so a month can be exported and
--    dropped whole (audit_drop_month) and queries over a window touch only
--    that window's partitions.
--  * Fail CLOSED: if a row cannot be logged the business write fails with it.
--    There is no exception handler in the trigger (a handler costs a
--    sub-transaction per row, which a 1,500-sale import would feel), and a
--    default partition guarantees an insert target always exists.
--
-- Idempotent (safe to re-run) and one transaction that waits at most 10
-- seconds for a lock.
-- ============================================================================

begin;
set local lock_timeout = '10s';

-- ============ THE LOG ============
create table if not exists audit_log (
  id bigint generated always as identity,
  -- clock_timestamp(), not now(): a long transaction (an import) keeps its
  -- rows in the order they happened.
  at timestamptz not null default clock_timestamp(),
  -- Who: auth.uid() for a signed-in person; for a server context the person
  -- the server acted for (audit_set_actor / log_audit_event). No foreign key:
  -- the log outlives the account, so the name and role are snapshotted too.
  actor_id uuid,
  actor_name text,
  actor_role text,
  -- app = a signed-in person through the API; service = the service role;
  -- cron = a scheduled job; sql = a direct database connection (the SQL editor,
  -- psql, migrations); auth = the sign-in service (the sign-up trigger).
  source text not null,
  -- The table the change is on (an EVENT may name the record it is about, or
  -- 'system').
  table_name text not null,
  -- The row's id; work_order_coordinators and coordinator_incentives (no id)
  -- as '<work_order_id>:<coordinator_id>'. NULL for a system event.
  record_id text,
  -- A human label read from the row (the client's name, a ticket number, a
  -- member's name) so the log reads without joins and survives deletions.
  record_label text,
  -- The sale (work order) the row belongs to, for the whole family: the sale,
  -- its project, steps, payments, coordinators, incentives, follow-ups and
  -- service tickets. NULL for plants, team members and system events.
  sale_id uuid,
  operation text not null,
  -- EVENT only: what happened ('export.csv', 'team.member_deleted', ...).
  action text,
  -- UPDATE: {column: {old, new}} for the changed columns only. INSERT / DELETE:
  -- the row's non-null columns (noise columns left out). EVENT: its details.
  changed jsonb,
  -- The database transaction: rows of one change (a sale and its cascade)
  -- share it, and it joins to deleted_records.tx for a delete.
  txid bigint not null default txid_current(),
  ip text,
  user_agent text,
  primary key (at, id),
  constraint audit_log_operation_valid
    check (operation in ('INSERT', 'UPDATE', 'DELETE', 'EVENT')),
  constraint audit_log_source_valid
    check (source in ('app', 'service', 'cron', 'sql', 'auth'))
) partition by range (at);

comment on table audit_log is
  'Append-only audit trail: every insert, update and delete on the business tables (audit_row_change()), plus explicit events (log_audit_event()). Super Admin read only. See docs/AUDIT.md.';

-- Three indexes, all partition-local: a record's history, a person's actions,
-- and a sale's whole family. The primary key (at, id) is the keyset order of
-- the newest-first listing.
create index if not exists idx_audit_log_record on audit_log (table_name, record_id, at desc);
create index if not exists idx_audit_log_actor on audit_log (actor_id, at desc) where actor_id is not null;
create index if not exists idx_audit_log_sale on audit_log (sale_id, at desc) where sale_id is not null;

-- The partitions live in their own schema, which no API role may use: the
-- API (PostgREST) never lists them, the generated types do not change every
-- month, and they can only be reached through audit_log and its policy.
create schema if not exists audit_partitions;
revoke all on schema audit_partitions from public, anon, authenticated, service_role;
comment on schema audit_partitions is
  'Monthly partitions of public.audit_log (audit_ensure_partitions). Not exposed to the API; read through public.audit_log only.';

-- Anything outside the months that have a partition lands here, so a log
-- write never fails for want of one (the daily job creates them ahead).
create table if not exists audit_partitions.audit_log_default partition of audit_log default;

-- ============ ACCESS: Super Admin reads, nobody writes ============
alter table audit_log enable row level security;
alter table audit_partitions.audit_log_default enable row level security;

drop policy if exists audit_log_select on audit_log;
create policy audit_log_select on audit_log for select to authenticated
  using ((select is_superadmin()));

-- No access at all for anon (not even a count); authenticated may only read,
-- through the policy above; the service role reads (the server's own
-- maintenance and the tests) but can neither write, change nor delete.
revoke all on audit_log from public, anon, authenticated, service_role;
revoke all on audit_partitions.audit_log_default from public, anon, authenticated, service_role;
revoke all on sequence audit_log_id_seq from anon, authenticated, service_role;
grant select on audit_log to authenticated, service_role;

-- Append-only: the privileges above, and this for everyone who still has them
-- (a role granted them later, a definer function by mistake). The owner can
-- bypass anything by dropping the trigger — that is a schema change, visible
-- in the migrations, not something the application can do.
create or replace function audit_forbid_change()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'audit_log is append-only: % is not allowed', tg_op
    using errcode = '42501',
          hint = 'Old months are removed whole with audit_drop_month() (docs/AUDIT.md).';
end;
$$;
revoke execute on function audit_forbid_change() from public, anon, authenticated, service_role;

drop trigger if exists t_audit_log_append_only on audit_log;
create trigger t_audit_log_append_only before update or delete on audit_log
  for each row execute function audit_forbid_change();
drop trigger if exists t_audit_log_no_truncate on audit_log;
create trigger t_audit_log_no_truncate before truncate on audit_log
  for each statement execute function audit_forbid_change();
drop trigger if exists t_audit_log_default_no_truncate on audit_partitions.audit_log_default;
create trigger t_audit_log_default_no_truncate before truncate on audit_partitions.audit_log_default
  for each statement execute function audit_forbid_change();

-- ============ WHICH TABLES ARE AUDITED ============
-- One row per table in the schema: audited (with the columns left out as noise)
-- or exempt (with the reason). tests/integration/audit-coverage.test.ts fails
-- when a public table is in neither state, so a table added later cannot
-- silently escape the log. To audit a new table add one line to a migration:
--   select audit_attach('my_table', array['updated_at'], 'why');
-- or, on purpose, leave it out:
--   select audit_exempt('my_table', 'why');
create table if not exists audit_registry (
  table_name text primary key,
  audited boolean not null,
  -- Columns left out of the log (and a change to only these stores nothing).
  exclude_columns text[] not null default '{}',
  reason text not null
);
alter table audit_registry enable row level security;
revoke all on audit_registry from anon, authenticated, service_role;
grant select on audit_registry to service_role;

-- Not callable from the API: schema changes (migrations, the owner) only.
create or replace function audit_attach(
  p_table text,
  p_exclude text[] default '{}',
  p_reason text default ''
) returns void language plpgsql set search_path = public as $$
declare
  v_args text;
begin
  select coalesce(string_agg(quote_literal(c), ', '), '')
    into v_args from unnest(p_exclude) as c;
  execute format('drop trigger if exists aa_audit_row on public.%I', p_table);
  execute format(
    'create trigger aa_audit_row after insert or update or delete on public.%I
       for each row execute function public.audit_row_change(%s)',
    p_table, v_args);
  insert into audit_registry (table_name, audited, exclude_columns, reason)
  values (p_table, true, p_exclude, p_reason)
  on conflict (table_name) do update
    set audited = true, exclude_columns = excluded.exclude_columns, reason = excluded.reason;
end;
$$;
revoke execute on function audit_attach(text, text[], text) from public, anon, authenticated, service_role;

create or replace function audit_exempt(p_table text, p_reason text)
returns void language plpgsql set search_path = public as $$
begin
  execute format('drop trigger if exists aa_audit_row on public.%I', p_table);
  insert into audit_registry (table_name, audited, exclude_columns, reason)
  values (p_table, false, '{}', p_reason)
  on conflict (table_name) do update
    set audited = false, exclude_columns = '{}', reason = excluded.reason;
end;
$$;
revoke execute on function audit_exempt(text, text) from public, anon, authenticated, service_role;

-- ============ THE TRIGGER ============
-- A human label and the owning sale for a row (jsonb of the row as it was).
-- Child rows read the sale's client name with one primary-key lookup; a sale
-- that is already gone (a cascade) falls back to the label its own delete just
-- logged in the same transaction.
create or replace function audit_label(
  p_table text,
  p_row jsonb,
  out label text,
  out sale_id uuid
) language plpgsql stable set search_path = public as $$
declare
  v_project uuid;
begin
  case p_table
    when 'work_orders' then
      sale_id := (p_row ->> 'id')::uuid;
      label := p_row ->> 'client_name';
    when 'projects' then
      sale_id := (p_row ->> 'work_order_id')::uuid;
    when 'project_milestones', 'service_tickets' then
      v_project := (p_row ->> 'project_id')::uuid;
      if v_project is not null then
        select p.work_order_id into sale_id from projects p where p.id = v_project;
        -- A project already gone (its sale was deleted and the delete cascaded):
        -- its own delete was logged a moment ago in this transaction.
        if sale_id is null then
          select l.sale_id into sale_id
            from audit_log l
           where l.table_name = 'projects' and l.record_id = v_project::text
             and l.operation = 'DELETE' and l.txid = txid_current()
           order by l.at desc, l.id desc
           limit 1;
        end if;
      end if;
      if p_table = 'service_tickets' then
        label := p_row ->> 'ticket_no';
      end if;
    when 'service_plants' then
      label := p_row ->> 'client_name';
    when 'profiles' then
      label := p_row ->> 'full_name';
    when 'payments', 'collection_followups', 'work_order_coordinators',
         'coordinator_incentives', 'coordinator_incentive_payments' then
      sale_id := (p_row ->> 'work_order_id')::uuid;
    else
      null;
  end case;

  -- The sale's client name for every child table.
  if label is null and sale_id is not null then
    select w.client_name into label from work_orders w where w.id = sale_id;
    if label is null then
      select l.record_label into label
        from audit_log l
       where l.table_name = 'work_orders' and l.record_id = audit_label.sale_id::text
         and l.txid = txid_current()
       order by l.at desc, l.id desc
       limit 1;
    end if;
    if label is not null then
      if p_table = 'project_milestones' then
        label := label || ' — ' || replace(p_row ->> 'stage', '_', ' ');
      elsif p_table in ('work_order_coordinators', 'coordinator_incentives',
                        'coordinator_incentive_payments') then
        label := label || ' — ' || coalesce(
          (select f.full_name from profiles f where f.id = (p_row ->> 'coordinator_id')::uuid),
          'coordinator');
      end if;
    end if;
  end if;
end;
$$;
revoke execute on function audit_label(text, jsonb) from public, anon, authenticated, service_role;

-- The generic row trigger. Trigger arguments are the columns to leave out.
create or replace function audit_row_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_skip text[] := coalesce(tg_argv, '{}');
  v_full jsonb;
  v_changed jsonb;
  v_claims text := nullif(current_setting('request.jwt.claims', true), '');
  v_claim_role text;
  v_headers text := nullif(current_setting('request.headers', true), '');
  v_h jsonb;
  v_actor uuid := auth.uid();
  v_name text;
  v_role text;
  v_source text;
  v_setting text;
  v_label text;
  v_sale uuid;
  v_ip text;
  v_ua text;
begin
  -- The wipe and reset scripts (a direct connection by the owner) mute the
  -- per-row noise of emptying a table and log one summary event instead; a
  -- request through the API (it carries claims) can never mute.
  if v_claims is null and current_setting('bss.audit_mute', true) = 'on' then
    return null;
  end if;

  if tg_op = 'UPDATE' then
    v_full := to_jsonb(new);
    select jsonb_object_agg(n.key, jsonb_build_object('old', o.value, 'new', n.value))
      into v_changed
      from jsonb_each(v_full - v_skip) n
      join jsonb_each(to_jsonb(old) - v_skip) o using (key)
     where n.value is distinct from o.value;
    -- Nothing but noise changed: nothing to record.
    if v_changed is null then
      return null;
    end if;
  else
    v_full := case when tg_op = 'INSERT' then to_jsonb(new) else to_jsonb(old) end;
    -- The row's columns that hold a value. Only the top level: a null inside
    -- a JSON column (a reading not taken) is part of that column's value.
    select coalesce(jsonb_object_agg(c.key, c.value), '{}'::jsonb)
      into v_changed
      from jsonb_each(v_full - v_skip - 'id') c
     where jsonb_typeof(c.value) <> 'null';
  end if;

  -- The steps seeded with a project are empty placeholders: the first change
  -- to one is what is recorded, and one removed still empty (with its project)
  -- is not recorded either.
  if tg_table_name = 'project_milestones' and tg_op <> 'UPDATE'
     and v_full ->> 'status' = 'pending'
     and (tg_op = 'INSERT'
          or (v_full ->> 'notes' is null and v_full ->> 'completed_at' is null
              and v_full ->> 'completed_on' is null)) then
    return null;
  end if;

  -- An incentive row is opened empty with every membership and removed with
  -- it: only one with an amount is a decision (as in the deletion log).
  if tg_table_name = 'coordinator_incentives' and tg_op <> 'UPDATE'
     and (v_full ->> 'amount') is null then
    return null;
  end if;

  -- Who, and through what.
  if v_claims is not null then
    v_claim_role := v_claims::jsonb ->> 'role';
  end if;
  if v_actor is not null then
    v_source := 'app';
  else
    -- A definer function acting for a person in a server context
    -- (audit_set_actor) is believed only when there is no user session to
    -- contradict it: a direct connection or the service role.
    if v_claims is null or v_claim_role = 'service_role' then
      v_setting := current_setting('bss.audit_actor', true);
      if v_setting ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_actor := v_setting::uuid;
      end if;
      v_setting := current_setting('bss.audit_source', true);
      if v_setting in ('service', 'cron') then
        v_source := v_setting;
      end if;
    end if;
    if v_source is null then
      if v_claims is null then
        v_source := case when session_user = 'supabase_auth_admin' then 'auth' else 'sql' end;
      elsif v_claim_role = 'service_role' then
        v_source := 'service';
      else
        v_source := 'app';
      end if;
    end if;
  end if;

  if v_actor is not null then
    select p.full_name, p.role::text into v_name, v_role
      from profiles p where p.id = v_actor;
  end if;

  -- The caller's address and browser. The API gateway sees only the app's
  -- server, so the app forwards the person's own (x-bss-client-*). Those are
  -- what the caller SAYS: when they differ from the address the gateway saw,
  -- both are kept ('<said> via <seen>'), so a value typed into a direct API
  -- call shows up for what it is. The account (actor) cannot be forged.
  if v_headers is json object then
    v_h := v_headers::jsonb;
    v_ip := nullif(btrim(split_part(coalesce(v_h ->> 'x-forwarded-for', ''), ',', 1)), '');
    v_setting := nullif(btrim(v_h ->> 'x-bss-client-ip'), '');
    if v_setting is not null and v_setting is distinct from v_ip then
      v_ip := v_setting || coalesce(' via ' || v_ip, '');
    end if;
    v_ip := left(v_ip, 128);
    v_ua := left(coalesce(nullif(v_h ->> 'x-bss-client-ua', ''), v_h ->> 'user-agent'), 300);
  end if;

  -- A ticket whose project was deleted is updated to no project (ON DELETE
  -- SET NULL): it still belongs to the sale it was on.
  select l.label, l.sale_id into v_label, v_sale
    from audit_label(tg_table_name,
           case when tg_op = 'UPDATE' and tg_table_name = 'service_tickets'
                     and v_full ->> 'project_id' is null
                then v_full || jsonb_build_object('project_id', to_jsonb(old) -> 'project_id')
                else v_full end) l;

  insert into audit_log (
    actor_id, actor_name, actor_role, source, table_name, record_id,
    record_label, sale_id, operation, changed, ip, user_agent
  ) values (
    v_actor, v_name, v_role, v_source, tg_table_name,
    case when v_full ? 'id' then v_full ->> 'id'
         else (v_full ->> 'work_order_id') || ':' || (v_full ->> 'coordinator_id') end,
    v_label, v_sale, tg_op, v_changed, nullif(v_ip, ''), nullif(v_ua, '')
  );
  return null;
end;
$$;
revoke execute on function audit_row_change() from public, anon, authenticated, service_role;

-- ============ SERVER-SIDE ATTRIBUTION ============
-- The service role has no auth.uid(). A server action that must write on a
-- person's behalf does it inside ONE SECURITY DEFINER function that first calls
-- audit_set_actor (transaction-local), so every row it writes names them.
-- Internal: no API role can call it (a second request would not share the
-- transaction anyway).
create or replace function audit_set_actor(p_actor uuid, p_source text default 'service')
returns void language plpgsql set search_path = public as $$
begin
  perform set_config('bss.audit_actor', coalesce(p_actor::text, ''), true);
  perform set_config('bss.audit_source',
    case when p_source in ('service', 'cron') then p_source else 'service' end, true);
end;
$$;
revoke execute on function audit_set_actor(uuid, text) from public, anon, authenticated, service_role;

-- A team member's name or phone, changed by an office user through the server's
-- service role (the team page): the actor is named in the log. p_patch holds
-- only the keys to change ('full_name', 'phone'; a JSON null clears the phone).
create or replace function team_update_profile(p_actor uuid, p_id uuid, p_patch jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from profiles where id = p_actor and role::text in ('admin', 'superadmin')
  ) then
    raise exception 'Only office staff can change a team member'
      using errcode = '42501';
  end if;
  perform audit_set_actor(p_actor, 'service');
  update profiles
     set full_name = case when p_patch ? 'full_name' then p_patch ->> 'full_name' else full_name end,
         phone = case when p_patch ? 'phone' then p_patch ->> 'phone' else phone end
   where id = p_id;
end;
$$;
revoke execute on function team_update_profile(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function team_update_profile(uuid, uuid, jsonb) to service_role;

-- An event that is not a row change: an export, a sign-in, a member removed
-- through the sign-in service, an import's totals, the daily job. Written by
-- trusted server code (service role). The details are capped.
create or replace function log_audit_event(
  p_actor uuid,
  p_action text,
  p_table text default 'system',
  p_record_id text default null,
  p_label text default null,
  p_detail jsonb default null,
  p_source text default 'app',
  p_ip text default null,
  p_user_agent text default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_role text;
begin
  if p_action is null or p_action !~ '^[a-z0-9_.]{1,64}$' then
    raise exception 'audit event action must be lowercase letters, digits, dots and underscores'
      using errcode = '22023';
  end if;
  if p_source not in ('app', 'service', 'cron', 'sql', 'auth') then
    raise exception 'unknown audit source %', p_source using errcode = '22023';
  end if;
  if p_actor is not null then
    select p.full_name, p.role::text into v_name, v_role from profiles p where p.id = p_actor;
  end if;
  insert into audit_log (
    actor_id, actor_name, actor_role, source, table_name, record_id,
    record_label, operation, action, changed, ip, user_agent
  ) values (
    p_actor, v_name, v_role, p_source, coalesce(nullif(p_table, ''), 'system'),
    left(p_record_id, 200), left(p_label, 300), 'EVENT', p_action,
    case when pg_column_size(p_detail) > 16000
         then jsonb_build_object('truncated', true) else p_detail end,
    left(p_ip, 128), left(p_user_agent, 300)
  );
end;
$$;
revoke execute on function log_audit_event(uuid, text, text, text, text, jsonb, text, text, text)
  from public, anon, authenticated;
grant execute on function log_audit_event(uuid, text, text, text, text, jsonb, text, text, text)
  to service_role;

-- ============ READING: the listing, a person's summary, a row's hash ============
-- The fingerprint of a row, reproducible in SQL: the evidence report and the
-- CSV carry a SHA-256 over these, in listing order (docs/AUDIT.md). It covers
-- every field the CSV and the report print, so nothing shown is unfingerprinted.
create or replace function audit_row_hash(r audit_log)
returns text language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(concat_ws('|',
    r.id::text,
    to_char(r.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    coalesce(r.actor_id::text, ''), r.source, r.table_name,
    coalesce(r.record_id, ''), r.operation, coalesce(r.action, ''),
    coalesce(r.changed::text, ''), r.txid::text,
    coalesce(r.actor_name, ''), coalesce(r.actor_role, ''),
    coalesce(r.record_label, ''), coalesce(r.sale_id::text, ''),
    coalesce(r.ip, ''), coalesce(r.user_agent, '')
  ), 'UTF8')), 'hex');
$$;
-- audit_search runs as the caller and calls it; the caller only ever reaches
-- rows the row-level policy lets through.
revoke execute on function audit_row_hash(audit_log) from public, anon;
grant execute on function audit_row_hash(audit_log) to authenticated, service_role;

-- Newest first, keyset-paged on (at, id): ask for the page after the row you
-- last saw with p_before_at / p_before_id. SECURITY INVOKER, so the row-level
-- policy applies on top of the explicit check.
create or replace function audit_search(
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_actor uuid default null,
  p_no_actor boolean default false,
  p_tables text[] default null,
  p_operations text[] default null,
  p_q text default null,
  p_table text default null,
  p_record text default null,
  p_sale uuid default null,
  p_before_at timestamptz default null,
  p_before_id bigint default null,
  p_limit integer default 50,
  p_hash boolean default false
) returns table (
  id bigint, at timestamptz, actor_id uuid, actor_name text, actor_role text,
  source text, table_name text, record_id text, record_label text, sale_id uuid,
  operation text, action text, changed jsonb, txid bigint, ip text,
  user_agent text, row_hash text
) language plpgsql stable set search_path = public set plan_cache_mode = force_custom_plan as $$
declare
  v_like text;
begin
  if not is_superadmin() then
    raise exception 'Only the Super Admin can read the audit log'
      using errcode = '42501';
  end if;
  v_like := case
    when nullif(btrim(p_q), '') is null then null
    else '%' || replace(replace(replace(btrim(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%'
  end;
  return query
    select a.id, a.at, a.actor_id, a.actor_name, a.actor_role, a.source, a.table_name,
           a.record_id, a.record_label, a.sale_id, a.operation, a.action, a.changed,
           a.txid, a.ip, a.user_agent,
           case when p_hash then audit_row_hash(a) end
      from audit_log a
     where (p_from is null or a.at >= p_from)
       and (p_to is null or a.at < p_to)
       and (p_actor is null or a.actor_id = p_actor)
       and (not coalesce(p_no_actor, false) or a.actor_id is null)
       and (p_tables is null or a.table_name = any (p_tables))
       and (p_operations is null or a.operation = any (p_operations))
       and (p_table is null or a.table_name = p_table)
       and (p_record is null or a.record_id = p_record)
       and (p_sale is null or a.sale_id = p_sale)
       and (v_like is null
            or a.record_label ilike v_like
            or a.record_id ilike v_like
            or a.actor_name ilike v_like
            or a.changed::text ilike v_like)
       and (p_before_at is null or (a.at, a.id) < (p_before_at, p_before_id))
     order by a.at desc, a.id desc
     limit least(greatest(coalesce(p_limit, 50), 1), 1000);
end;
$$;
revoke execute on function audit_search(timestamptz, timestamptz, uuid, boolean, text[], text[],
  text, text, text, uuid, timestamptz, bigint, integer, boolean) from public, anon;
grant execute on function audit_search(timestamptz, timestamptz, uuid, boolean, text[], text[],
  text, text, text, uuid, timestamptz, bigint, integer, boolean) to authenticated, service_role;

-- What one person did in a window, by area and kind of change.
create or replace function audit_user_summary(
  p_actor uuid,
  p_from timestamptz default null,
  p_to timestamptz default null
) returns table (table_name text, operation text, n bigint)
language plpgsql stable set search_path = public as $$
begin
  if not is_superadmin() then
    raise exception 'Only the Super Admin can read the audit log'
      using errcode = '42501';
  end if;
  return query
    select a.table_name, a.operation, count(*)
      from audit_log a
     where a.actor_id = p_actor
       and (p_from is null or a.at >= p_from)
       and (p_to is null or a.at < p_to)
     group by a.table_name, a.operation
     order by 3 desc;
end;
$$;
revoke execute on function audit_user_summary(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function audit_user_summary(uuid, timestamptz, timestamptz) to authenticated, service_role;

-- Conflicts: the UPDATEs in a window that touched a field of a record which
-- more than one person (or, with no person, more than one source) changed in
-- that window — "I never changed that". Newest first, at most p_limit
-- entries; the app groups them into chains (conflictChains in
-- src/lib/domain/audit.ts). A window is required: the scan is bounded by it.
create or replace function audit_conflict_entries(
  p_from timestamptz,
  p_to timestamptz default null,
  p_tables text[] default null,
  p_limit integer default 1000
) returns table (
  id bigint, at timestamptz, actor_id uuid, actor_name text, actor_role text,
  source text, table_name text, record_id text, record_label text, sale_id uuid,
  operation text, action text, changed jsonb, txid bigint, ip text,
  user_agent text
) language plpgsql stable set search_path = public set plan_cache_mode = force_custom_plan as $$
begin
  if not is_superadmin() then
    raise exception 'Only the Super Admin can read the audit log'
      using errcode = '42501';
  end if;
  if p_from is null then
    raise exception 'A start of the window is required' using errcode = '22023';
  end if;
  return query
    with ups as (
      select a.*, k.key as col,
             coalesce(a.actor_id::text, 'src:' || a.source) as who
        from audit_log a
        cross join lateral jsonb_object_keys(a.changed) as k(key)
       where a.operation = 'UPDATE'
         and a.at >= p_from
         and (p_to is null or a.at < p_to)
         and (p_tables is null or a.table_name = any (p_tables))
         and a.record_id is not null
    ),
    contested as (
      select u.table_name, u.record_id, u.col
        from ups u
       group by 1, 2, 3
      having count(distinct u.who) > 1
    ),
    hit as (
      select distinct u.id, u.at
        from ups u
        join contested c
          on c.table_name = u.table_name and c.record_id = u.record_id and c.col = u.col
    )
    select a.id, a.at, a.actor_id, a.actor_name, a.actor_role, a.source, a.table_name,
           a.record_id, a.record_label, a.sale_id, a.operation, a.action, a.changed,
           a.txid, a.ip, a.user_agent
      from hit h
      join audit_log a on a.at = h.at and a.id = h.id
     order by a.at desc, a.id desc
     limit least(greatest(coalesce(p_limit, 1000), 1), 5000);
end;
$$;
revoke execute on function audit_conflict_entries(timestamptz, timestamptz, text[], integer) from public, anon;
grant execute on function audit_conflict_entries(timestamptz, timestamptz, text[], integer) to authenticated, service_role;

-- ============ PARTITIONS AND RETENTION ============
-- Creates the monthly partitions from last month to p_months_ahead months
-- ahead (UTC months). The daily job calls it; running it twice changes nothing.
--
-- Creating a partition locks the whole log (ACCESS EXCLUSIVE) for a moment,
-- so each month waits at most 2 seconds for it (lock_timeout, the function's
-- own setting): rather than make every audited write queue behind it during a
-- long import, a busy month is skipped and tried again the next day — the
-- months are made three ahead, so there is slack.
--
-- A month whose range already holds rows in the default partition is never
-- created (the rows would violate the new partition, and the create would
-- fail): it is skipped with a warning naming the month, and stays in the
-- default partition, which is still read through audit_log like any other
-- (docs/AUDIT.md says how to move such rows by hand).
--
-- Returns {"created": n, "skipped": [{"month": "YYYY-MM", "reason": "busy" |
-- "rows_in_default"}]} for the daily job to report.
drop function if exists audit_ensure_partitions(integer);
create function audit_ensure_partitions(p_months_ahead integer default 3)
returns jsonb language plpgsql security definer set search_path = public
set lock_timeout = '2s' as $$
declare
  v_start date := (date_trunc('month', now() at time zone 'UTC') - interval '1 month')::date;
  v_month date;
  v_next date;
  v_name text;
  v_made integer := 0;
  v_skipped jsonb := '[]'::jsonb;
begin
  for i in 0 .. greatest(p_months_ahead, 0) + 1 loop
    v_month := (v_start + make_interval(months => i))::date;
    v_next := (v_month + interval '1 month')::date;
    v_name := 'audit_log_y' || to_char(v_month, 'YYYY') || 'm' || to_char(v_month, 'MM');
    if to_regclass(format('audit_partitions.%I', v_name)) is not null then
      continue;
    end if;
    begin
      if exists (
        select 1 from audit_partitions.audit_log_default d
         where d.at >= (v_month::text || ' 00:00+00')::timestamptz
           and d.at < (v_next::text || ' 00:00+00')::timestamptz
      ) then
        raise check_violation;
      end if;
      execute format(
        'create table audit_partitions.%I partition of public.audit_log for values from (%L) to (%L)',
        v_name, v_month::text || ' 00:00+00', v_next::text || ' 00:00+00');
      execute format('alter table audit_partitions.%I enable row level security', v_name);
      execute format('revoke all on audit_partitions.%I from public, anon, authenticated, service_role', v_name);
      execute format(
        'create trigger t_no_truncate before truncate on audit_partitions.%I
           for each statement execute function public.audit_forbid_change()', v_name);
      v_made := v_made + 1;
    exception
      when lock_not_available then
        raise notice 'audit_log: % not created — the log was busy; tried again tomorrow', v_name;
        v_skipped := v_skipped || jsonb_build_object('month', to_char(v_month, 'YYYY-MM'), 'reason', 'busy');
      -- Rows for the month sit in the default partition (seen above, or written
      -- between that check and the create, which then refuses).
      when check_violation then
        raise warning 'audit_log: % not created — rows for that month sit in the default partition; move them first (docs/AUDIT.md)', v_name;
        v_skipped := v_skipped || jsonb_build_object('month', to_char(v_month, 'YYYY-MM'), 'reason', 'rows_in_default');
    end;
  end loop;
  return jsonb_build_object('created', v_made, 'skipped', v_skipped);
end;
$$;
revoke execute on function audit_ensure_partitions(integer) from public, anon, authenticated;
grant execute on function audit_ensure_partitions(integer) to service_role;

-- One month as rows, for saving before it is dropped (run it in the SQL editor
-- and use the result grid's "Download CSV", or \copy in psql). Owner only.
create or replace function audit_month_export(p_month date)
returns setof audit_log language sql stable set search_path = public as $$
  select * from audit_log
   where at >= (date_trunc('month', p_month)::date::text || ' 00:00+00')::timestamptz
     and at < ((date_trunc('month', p_month) + interval '1 month')::date::text || ' 00:00+00')::timestamptz
   order by at, id;
$$;
revoke execute on function audit_month_export(date) from public, anon, authenticated, service_role;

-- Removes one whole month, never by hand-deleting rows. Owner only, never run
-- by the app or a job. Refuses a month younger than p_keep_months (24 by
-- default) and anything but the typed phrase 'DROP AUDIT YYYY-MM'; records the
-- drop (and how many rows went) as an event.
create or replace function audit_drop_month(
  p_month date,
  p_confirm text,
  p_keep_months integer default 24
) returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_name text := 'audit_log_y' || to_char(date_trunc('month', p_month), 'YYYY') || 'm'
                 || to_char(date_trunc('month', p_month), 'MM');
  v_rows bigint;
begin
  if p_confirm is distinct from 'DROP AUDIT ' || to_char(v_month, 'YYYY-MM') then
    raise exception 'Not dropped: pass the phrase ''DROP AUDIT %'' as p_confirm', to_char(v_month, 'YYYY-MM');
  end if;
  if v_month > (date_trunc('month', now() at time zone 'UTC') - make_interval(months => p_keep_months))::date then
    raise exception 'Not dropped: % is newer than the % months kept', to_char(v_month, 'YYYY-MM'), p_keep_months;
  end if;
  if to_regclass(format('audit_partitions.%I', v_name)) is null then
    raise exception 'Not dropped: there is no partition %', v_name;
  end if;
  execute format('select count(*) from audit_partitions.%I', v_name) into v_rows;
  execute format('alter table public.audit_log detach partition audit_partitions.%I', v_name);
  execute format('drop table audit_partitions.%I', v_name);
  perform log_audit_event(null, 'audit.month_dropped', 'system', to_char(v_month, 'YYYY-MM'), null,
    jsonb_build_object('rows', v_rows), 'sql');
  return v_rows;
end;
$$;
revoke execute on function audit_drop_month(date, text, integer) from public, anon, authenticated, service_role;

commit;
