-- ============================================================================
-- BSS Solar — A supervisor may hold a service ticket (2026-12-24)
-- ----------------------------------------------------------------------------
-- The owner's request: the service desk's engineer list also offers the
-- supervisors, so a supervisor can be sent on a job like a service engineer.
--
-- 1. guard_service_ticket(): a ticket may be assigned to someone who HOLDS the
--    service engineer or the supervisor role (was: service engineer only),
--    whichever role they work in. The profile row is still locked FOR SHARE,
--    so an office edit taking both roles away and an assignment never both
--    commit. Refusal stays 23514, with the wider wording.
-- 2. guard_profile_role(): someone with open tickets keeps at least one role
--    that may hold them (service engineer or supervisor); taking away the
--    engineer's role while they stay a supervisor is now allowed. Refusal
--    stays 23514.
-- 3. profiles_select_engineers: supervisors (who assign) and coordinators
--    (who see who services their clients) also read the profile rows of the
--    people who hold the supervisor role, so the assignee's name shows.
--
-- Backward compatible: CREATE OR REPLACE with the same signatures and a policy
-- recreated in the same transaction. The previous build only ever assigns
-- engineers, which both guards still accept; nothing is dropped from a table.
-- Idempotent: safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

create or replace function public.guard_service_ticket()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- (a) Only a service engineer or a supervisor can hold a ticket: someone
  --     who HOLDS one of the roles, whichever of their roles they are working
  --     in. FOR SHARE: an office edit taking the roles away waits for this
  --     ticket, or this ticket waits for the edit and then finds them gone —
  --     never both.
  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    perform 1 from profiles
     where id = new.assigned_to
       and roles && '{service_engineer,supervisor}'::user_role[]
       for share;
    if not found then
      raise exception 'A service ticket can only be assigned to a service engineer or a supervisor'
        using errcode = '23514';
    end if;
  end if;

  -- (b) Field staff move the status; the rest of the sheet — and which site
  --     the ticket is for — belongs to those who manage tickets (the office
  --     and supervisors). Server-side contexts (auth.uid() IS NULL) are exempt
  --     too.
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
  --     for a client of theirs) is for a BSS project and carries only the
  --     project, the type and the complaint: the service sheet, the charges
  --     and every date start empty. Whether they may raise it at all is
  --     ticket_coordinator_insert's.
  if tg_op = 'INSERT' and auth.uid() is not null and not can_manage_tickets() then
    if new.service_plant_id is not null then
      raise exception 'Only the service desk can raise a ticket for a service-only plant'
        using errcode = '42501';
    end if;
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
    -- A ticket may be held by a service engineer or a supervisor
    -- (guard_service_ticket): someone with open tickets keeps one of the two.
    if old.roles && '{service_engineer,supervisor}'::user_role[]
       and not (new.roles && '{service_engineer,supervisor}'::user_role[])
       and exists (
         select 1 from service_tickets
         where assigned_to = new.id
           and status::text in ('open', 'scheduled', 'in_progress')
       ) then
      raise exception 'This member still holds open service tickets — reassign them, or keep Service Engineer or Supervisor'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop policy if exists profiles_select_engineers on public.profiles;
create policy profiles_select_engineers on public.profiles for select using (
  roles && '{service_engineer,supervisor}'::user_role[]
  and (select current_user_role())::text in ('supervisor', 'coordinator')
);

commit;
