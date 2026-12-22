-- ============================================================================
-- BSS Solar — Who did what: the integrity gaps of the security review (2026-12-25)
-- ----------------------------------------------------------------------------
-- 1. payments.recorded_by / created_at and service_tickets.created_by /
--    created_at come from the session for a signed-in caller and never change
--    after; projects.stage_entered_at is no longer writable by one.
-- 2. guard_profile_row(): a member who is not office changes nothing on their
--    own profile but the role they work in; only the Super Admin changes the
--    Super Admin's row (team_update_profile() refuses it too); id and
--    created_at never change. guard_profile_role() is untouched.
-- 3. The audit log's address: "seen" is cf-connecting-ip when the gateway sends
--    it (audit_caller_ip()); audit_request_address() lets the Super Admin check
--    it, read only.
-- 4. end_user_sessions(): ends an account's sessions after a password reset
--    (service role only).
--
-- Backward compatible: new functions and triggers, and CREATE OR REPLACE with
-- the same signatures. The previous build already sends the caller's own id
-- as recorded_by / created_by and never writes the other columns; nothing is
-- dropped. Idempotent: safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

-- ---- Who recorded it, and when (2026-12-25) ---------------------------------
-- A ledger entry and a ticket name the person who made them. For a signed-in
-- caller that is the session's user, now, whatever the request says, and it is
-- never re-attributed or re-dated; the foreign key's ON DELETE SET NULL (the
-- member's profile is already gone) passes. A server context (the service
-- role, the SQL editor, the seed, a restore) keeps what it gives.
create or replace function stamp_payment_recorder()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.recorded_by := auth.uid();
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;
  new.created_at := old.created_at;
  if new.recorded_by is distinct from old.recorded_by
     and (new.recorded_by is not null
          or exists (select 1 from profiles where id = old.recorded_by)) then
    new.recorded_by := old.recorded_by;
  end if;
  return new;
end;
$$;
revoke execute on function stamp_payment_recorder() from public, anon, authenticated;
create or replace trigger t_payment_stamp before insert or update on payments
  for each row execute function stamp_payment_recorder();

-- Named to run after t_ticket_guard, which refuses an engineer's change to
-- anything but the status before this could quietly undo it. A coordinator's
-- request is not stamped but refused in anyone else's name, as before
-- (ticket_coordinator_insert; its dates are guard_service_ticket's).
create or replace function stamp_ticket_creator()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if public.can_manage_tickets() then
      new.created_by := auth.uid();
      new.created_at := now();
      new.updated_at := now();
    end if;
    return new;
  end if;
  new.created_at := old.created_at;
  if new.created_by is distinct from old.created_by
     and (new.created_by is not null
          or exists (select 1 from profiles where id = old.created_by)) then
    new.created_by := old.created_by;
  end if;
  return new;
end;
$$;
revoke execute on function stamp_ticket_creator() from public, anon, authenticated;
create or replace trigger t_ticket_stamp before insert or update on service_tickets
  for each row execute function stamp_ticket_creator();

-- "Days in stage" is the database's to keep: the audit log leaves
-- stage_entered_at out as derived, so a signed-in caller may not write it.
-- Named to run before t_proj_stage_entered, which then restamps a real change
-- of stage as ever.
create or replace function guard_project_stage_clock()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.stage_entered_at := case when tg_op = 'INSERT' then now() else old.stage_entered_at end;
  end if;
  return new;
end;
$$;
revoke execute on function guard_project_stage_clock() from public, anon, authenticated;
create or replace trigger t_proj_stage_clock before insert or update of stage_entered_at on projects
  for each row execute function guard_project_stage_clock();

-- ---- The rest of a profile row (2026-12-25) ---------------------------------
-- guard_profile_role() rules on the roles; this on every other column, after
-- it (the trigger's name sorts later, so its refusals keep their wording):
--   * the id and the day a member was added never change, in any context;
--   * nobody but the Super Admin changes anything on the Super Admin's row;
--   * someone who is not office changes nothing on their own row but the role
--     they work in: names and phones are the office's (the Team page), because
--     a name is what sales, tickets and the audit log show.
create or replace function guard_profile_row()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.id is distinct from old.id or new.created_at is distinct from old.created_at then
    raise exception 'A member''s id and the day they were added never change'
      using errcode = '42501';
  end if;
  if auth.uid() is null then
    return new;
  end if;
  if 'superadmin' = any (old.roles) and old.id is distinct from auth.uid() then
    raise exception 'Only the Super Admin can change the Super Admin''s account'
      using errcode = '42501';
  end if;
  if not public.is_admin()
     and (to_jsonb(new) - 'role') is distinct from (to_jsonb(old) - 'role') then
    raise exception 'Only the office can change a member''s details'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function guard_profile_row() from public, anon, authenticated;
create or replace trigger t_profiles_guard_row before update on profiles
  for each row execute function guard_profile_row();

-- ---- The audit log's address -------------------------------------------------
-- The address an entry records. The API gateway sees only the app's server, so
-- the app forwards the person's own (x-bss-client-ip): that is what the caller
-- SAYS. When it differs from the address SEEN, both are kept ('<said> via
-- <seen>'), so a value typed into a direct API call shows up for what it is.
-- Seen is cf-connecting-ip, which Cloudflare (in front of the hosted API)
-- overwrites with the connecting address; x-forwarded-for's first entry, which
-- the caller can choose, is only the fallback where there is no such header.
create or replace function audit_caller_ip(p_headers jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare
  v_seen text := coalesce(
    nullif(btrim(p_headers ->> 'cf-connecting-ip'), ''),
    nullif(btrim(split_part(coalesce(p_headers ->> 'x-forwarded-for', ''), ',', 1)), ''));
  v_said text := nullif(btrim(p_headers ->> 'x-bss-client-ip'), '');
begin
  if v_said is not null and v_said is distinct from v_seen then
    return left(v_said || coalesce(' via ' || v_seen, ''), 128);
  end if;
  return left(v_seen, 128);
end;
$$;
revoke execute on function audit_caller_ip(jsonb) from public, anon, authenticated, service_role;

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

  -- The caller's address (audit_caller_ip) and browser. The browser is what
  -- the caller says; the account (actor) cannot be forged.
  if v_headers is json object then
    v_h := v_headers::jsonb;
    v_ip := audit_caller_ip(v_h);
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

-- What the log would record as this very request's address, and the headers it
-- came from: the read-only way to check the hosted gateway (docs/AUDIT.md).
-- Super Admin only.
create or replace function audit_request_address()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_h jsonb := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
begin
  if not public.is_superadmin() then
    raise exception 'Only the Super Admin can read the audit log' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'recorded', audit_caller_ip(v_h),
    'cf_connecting_ip', v_h ->> 'cf-connecting-ip',
    'x_forwarded_for', v_h ->> 'x-forwarded-for',
    'x_bss_client_ip', v_h ->> 'x-bss-client-ip');
end;
$$;
revoke execute on function audit_request_address() from public, anon, service_role;
grant execute on function audit_request_address() to authenticated;

-- ---- Team accounts -----------------------------------------------------------
create or replace function team_update_profile(p_actor uuid, p_id uuid, p_patch jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from profiles where id = p_actor and role::text in ('admin', 'superadmin')
  ) then
    raise exception 'Only office staff can change a team member'
      using errcode = '42501';
  end if;
  if p_actor is distinct from p_id
     and exists (select 1 from profiles where id = p_id and 'superadmin' = any (roles)) then
    raise exception 'Only the Super Admin can change the Super Admin''s account'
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

-- Ends every session of one account (after the office resets its password):
-- the refresh tokens go with the sessions (on delete cascade), so no device can
-- renew, and the app's proxy refuses the old session on its next request.
-- Resolves to how many it ended: 0 when Auth had already done it. The server's
-- service role only.
create or replace function end_user_sessions(p_user uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_ended integer;
begin
  delete from auth.sessions where user_id = p_user;
  get diagnostics v_ended = row_count;
  return v_ended;
end;
$$;
revoke execute on function end_user_sessions(uuid) from public, anon, authenticated;
grant execute on function end_user_sessions(uuid) to service_role;

commit;
