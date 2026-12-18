-- ============================================================================
-- BSS Solar — One person, more than one role (2026-12-18)
-- ----------------------------------------------------------------------------
-- 1. profiles.roles: the roles a person HOLDS. profiles.role stays the role
--    they are working in now — every policy, guard and page keeps reading it,
--    so it is what they may do and see. Backfilled as {role}. Checks: at least
--    one role and no NULL among them; the role worked in is held; an office
--    role (admin, superadmin) is held alone — coordinator, supervisor and
--    service engineer combine; the Super Admin holds that role alone and
--    always works in it.
--    canonical_roles() / ranked_role() order a set: superadmin, admin,
--    coordinator, supervisor, service engineer.
--
-- 2. guard_profile_role() runs on INSERT too, and:
--    - tidies in every context: setting `role` alone to a role the person
--      does not hold makes them that role only (SQL, fixtures and the
--      previous build write `role` only); roles are kept once each, in rank
--      order; when the role worked in is taken away, the first role left
--      becomes it;
--    - signed in: moving between the roles you hold is yours alone
--      (switch_role()); any other change is the office's, with the same rules
--      and messages as before — only an administrator, never the SuperAdmin
--      seat, an Admin's roles only by the Super Admin, never your own;
--    - every context, on a change of the roles HELD (never on a switch):
--      nobody loses their last role that can own a sale while they own or
--      share one, and an engineer keeps the role while they hold open
--      tickets. Adding a role is fine: a coordinator with sales may also
--      become a service engineer or a supervisor.
--
-- 3. switch_role(role): the signed-in person works in another role they hold.
--
-- 4. Checks on the person a thing is about use the roles they HOLD, whatever
--    role they are working in: who may own or share a sale (the work-order
--    and team guards, set_work_order_coordinators, the importer), who may
--    hold a ticket, whose profile supervisors and coordinators read as an
--    engineer, whom an Admin may delete. The directories keep their shape and
--    return each person's highest-ranked role. The checks made as a sale or a
--    ticket is given to someone lock that person's profile row (FOR SHARE),
--    so an office edit taking the role away at the same moment either waits
--    for the assignment (and the guard then refuses the edit) or the
--    assignment waits for the edit (and is refused) — never both.
--
-- 5. Tickets follow the role worked in: the engineer's own tickets are read
--    through the assignment only while working as an engineer
--    (ticket_select, service_tickets_list), so a coordinator who is also an
--    engineer sees, as a coordinator, the tickets of their own clients only.
--
-- Expand-only: the previous build writes `role` alone (the tidy rule above)
-- and reads the directories in the same shape. Idempotent, but
-- 20261218120100 and 20261218120200 redefine guard_service_ticket() and
-- service_tickets_list after it: re-run it only followed by those two, in
-- order. Its service_tickets_list is skipped once the view has their columns
-- (a CREATE OR REPLACE VIEW with fewer columns is refused).
-- ============================================================================

begin;
-- Fail fast rather than queue every request behind a long transaction.
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The roles a person holds
-- ---------------------------------------------------------------------------
-- Backfilled once, when the column is added: everyone holds the role they
-- have now. It runs before the guard below is replaced (the guard in force
-- has nothing to check when `role` is left alone).
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'roles'
  ) then
    alter table public.profiles add column roles public.user_role[];
    update public.profiles set roles = array[role];
    alter table public.profiles alter column roles set default '{coordinator}';
    alter table public.profiles alter column roles set not null;
  end if;

  if not exists (select 1 from pg_constraint where conname = 'profiles_roles_not_empty') then
    alter table public.profiles add constraint profiles_roles_not_empty
      check (cardinality(roles) >= 1);
  end if;
  -- IS TRUE: `role = any (roles)` is NULL — which a CHECK lets through — when
  -- roles holds a NULL.
  if not exists (select 1 from pg_constraint where conname = 'profiles_role_is_held') then
    alter table public.profiles add constraint profiles_role_is_held
      check ((role = any (roles)) is true);
  end if;
  -- No NULL among the roles. The guard below drops them; this holds without it
  -- (a write with the triggers off).
  if not exists (select 1 from pg_constraint where conname = 'profiles_roles_no_nulls') then
    alter table public.profiles add constraint profiles_roles_no_nulls
      check (array_position(roles, null) is null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_office_role_alone') then
    alter table public.profiles add constraint profiles_office_role_alone
      check (not (roles && '{admin,superadmin}'::public.user_role[]) or cardinality(roles) = 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_superadmin_alone') then
    alter table public.profiles add constraint profiles_superadmin_alone
      check (('superadmin' = any (roles)) = (role = 'superadmin')
             and (role <> 'superadmin' or roles = '{superadmin}'));
  end if;
end $$;

comment on column public.profiles.role is
  'The role the person is working in now: what they may do and see. One of profiles.roles; the person switches with switch_role().';
comment on column public.profiles.roles is
  'Every role the person holds, once each in rank order (superadmin, admin, coordinator, supervisor, service_engineer). An office role is held alone. Changed by the office only (guard_profile_role()).';

-- A set of roles once each, in rank order: superadmin, admin, coordinator,
-- supervisor, service engineer (internal: triggers and RPCs).
create or replace function public.canonical_roles(p_roles public.user_role[])
returns public.user_role[] language sql stable set search_path = public as $$
  select array(
    select u.r
    from (select distinct t.r from unnest(p_roles) as t(r) where t.r is not null) u
    order by array_position(
      array['superadmin', 'admin', 'coordinator', 'supervisor', 'service_engineer']::user_role[],
      u.r)
  );
$$;
revoke execute on function public.canonical_roles(public.user_role[]) from public, anon, authenticated;
grant execute on function public.canonical_roles(public.user_role[]) to service_role;

-- The highest-ranked of a set of roles (NULL for none): what the directories
-- report for a person, and the role worked in when the one in use is taken
-- away (internal).
create or replace function public.ranked_role(p_roles public.user_role[])
returns public.user_role language sql stable set search_path = public as $$
  select (canonical_roles(p_roles))[1];
$$;
revoke execute on function public.ranked_role(public.user_role[]) from public, anon, authenticated;
grant execute on function public.ranked_role(public.user_role[]) to service_role;

-- A new sign-in is a coordinator until the office says otherwise.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, role, roles)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email), 'coordinator', '{coordinator}');
  return new;
end; $$;

-- ---------------------------------------------------------------------------
-- 2. Who may change whose roles
-- ---------------------------------------------------------------------------
create or replace function public.guard_profile_role()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_switch boolean;
begin
  -- 1. Tidy (every context). Writing `role` alone, to a role the person does
  --    not hold, makes them that role only; a new row that names only its
  --    role (the column default left in roles), or one restored from before
  --    roles existed, holds that role. Roles are kept once each, in rank
  --    order, and when the role worked in is taken away the first role left
  --    becomes it.
  if tg_op = 'INSERT' then
    if new.roles is null
       or (new.roles = '{coordinator}' and new.role is distinct from 'coordinator') then
      new.roles := array[new.role];
    end if;
  elsif new.role is distinct from old.role
        and new.roles is not distinct from old.roles
        and not (new.role = any (old.roles)) then
    new.roles := array[new.role];
  end if;
  if new.roles is not null then
    new.roles := canonical_roles(new.roles);
    if cardinality(new.roles) > 0 and not (new.role = any (new.roles)) then
      new.role := new.roles[1];
    end if;
  end if;

  -- 2. Who may (signed in; a server context is the provisioning path). Moving
  --    between the roles you hold is yours alone. Anything else: only an
  --    administrator; the SuperAdmin seat never moves from the application,
  --    not even by the Super Admin; an Admin's roles are the Super Admin's to
  --    change; and nobody changes their own — an Admin is caught by the Admin
  --    rule, the Super Admin by the seat rule, everyone else by the first
  --    (the order is kept: it decides the message).
  if auth.uid() is not null
     and (tg_op = 'INSERT'
          or new.role is distinct from old.role
          or new.roles is distinct from old.roles) then
    v_switch := tg_op = 'UPDATE' and new.roles is not distinct from old.roles;
    if not (v_switch and new.id = auth.uid()) then
      if not public.is_admin() then
        raise exception 'Only an administrator can change a user role'
          using errcode = '42501';
      end if;

      if 'superadmin' = any (new.roles)
         or (tg_op = 'UPDATE' and 'superadmin' = any (old.roles)) then
        raise exception 'The SuperAdmin role cannot be granted or revoked from the application'
          using errcode = '42501';
      end if;

      if tg_op = 'UPDATE' and 'admin' = any (old.roles) and not public.is_superadmin() then
        raise exception 'Only the Super Admin can change an admin''s role'
          using errcode = '42501';
      end if;

      if new.id = auth.uid() then
        raise exception 'Nobody can change their own roles'
          using errcode = '42501';
      end if;

      if v_switch then
        raise exception 'Only the member can switch between the roles they hold'
          using errcode = '42501';
      end if;
    end if;
  end if;

  -- 3. What the roles held must keep (every context, the service role
  --    included; never on a switch): a role that can own a sale while the
  --    person owns or shares one, and the engineer's role while they hold
  --    open tickets.
  if tg_op = 'UPDATE' and new.roles is distinct from old.roles then
    if not (new.roles && '{coordinator,admin,superadmin}'::user_role[]) and (
         exists (select 1 from work_order_coordinators where coordinator_id = new.id)
      or exists (select 1 from work_orders where coordinator_id = new.id)
      or exists (select 1 from projects where coordinator_id = new.id)
    ) then
      raise exception 'This member still owns or shares work orders or projects — take them off those sales before making them a %',
        array_to_string(array(
          select replace(u.r::text, '_', ' ')
          from unnest(new.roles) with ordinality as u(r, n)
          order by u.n), ' and ')
        using errcode = '23514';
    end if;
    if 'service_engineer' = any (old.roles)
       and not ('service_engineer' = any (new.roles))
       and exists (
         select 1 from service_tickets
         where assigned_to = new.id
           and status::text in ('open', 'scheduled', 'in_progress')
       ) then
      raise exception 'This engineer still holds open service tickets — reassign them before changing the role'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists t_profiles_guard_role on public.profiles;
create trigger t_profiles_guard_role
  before insert or update on public.profiles
  for each row execute function public.guard_profile_role();

-- The signed-in person works in another role they hold. 42501 when they do
-- not hold it — signed out, never held, or taken away by the office a moment
-- before (the UPDATE re-reads the row it waited for, so that race matches
-- nothing and is refused rather than reported as done).
create or replace function public.switch_role(p_role public.user_role)
returns void language plpgsql security definer set search_path = public as $$
begin
  update profiles
     set role = p_role
   where id = auth.uid()
     and p_role = any (roles);
  if not found then
    raise exception 'You do not hold that role' using errcode = '42501';
  end if;
end;
$$;
revoke execute on function public.switch_role(public.user_role) from public, anon;
grant execute on function public.switch_role(public.user_role) to authenticated, service_role;

-- Supervisors assign engineers and coordinators see who services their
-- clients: both read the profile rows of everyone who HOLDS the service
-- engineer role (name, roles, phone), whatever role they are working in now —
-- nobody else's.
drop policy if exists profiles_select_engineers on public.profiles;
create policy profiles_select_engineers on public.profiles for select using (
  'service_engineer' = any (roles)
  and (select current_user_role())::text in ('supervisor', 'coordinator')
);

-- An Admin deletes the field roles (coordinators, engineers, supervisors) —
-- someone who holds field roles only — never another Admin.
drop policy if exists profiles_delete on public.profiles;
create policy profiles_delete on public.profiles
  for delete using (
    can_delete()
    and not ('superadmin' = any (roles))
    and id <> auth.uid()
    and (is_superadmin() or roles <@ '{coordinator,service_engineer,supervisor}'::user_role[])
  );

-- ---------------------------------------------------------------------------
-- 3. Who may own or share a sale: anyone who HOLDS coordinator or an office
--    role, whatever role they are working in
-- ---------------------------------------------------------------------------
-- A work order belongs to someone who holds coordinator or an office role,
-- never to someone who is only a service engineer or a supervisor; and
-- coordinator_id only ever equals the first member of its team (the role check
-- stays first: tests expect 23514 for an engineer).
create or replace function public.guard_work_order_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.coordinator_id is distinct from old.coordinator_id then
    -- FOR SHARE: an office edit taking the owner's role away waits for this
    -- sale, or this sale waits for the edit and then finds the role gone —
    -- never both.
    perform 1 from profiles
     where id = new.coordinator_id
       and roles && '{coordinator,admin,superadmin}'::user_role[]
       for share;
    if not found then
      raise exception 'A work order can only be owned by a coordinator or office staff'
        using errcode = '23514';
    end if;
  end if;
  if tg_op = 'UPDATE'
     and new.coordinator_id is distinct from old.coordinator_id
     and new.coordinator_id is distinct from first_coordinator(new.id) then
    raise exception 'Change who shares a work order with set_work_order_coordinators()'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Every context: a sale's team is people who hold coordinator or an office
-- role; a membership row is added or removed, never re-pointed.
create or replace function public.guard_work_order_coordinator()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and (new.work_order_id is distinct from old.work_order_id
                           or new.coordinator_id is distinct from old.coordinator_id) then
    raise exception 'Add or remove a coordinator instead of changing one'
      using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    -- FOR SHARE, as in guard_work_order_owner().
    perform 1 from profiles
     where id = new.coordinator_id and roles && '{coordinator,admin,superadmin}'::user_role[]
       for share;
    if not found then
      raise exception 'A work order can only be owned by a coordinator or office staff'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

-- The only write path for who shares a sale: everyone on it must hold
-- coordinator or an office role; a coordinator adds only people who hold
-- coordinator (an office role is held alone, so never an office account).
create or replace function public.set_work_order_coordinators(
  p_work_order_id uuid,
  p_coordinator_ids uuid[]
)
returns table (coordinator_id uuid, change text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_office boolean := auth.uid() is null or is_admin();
  v_status work_order_status;
  v_before uuid[];
  v_after uuid[];
  v_problem text;
begin
  -- Serialises concurrent changes to one work order.
  select w.status into v_status from work_orders w where w.id = p_work_order_id for update;
  if not found then
    raise exception 'Work order not found' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(c.coordinator_id order by c.sort_order, c.created_at, c.coordinator_id), '{}')
    into v_before
  from work_order_coordinators c where c.work_order_id = p_work_order_id;

  -- De-duplicate (first occurrence wins), drop NULLs, keep order.
  select coalesce(array_agg(t.x order by t.first_ord), '{}')
    into v_after
  from (
    select u.x, min(u.ord) as first_ord
    from unnest(coalesce(p_coordinator_ids, '{}'::uuid[])) with ordinality u(x, ord)
    where u.x is not null
    group by u.x
  ) t;

  if not v_office then
    if not (auth.uid() = any (v_before)) then
      raise exception 'Work order not found' using errcode = 'P0002';   -- no existence leak
    end if;
    if v_before[1] is distinct from auth.uid() or current_user_role()::text <> 'coordinator' then
      raise exception 'Only the office or the coordinator who logged this work order can add partners'
        using errcode = '42501';
    end if;
    if v_status <> 'pending' then
      raise exception 'Only the office can change who shares an approved or rejected work order'
        using errcode = '42501';
    end if;
    if not (v_after @> v_before) then
      raise exception 'Only the office can take a coordinator off a work order'
        using errcode = '42501';
    end if;
    -- Partners are appended; the existing order (and the first coordinator) stays.
    v_after := v_before || array(
      select u.x from unnest(v_after) with ordinality u(x, ord)
      where not (u.x = any (v_before)) order by u.ord
    );
  end if;

  if cardinality(v_after) = 0 then
    raise exception 'A work order needs at least one coordinator' using errcode = '22023';
  end if;
  if cardinality(v_after) > max_sale_coordinators() then
    raise exception 'A sale can have at most % coordinators', max_sale_coordinators()
      using errcode = '22023';
  end if;

  -- Everyone on the team as it will be is locked FOR SHARE (in id order, so
  -- two calls never deadlock): an office edit taking away the role that lets
  -- them share a sale waits for this change, or this change waits for it and
  -- reads the roles left below.
  perform 1 from profiles p where p.id = any (v_after) order by p.id for share;

  select string_agg(coalesce(p.full_name, u.x::text), ', ' order by u.ord) into v_problem
  from unnest(v_after) with ordinality u(x, ord)
  left join profiles p on p.id = u.x
  where p.id is null or not (p.roles && '{coordinator,admin,superadmin}'::user_role[]);
  if v_problem is not null then
    raise exception 'Only coordinator or office accounts can share a sale: %', v_problem
      using errcode = '23514';
  end if;

  -- A coordinator brings other COORDINATORS onto a sale they logged; office
  -- accounts (admin, SuperAdmin) are the office's to add. A partner is not asked,
  -- and sharing a sale opens their profile row (name, role, phone) to the others
  -- on it (profiles_select_partners), so the owner's and the office's accounts
  -- are out of reach. Accepted: a coordinator can still add any other coordinator
  -- to a sale they log; the office can take them off again.
  if not v_office then
    select string_agg(coalesce(p.full_name, u.x::text), ', ' order by u.ord) into v_problem
    from unnest(v_after) with ordinality u(x, ord)
    join profiles p on p.id = u.x
    where not (u.x = any (v_before))
      and not ('coordinator' = any (p.roles));
    if v_problem is not null then
      raise exception 'Only the office can add an office account to a sale: %', v_problem
        using errcode = '42501';
    end if;
  end if;

  select string_agg(p.full_name, ', ' order by p.full_name) into v_problem
  from coordinator_incentives i
  join profiles p on p.id = i.coordinator_id
  where i.work_order_id = p_work_order_id
    and i.amount is not null
    and not (i.coordinator_id = any (v_after));
  if v_problem is not null then
    raise exception '% still has an incentive on this sale — clear it before taking them off', v_problem
      using errcode = '23514';
  end if;

  -- Add / re-order first, then remove: the sale is never without a coordinator.
  insert into work_order_coordinators as c (work_order_id, coordinator_id, sort_order, added_by)
  select p_work_order_id, u.x, u.ord::smallint, auth.uid()
  from unnest(v_after) with ordinality u(x, ord)
  on conflict (work_order_id, coordinator_id) do update
    set sort_order = excluded.sort_order
    where c.sort_order is distinct from excluded.sort_order;

  delete from work_order_coordinators c
   where c.work_order_id = p_work_order_id
     and not (c.coordinator_id = any (v_after));

  -- The DEPRECATED legacy incentive on projects is the old first coordinator's
  -- (backfill / old build) and proj_select is membership-based: once the team
  -- changes, nobody else may read it there. The new build never reads it; the
  -- old build never calls this RPC. The switch keeps the mirror from clearing
  -- the real incentive row.
  if v_after is distinct from v_before then
    perform set_config('bss.skip_legacy_mirror', 'on', true);
    update projects
       set coordinator_incentive = null, incentive_paid_on = null
     where work_order_id = p_work_order_id
       and (coordinator_incentive is not null or incentive_paid_on is not null);
    perform set_config('bss.skip_legacy_mirror', 'off', true);
  end if;

  return query
    select u.x, 'added'::text from unnest(v_after) as u(x) where not (u.x = any (v_before))
    union all
    select u.x, 'removed'::text from unnest(v_before) as u(x) where not (u.x = any (v_after));
end;
$$;

-- Accounts that can own a sale (they hold coordinator or an office role),
-- each with their highest-ranked role, so the shape is unchanged.
create or replace function public.coordinator_directory()
returns table (id uuid, full_name text, role user_role)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, ranked_role(p.roles)
  from profiles p
  where p.roles && '{coordinator,admin,superadmin}'::user_role[]
    and (auth.uid() is null
         or current_user_role()::text in ('coordinator', 'admin', 'superadmin'))
  order by p.full_name, p.id;
$$;

-- Every account with its login e-mail and highest-ranked role: someone who
-- holds coordinator is never reported as an engineer.
create or replace function public.account_directory()
returns table (id uuid, full_name text, email text, role user_role)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is not null and not is_admin() then
    raise exception 'Only office staff can read the account directory' using errcode = '42501';
  end if;
  return query
    select p.id, p.full_name, lower(u.email)::text, ranked_role(p.roles)
    from profiles p
    left join auth.users u on u.id = p.id
    order by p.full_name, p.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Service tickets
-- ---------------------------------------------------------------------------
-- Service tickets: rule (a) asks whether the assignee HOLDS the service
-- engineer role, so a coordinator who is also an engineer can be given a
-- ticket whichever role they are working in. The rest is unchanged.
create or replace function public.guard_service_ticket()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- (a) Only a service engineer can hold a ticket: someone who HOLDS the role,
  --     whichever of their roles they are working in. FOR SHARE: an office
  --     edit taking the role away waits for this ticket, or this ticket waits
  --     for the edit and then finds the role gone — never both.
  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    perform 1 from profiles
     where id = new.assigned_to and 'service_engineer' = any (roles)
       for share;
    if not found then
      raise exception 'A service ticket can only be assigned to a service engineer'
        using errcode = '23514';
    end if;
  end if;

  -- (b) Field staff move the status; the rest of the sheet belongs to those who
  --     manage tickets (the office and supervisors). Server-side contexts
  --     (auth.uid() IS NULL) are exempt too.
  if tg_op = 'UPDATE' and auth.uid() is not null and not can_manage_tickets() then
    if (to_jsonb(new) - array['status', 'updated_at'])
       is distinct from (to_jsonb(old) - array['status', 'updated_at']) then
      raise exception 'Service engineers can only change a ticket''s status'
        using errcode = '42501';
    end if;
    if new.status is distinct from old.status then
      -- A closed ticket stays closed; reopening is the office's decision.
      if old.status::text not in ('open', 'scheduled', 'in_progress') then
        raise exception 'Service engineers cannot reopen a completed or cancelled ticket'
          using errcode = '42501';
      end if;
      if new.status::text not in ('in_progress', 'completed') then
        raise exception 'Service engineers can only mark a ticket in progress or completed'
          using errcode = '42501';
      end if;
    end if;
  end if;

  -- (c) A request raised by someone who does not manage tickets (a coordinator,
  --     for a client of theirs) carries only the project, the type and the
  --     complaint: the service sheet, the charges and every date start empty.
  --     Whether they may raise it at all is ticket_coordinator_insert's.
  if tg_op = 'INSERT' and auth.uid() is not null and not can_manage_tickets() then
    new.scheduled_date := null;
    new.service_date := null;
    new.sys_capacity := null;
    new.sys_loading_capacity := null;
    new.sys_make := null;
    new.sys_model := null;
    new.sys_serial_no := null;
    new.bat_capacity_ah := null;
    new.bat_make := null;
    new.bat_model := null;
    new.bat_qty := null;
    new.bat_bank_nos := null;
    new.spv_module_capacity := null;
    new.spv_make := null;
    new.spv_voc := null;
    new.spv_total_nos := null;
    new.spv_total_watts := null;
    new.spv_no_of_strings := null;
    new.spv_string_readings := '[]'::jsonb;
    new.mppt_readings := '[]'::jsonb;
    new.battery_voltage := null;
    new.charging_current := null;
    new.battery_water_level := null;
    new.defects_found := null;
    new.action_taken := null;
    new.service_charge := 0;
    new.cost_of_spares := 0;
    new.amc_charge := 0;
    new.total := 0;
    new.created_at := now();
    new.updated_at := now();
  end if;

  -- (d) Completing a ticket without a service date stamps today (IST). Runs
  --     after (b) so the engineer's own change set is still status-only.
  if new.status = 'completed' and new.service_date is null
     and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    new.service_date := ist_today();
  end if;

  -- (e) closed_at: stamped when the status moves into completed or cancelled,
  --     cleared when a closed ticket is reopened, never set by hand. A server
  --     context may date a ticket it inserts already closed (the seed); a
  --     restored snapshot from before closed_at existed was closed at its last
  --     change at the latest (as the backfill dates it).
  if new.status::text not in ('completed', 'cancelled') then
    new.closed_at := null;
  elsif tg_op = 'INSERT' then
    new.closed_at := case
      when auth.uid() is null then coalesce(new.closed_at, new.updated_at, now())
      else now()
    end;
  elsif old.status::text not in ('completed', 'cancelled') then
    new.closed_at := now();
  else
    new.closed_at := old.closed_at;
  end if;

  return new;
end;
$$;

-- The office and supervisors read every ticket; a coordinator the tickets on
-- their projects (every coordinator of the sale); the assigned engineer theirs
-- while working as an engineer — so someone who is also a coordinator does not
-- see, as a coordinator, their engineer jobs on other coordinators' clients.
drop policy if exists ticket_select on public.service_tickets;
create policy ticket_select on public.service_tickets for select using (
  (select can_manage_tickets())
  or (assigned_to = (select auth.uid()) and (select is_service_engineer()))
  or project_id in (select my_project_ids())
);

-- A DEFINER view: it reads the base tables as its owner, so the WHERE clause
-- is the access rule (ticket_select's, plus the supervisor) — keep the two in
-- step. Signed-in users only. Left alone once 20261218120200 has appended the
-- site columns (re-running this file after it: that file's view is the one in
-- force, with the same rule).
do $$
begin
  if not exists (
    select 1 from pg_attribute
    where attrelid = to_regclass('public.service_tickets_list')
      and attname = 'service_plant_id' and not attisdropped
  ) then
    create or replace view public.service_tickets_list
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
       or (t.assigned_to = (select auth.uid()) and (select is_service_engineer()))
       or t.project_id in (select my_project_ids());

    revoke all on public.service_tickets_list from anon, authenticated, service_role;
    grant select on public.service_tickets_list to authenticated;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 5. The importer: coordinators by the roles they hold
-- ---------------------------------------------------------------------------
-- Bulk project import (20261104120200) with its coordinators judged by the
-- roles they hold: the default coordinator, coordinator_ids and
-- coordinator_email. Nothing else changes.
create or replace function public.import_projects(
  p_rows jsonb,
  p_default_coordinator uuid,
  p_skip_existing boolean default true
)
returns table (row_no integer, status text, message text, work_order_id uuid)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  r jsonb;
  pay jsonb;
  inc jsonb;
  ins jsonb;
  v_row integer;
  v_email text;
  v_ids uuid[];
  v_problem text;
  v_consumer text;
  v_existing text;
  v_wo uuid;
  v_project uuid;
  v_plan plan_type;
  v_stage project_stage;
  v_target integer;
  v_completed boolean;
  v_completed_at timestamptz;
  v_order_date date;
  v_feasibility date;
  v_cancellation project_cancellation;
  v_cancelled_on date;
  v_remarks text;
  v_incentive_for uuid;
  v_incentive_seen uuid[];
  v_incentive_amount numeric;
  v_purpose payment_purpose;
  v_notes text;
begin
  if not is_admin() then
    raise exception 'Only office staff can import projects' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array' using errcode = '22023';
  end if;
  -- The people a batch names are locked FOR SHARE as they are checked (see
  -- set_work_order_coordinators()): an office edit taking their role away
  -- waits for the import, or the import waits for it and reads the roles left.
  perform 1 from profiles
   where id = p_default_coordinator
     and roles && '{coordinator,admin,superadmin}'::user_role[]
     for share;
  if not found then
    raise exception 'The default coordinator must be a coordinator or office account'
      using errcode = '22023';
  end if;

  -- One import at a time (a double submit, a second tab): a concurrent batch
  -- waits here until this one commits, so its skip-existing check below sees
  -- every consumer number this batch imported.
  perform pg_advisory_xact_lock(hashtext('import_projects'));

  for r in select value from jsonb_array_elements(p_rows) loop
    v_row := (r->>'row_no')::integer;

    begin
      -- 1. Who shares the sale. This build sends resolved, ordered ids; the
      --    build before it sends coordinator_email (blank = the default).
      v_ids := null;
      if jsonb_typeof(r->'coordinator_ids') = 'array'
         and jsonb_array_length(r->'coordinator_ids') > 0 then
        select array_agg(t.x::uuid order by t.ord) into v_ids
        from jsonb_array_elements_text(r->'coordinator_ids') with ordinality t(x, ord);
        if cardinality(v_ids) > max_sale_coordinators() then
          raise exception 'A sale can have at most % coordinators', max_sale_coordinators();
        end if;
        if cardinality(v_ids) <> (select count(distinct u.x) from unnest(v_ids) as u(x)) then
          raise exception 'A coordinator is listed twice';
        end if;
        perform 1 from profiles p where p.id = any (v_ids) order by p.id for share;
        select string_agg(coalesce(p.full_name, u.x::text), ', ' order by u.ord) into v_problem
        from unnest(v_ids) with ordinality u(x, ord)
        left join profiles p on p.id = u.x
        where p.id is null or not (p.roles && '{coordinator,admin,superadmin}'::user_role[]);
        if v_problem is not null then
          raise exception 'Not a coordinator or office account: %', v_problem;
        end if;
      else
        v_email := nullif(lower(btrim(r->>'coordinator_email')), '');
        if v_email is null then
          v_ids := array[p_default_coordinator];
        else
          select array[p.id] into v_ids
          from auth.users u
          join profiles p on p.id = u.id
          where lower(u.email) = v_email
            and p.roles && '{coordinator,admin,superadmin}'::user_role[]
          for share of p;
          if v_ids is null then
            raise exception 'coordinator_email "%" is not a coordinator or office account', v_email;
          end if;
        end if;
      end if;

      -- 2. Skip a consumer number already in the system (unchanged).
      v_consumer := nullif(btrim(r->>'consumer_number'), '');
      if p_skip_existing and v_consumer is not null then
        -- Compare ignoring whitespace: "1156 789" and "1156789" are one connection.
        select w.client_name into v_existing
        from work_orders w
        where regexp_replace(w.consumer_number, '\s', '', 'g')
            = regexp_replace(v_consumer, '\s', '', 'g')
        limit 1;
        if found then
          row_no := v_row;
          status := 'skipped';
          message := format('Consumer number %s already exists (%s)', v_consumer, v_existing);
          work_order_id := null;
          return next;
          continue;
        end if;
      end if;

      -- 3. Plan, completion, clock and cancellation, checked together.
      v_plan := coalesce(nullif(r->>'plan_type', '')::plan_type, 'solar');
      v_order_date := coalesce(nullif(r->>'order_date', '')::date, ist_today());
      v_feasibility := nullif(r->>'feasibility_date', '')::date;
      v_completed := coalesce((r->>'is_completed')::boolean, false);
      v_cancellation := nullif(r->>'cancellation', '')::project_cancellation;
      v_cancelled_on := nullif(r->>'cancelled_on', '')::date;
      v_remarks := nullif(btrim(r->>'cancellation_remarks'), '');
      if v_plan = 'custom' and v_feasibility is not null then
        raise exception 'A custom plan has no KSEB feasibility date';
      end if;
      if v_completed and v_feasibility is not null
         and nullif(r->>'commissioned_on', '') is null then
        raise exception 'commissioned_on is required when a commissioned project has a feasibility_date';
      end if;
      if v_cancellation is null and (v_cancelled_on is not null or v_remarks is not null) then
        raise exception 'cancelled_on and cancellation_remarks need a cancellation';
      end if;
      if v_cancellation is not null and v_feasibility is not null and v_cancelled_on is null then
        raise exception 'cancelled_on is required when a cancelled project has a feasibility_date';
      end if;

      insert into work_orders (
        coordinator_id, client_name, client_phone, address, plant_capacity, plan_type,
        advance_amount, advance_method, advance_paid_on, advance_reference,
        total_cost, order_date, status, consumer_number,
        kseb_section, financing_type, loan_bank_name, notes
      ) values (
        v_ids[1],
        btrim(r->>'client_name'),
        nullif(btrim(r->>'client_phone'), ''),
        nullif(btrim(r->>'address'), ''),
        btrim(r->>'plant_capacity'),
        v_plan,
        coalesce(nullif(r->>'advance_amount', '')::numeric, 0),
        nullif(r->>'advance_method', '')::payment_method,
        nullif(r->>'advance_paid_on', '')::date,
        nullif(btrim(r->>'advance_reference'), ''),
        (r->>'total_cost')::numeric,
        v_order_date,
        'approved',
        v_consumer,
        nullif(btrim(r->>'kseb_section'), ''),
        coalesce(nullif(r->>'financing_type', '')::financing_type, 'self'),
        nullif(btrim(r->>'loan_bank_name'), ''),
        nullif(btrim(r->>'notes'), '')
      )
      returning id into v_wo;

      -- The insert trigger added v_ids[1] as first member; add the partners.
      insert into work_order_coordinators (work_order_id, coordinator_id, sort_order, added_by)
      select v_wo, u.x, u.ord::smallint, auth.uid()
      from unnest(v_ids) with ordinality u(x, ord)
      where u.ord > 1;

      -- A commissioning date the sheet does not give stays unknown (never invented).
      v_completed_at := case when v_completed then
        (nullif(r->>'commissioned_on', '')::date + time '12:00') at time zone 'Asia/Kolkata'
      end;

      -- coordinator_id comes from the work order (t_proj_coordinator); the
      -- milestones from the plan (on_project_created).
      insert into projects (work_order_id, started_at, feasibility_date)
      values (v_wo, v_order_date::timestamp at time zone 'Asia/Kolkata', v_feasibility)
      returning id into v_project;

      v_stage := case
        when v_completed then 'plant_commissioning'::project_stage
        else coalesce(
          nullif(r->>'current_stage', '')::project_stage,
          (select m.stage from project_milestones m
            where m.project_id = v_project order by m.sort_order limit 1))
      end;
      select m.sort_order into v_target
      from project_milestones m
      where m.project_id = v_project and m.stage = v_stage;
      if v_target is null then
        raise exception 'current_stage % does not apply to a % plan', v_stage, v_plan;
      end if;

      update project_milestones
         set status = 'completed', completed_at = v_completed_at
       where project_id = v_project and (v_completed or sort_order < v_target);
      if not v_completed then
        update project_milestones
           set status = 'in_progress', completed_at = null
         where project_id = v_project and sort_order = v_target;
      end if;

      update projects
         set current_stage = v_stage,
             is_completed = v_completed,
             completed_at = v_completed_at,
             cancellation = v_cancellation,
             cancelled_on = v_cancelled_on,
             cancellation_remarks = v_remarks
       where id = v_project;

      -- 4. Incentives, one per coordinator: the agreed amount first, then each
      --    dated instalment (coordinator_incentive_payments' triggers refuse an
      --    instalment before the amount, or beyond it). The previous build's
      --    single incentive belongs to its only coordinator.
      if jsonb_typeof(r->'incentives') = 'array' then
        v_incentive_seen := '{}';
        for inc in select value from jsonb_array_elements(r->'incentives') loop
          v_incentive_for := (inc->>'coordinator_id')::uuid;
          if not (v_incentive_for = any (v_ids)) then
            raise exception 'An incentive names someone who is not a coordinator on this sale';
          end if;
          if v_incentive_for = any (v_incentive_seen) then
            raise exception 'An incentive is listed twice for one coordinator';
          end if;
          v_incentive_seen := v_incentive_seen || v_incentive_for;
          if jsonb_typeof(inc->'payments') = 'array'
             and nullif(inc->>'paid_on', '') is not null then
            raise exception 'An incentive takes payments or paid_on, not both';
          end if;

          v_incentive_amount := nullif(inc->>'amount', '')::numeric;
          update coordinator_incentives
             set amount = v_incentive_amount
           where work_order_id = v_wo and coordinator_id = v_incentive_for;

          if jsonb_typeof(inc->'payments') = 'array' then
            for ins in select value from jsonb_array_elements(inc->'payments') loop
              insert into coordinator_incentive_payments
                (work_order_id, coordinator_id, amount, paid_on, note)
              values (
                v_wo, v_incentive_for,
                (ins->>'amount')::numeric,
                (ins->>'paid_on')::date,
                nullif(btrim(ins->>'note'), '')
              );
            end loop;
          elsif nullif(inc->>'paid_on', '') is not null then
            -- The v3 shape: an amount with a paid date is paid in full that day.
            -- A zero incentive has nothing to pay; no amount cannot be paid.
            if v_incentive_amount is null then
              raise exception 'An incentive cannot be paid without an amount';
            elsif v_incentive_amount > 0 then
              insert into coordinator_incentive_payments
                (work_order_id, coordinator_id, amount, paid_on)
              values (v_wo, v_incentive_for, v_incentive_amount, (inc->>'paid_on')::date);
            end if;
          end if;
        end loop;
      elsif nullif(r->>'coordinator_incentive', '') is not null
         or nullif(r->>'incentive_paid_on', '') is not null then
        -- The previous build's single incentive belongs to its only coordinator;
        -- never guess a split. It is written where its project page still reads
        -- it, and the temporary legacy mirror carries it to that coordinator's
        -- own row (a paid date becomes the settling instalment). Dropped with
        -- the mirror in the contract release.
        if cardinality(v_ids) > 1 then
          raise exception 'A shared sale takes its incentives per coordinator (incentives), not coordinator_incentive';
        end if;
        update projects
           set coordinator_incentive = nullif(r->>'coordinator_incentive', '')::numeric,
               incentive_paid_on = nullif(r->>'incentive_paid_on', '')::date
         where id = v_project;
      end if;

      -- 5. Payments. A write-off's reason is its notes (the sheet's reference
      --    column carries it when no notes are given).
      for pay in
        select value from jsonb_array_elements(coalesce(r->'payments', '[]'::jsonb))
      loop
        v_purpose := coalesce(nullif(pay->>'purpose', '')::payment_purpose, 'contract');
        v_notes := nullif(btrim(pay->>'notes'), '');
        if v_purpose = 'write_off' then
          v_notes := coalesce(v_notes, nullif(btrim(pay->>'reference'), ''));
        end if;
        insert into payments (
          work_order_id, amount, paid_on, method, purpose, reference, notes,
          paid_by_office, recorded_by
        ) values (
          v_wo,
          (pay->>'amount')::numeric,
          (pay->>'paid_on')::date,
          coalesce(nullif(pay->>'method', '')::payment_method, 'other'),
          v_purpose,
          nullif(btrim(pay->>'reference'), ''),
          v_notes,
          coalesce((nullif(pay->>'paid_by_office', ''))::boolean, false),
          auth.uid()
        );
      end loop;

      row_no := v_row;
      status := 'imported';
      message := null;
      work_order_id := v_wo;
      return next;
    exception when others then
      -- The row's subtransaction (membership, incentives included) rolls back.
      row_no := v_row;
      status := 'failed';
      message := sqlerrm;
      work_order_id := null;
      return next;
    end;
  end loop;
end;
$$;

commit;
