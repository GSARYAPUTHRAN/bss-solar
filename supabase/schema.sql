-- ============================================================================
-- BSS Solar - Supabase PostgreSQL Schema (fresh provisioning)
-- ----------------------------------------------------------------------------
-- The FINAL state of every file in supabase/migrations, as one script for a
-- BRAND-NEW Supabase project: paste it into the SQL editor once, then run
-- production-bootstrap.sql after creating the Auth users. It is deliberately
-- not idempotent and carries no data backfills — an existing database is
-- upgraded by the migrations (CI applies them), never by this file.
--
-- Keep it in lock-step with the migrations: mirror every new migration here,
-- then run `node supabase/scripts/check-schema-sync.mjs`, which proves the two
-- produce the same public schema. Function bodies are copied verbatim from the
-- latest migration that defines them (Postgres stores bodies as written, so
-- that is what keeps the check exact).
-- ============================================================================

-- ============ EXTENSIONS ============
create extension if not exists "uuid-ossp";

-- ============ ENUMS ============
-- 'superadmin' is a single privileged account above 'admin': its seat is
-- immutable from the app and only it may delete an admin or change an admin's
-- role. Who may delete records at all is can_delete() (the Super Admin and,
-- for now, the Admin). A 'service_engineer' works only the service tickets
-- assigned to them. A 'supervisor' runs the service desk: every ticket, with
-- the office's powers inside the ticket module only (can_manage_tickets()).
-- A person may hold more than one role (profiles.roles: coordinator,
-- supervisor and service engineer combine; an office role is held alone) and
-- works in one of them at a time (profiles.role).
create type user_role as enum ('admin', 'coordinator', 'superadmin', 'service_engineer', 'supervisor');
create type work_order_status as enum ('pending', 'approved', 'rejected');
create type milestone_status as enum ('pending', 'in_progress', 'completed');
create type ticket_type as enum ('routine_6m', 'adhoc');
create type ticket_status as enum ('open', 'scheduled', 'in_progress', 'completed', 'cancelled');
-- Whether a coordinator's request for a ticket was let through (2026-12-26).
create type ticket_approval as enum ('pending', 'approved', 'rejected');
create type project_stage as enum (
  'site_feasibility_survey',
  'kseb_portal_registration',
  'kseb_feasibility_clearance',
  'material_dispatch',
  'structure_fabrication',
  'panel_installation',
  'wcr_submitted',
  'meter_installation',
  'kseb_inspection_meter',
  'plant_commissioning'
);
-- How the customer pays for the plant: self-financed or a bank loan.
create type financing_type as enum ('self', 'loan');
create type payment_method as enum (
  'cash', 'upi', 'bank_transfer', 'cheque', 'loan_disbursement', 'other'
);
-- `kseb_fees` records KSEB charges kept apart from the contract (paid by the
-- customer through BSS, or by the office on their behalf: payments.paid_by_office).
-- `refund` is money handed back to the customer; `write_off` a balance the
-- office gives up (its reason is required).
create type payment_purpose as enum ('contract', 'kseb_fees', 'refund', 'write_off');
-- A sale is a kW solar plant or a custom plan (e.g. "1 panel", "Inverter +
-- panel"): a custom plan's details live in work_orders.plant_capacity, it has no
-- kW, no KSEB feasibility and a single Handover milestone.
create type plan_type as enum ('solar', 'custom');
-- Why a project left the pipeline (projects.cancellation is NULL while live).
create type project_cancellation as enum ('cancelled', 'refunded');

-- ============ API ROLE GRANTS ============
-- PostgREST connects as anon / authenticated / service_role. They need object
-- privileges IN ADDITION to RLS (the real gate for anon/authenticated;
-- service_role bypasses RLS). Supabase projects ship these defaults already;
-- stating them makes the script self-sufficient. They are DEFAULT privileges
-- and come first on purpose: every object below inherits them, so the narrower
-- grants/revokes written next to the inbox, push and RPC objects stick.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public
  grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant usage, select on sequences to anon, authenticated, service_role;
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;

-- ============ PROFILES (extends auth.users) ============
-- `roles` are the roles a person HOLDS; `role` is the one they are working in
-- now — every policy, guard and page reads it, so it is what they may do and
-- see. At least one role, and no NULL among them; the role worked in is held;
-- an office role (admin, superadmin) is held alone — coordinator, supervisor
-- and service engineer combine; the Super Admin holds that role alone and
-- always works in it.
-- guard_profile_role() keeps the roles once each, in rank order.
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  phone text,
  role user_role not null default 'coordinator',
  roles user_role[] not null default '{coordinator}',
  created_at timestamptz not null default now(),
  constraint profiles_roles_not_empty check (cardinality(roles) >= 1),
  constraint profiles_roles_no_nulls check (array_position(roles, null) is null),
  constraint profiles_role_is_held check ((role = any (roles)) is true),
  constraint profiles_office_role_alone
    check (not (roles && '{admin,superadmin}'::user_role[]) or cardinality(roles) = 1),
  constraint profiles_superadmin_alone
    check (('superadmin' = any (roles)) = (role = 'superadmin')
           and (role <> 'superadmin' or roles = '{superadmin}'))
);
create index idx_profiles_full_name on profiles (full_name);
comment on column profiles.role is
  'The role the person is working in now: what they may do and see. One of profiles.roles; the person switches with switch_role().';
comment on column profiles.roles is
  'Every role the person holds, once each in rank order (superadmin, admin, coordinator, supervisor, service_engineer). An office role is held alone. Changed by the office only (guard_profile_role()).';

-- There is exactly one SuperAdmin. Every row in the partial set shares the same
-- `role`, so a unique index over it caps the set at a single member. Compares
-- the enum directly — an enum->text cast is only STABLE, which a predicate rejects.
create unique index uniq_profiles_single_superadmin
  on profiles (role) where role = 'superadmin';

-- Auto-create profile on new auth user: a coordinator until the office says
-- otherwise.
create or replace function handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, role, roles)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email), 'coordinator', '{coordinator}');
  return new;
end; $$;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- ============ ROLE HELPERS ============
-- SECURITY DEFINER so policies can call them without recursing through the RLS
-- on profiles.

-- Is the caller office staff or above? (admin OR superadmin)
create or replace function is_admin()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and role::text in ('admin', 'superadmin')
  );
$$;

-- Is the caller THE SuperAdmin? (the only one who may delete an admin)
create or replace function is_superadmin()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and role::text = 'superadmin'
  );
$$;

-- May the caller delete records? The one DB switch for who may delete. To make
-- deletes Super Admin-only again, change the list to ('superadmin') in a new
-- migration and drop 'admin' from DELETE_ROLES in src/lib/domain/role.ts.
create or replace function can_delete()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and role::text in ('admin', 'superadmin')
  );
$$;
grant execute on function can_delete() to anon, authenticated, service_role;
comment on function can_delete() is
  'The one DB switch for who may delete. To make deletes Super Admin-only again, change the list to (''superadmin'') in a new migration and drop ''admin'' from DELETE_ROLES in src/lib/domain/role.ts.';

create or replace function current_user_role()
returns user_role language sql security definer stable set search_path = public as $$
  select role from profiles where id = auth.uid();
$$;

create or replace function is_service_engineer()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and role = 'service_engineer'
  );
$$;

-- Is the caller a supervisor (the service desk)? Compared as text, like
-- is_admin().
create or replace function is_supervisor()
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and role::text = 'supervisor'
  );
$$;

-- May the caller run the ticket module — every ticket, raise, assign,
-- schedule, edit? The office and supervisors. App twin: TICKET_MANAGER_ROLES /
-- canManageTickets() in src/lib/domain/role.ts. Deleting a ticket stays the
-- office's.
create or replace function can_manage_tickets()
returns boolean language sql security definer stable set search_path = public as $$
  select public.is_admin() or public.is_supervisor();
$$;
grant execute on function is_supervisor() to anon, authenticated, service_role;
grant execute on function can_manage_tickets() to anon, authenticated, service_role;

-- A set of roles once each, in rank order: superadmin, admin, coordinator,
-- supervisor, service engineer (internal: triggers and RPCs).
create or replace function canonical_roles(p_roles user_role[])
returns user_role[] language sql stable set search_path = public as $$
  select array(
    select u.r
    from (select distinct t.r from unnest(p_roles) as t(r) where t.r is not null) u
    order by array_position(
      array['superadmin', 'admin', 'coordinator', 'supervisor', 'service_engineer']::user_role[],
      u.r)
  );
$$;
revoke execute on function canonical_roles(user_role[]) from public, anon, authenticated;
grant execute on function canonical_roles(user_role[]) to service_role;

-- The highest-ranked of a set of roles (NULL for none): what the directories
-- report for a person, and the role worked in when the one in use is taken
-- away (internal).
create or replace function ranked_role(p_roles user_role[])
returns user_role language sql stable set search_path = public as $$
  select (canonical_roles(p_roles))[1];
$$;
revoke execute on function ranked_role(user_role[]) from public, anon, authenticated;
grant execute on function ranked_role(user_role[]) to service_role;

-- ============ CALENDAR, CAPACITY & KSEB HELPERS ============
-- Mirrored in lib/domain/{capacity,kseb}.ts — change both together.

-- "Today" in India. The database runs in UTC, so a bare current_date would be
-- yesterday for the first 5½ hours of every IST day.
create or replace function ist_today()
returns date language sql stable set search_path = public as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

-- Numeric capacity from the free-text label: the first number; a W / Wp unit
-- means watts (÷1000); kW, kWp, k or no unit means kilowatts; thousands
-- separators ignored; NULL when the label holds no number. IMMUTABLE because it
-- backs the generated work_orders.plant_capacity_kw — if it ever changes,
-- re-stamp that column (stored values do not recompute on their own).
create or replace function parse_capacity_kw(p_label text)
returns numeric language plpgsql immutable parallel safe as $$
declare
  m text[];
  n numeric;
begin
  if p_label is null then
    return null;
  end if;

  m := regexp_match(
    replace(lower(p_label), ',', ''),
    '([0-9]+(?:\.[0-9]+)?)\s*(kwp|kw|k|wp|w)?'
  );
  if m is null then
    return null;
  end if;

  n := m[1]::numeric;
  if m[2] in ('w', 'wp') then
    n := n / 1000;
  end if;
  return round(n, 2);
end;
$$;

-- A KSEB consumer number as it is compared: spaces, "-", "/" and "." taken
-- out, lower-cased; NULL unless a digit 1-9 is left ("NA", "Nil", "0"
-- are what a sheet says when there is no number). Mirrored in
-- normaliseConsumerNumber() — change both together. IMMUTABLE: it backs the
-- unique index on service_plants.
create or replace function consumer_key(p_number text)
returns text language sql immutable strict parallel safe as $$
  select case when k ~ '[1-9]' then k end
  from (select lower(regexp_replace(p_number, '[\s/.-]+', '', 'g')) as k) s;
$$;
comment on function consumer_key(text) is
  'A consumer number as it is compared: spaces, "-", "/" and "." removed, lower-cased; NULL unless a digit 1-9 is left (placeholders such as NA, Nil, 0). Twin of normaliseConsumerNumber() in src/lib/domain/duplicate-sales.ts.';

-- Every digit of a field, run together; NULL when there is none. A phone
-- field may hold two numbers, so a phone search matches a run of digits
-- anywhere in it.
create or replace function digits_only(p_value text)
returns text language sql immutable strict parallel safe as $$
  select nullif(regexp_replace(p_value, '[^0-9]', '', 'g'), '');
$$;

-- KSEB feasibility is valid for 30 days from its date and is never renewed:
-- the plant must be commissioned by date + 30. The last
-- feasibility_warning_days() before that deadline count as "expiring".
create or replace function feasibility_validity_days()
returns integer language sql immutable as $$
  select 30;
$$;

create or replace function feasibility_warning_days()
returns integer language sql immutable as $$
  select 10;
$$;
grant execute on function feasibility_warning_days() to anon, authenticated, service_role;

-- DEPRECATED (the renewal model, until 2026-12-17): kept for the previous
-- build; the app no longer calls them.
--   periods  = max(1, ceil(max(as_of − started, 0) / 30))
--   renewals = periods − 1
create or replace function feasibility_renewal_fee()
returns numeric language sql immutable as $$
  select 1000::numeric;
$$;
comment on function feasibility_renewal_fee() is
  'DEPRECATED (2026-12-17): KSEB no longer renews a feasibility, so there is no renewal fee. Kept for the previous build; drop in a later release.';

create or replace function feasibility_periods(p_started date, p_as_of date)
returns integer language sql immutable as $$
  select case
    when p_started is null or p_as_of is null then null
    else greatest(
      1,
      ceil(
        greatest(p_as_of - p_started, 0)::numeric
        / public.feasibility_validity_days()
      )::integer
    )
  end;
$$;
comment on function feasibility_periods(date, date) is
  'DEPRECATED (2026-12-17): KSEB no longer renews a feasibility (valid 30 days from its date, never renewed). Kept for the previous build; drop in a later release.';

-- ============ WORK ORDERS ============
create table work_orders (
  id uuid primary key default uuid_generate_v4(),
  -- The FIRST coordinator (work_order_coordinators, sort_order 1), kept by
  -- trigger: the rest of the team lives in work_order_coordinators.
  coordinator_id uuid not null references profiles(id) on delete restrict,
  client_name text not null,
  client_phone text,
  address text,
  -- A solar plant's capacity ('3kW', '5kW'), or what a custom plan sold.
  plant_capacity text not null,
  plan_type plan_type not null default 'solar',
  -- KSEB registration is priced per kW; derived from the label so the two can
  -- never drift. NULL for a custom plan: nothing may price it per kW.
  plant_capacity_kw numeric(10,2)
    generated always as (
      case when plan_type = 'solar'::plan_type
           then parse_capacity_kw(plant_capacity) end
    ) stored,
  advance_amount numeric(12,2) default 0, -- the booking advance (first money in)
  -- How and when the advance was paid; optional, locked with the advance.
  advance_method payment_method,
  advance_paid_on date,
  advance_reference text,
  total_cost numeric(12,2) not null default 0,
  order_date date not null default current_date,
  status work_order_status not null default 'pending',

  -- Office/field details captured after the sale
  consumer_number text,                   -- KSEB consumer number
  notes text,
  kseb_section text,                      -- KSEB section office
  financing_type financing_type not null default 'self',
  loan_bank_name text,
  -- The KSEB feasibility date (solar only), captured with the sale; kept equal
  -- to projects.feasibility_date by trigger. Valid 30 days, never renewed.
  feasibility_date date,
  -- An optional Google Maps link to the site (https only), for the engineer.
  location_url text,
  -- The day the site survey was done (solar only, never in the future).
  site_survey_on date,
  -- On-grid / off-grid / hybrid (solar only), chosen with the sale; a new
  -- project takes it (t_proj_system_type_inherit).
  system_type text
    constraint work_orders_system_type_valid
    check (system_type is null or system_type in ('on_grid', 'off_grid', 'hybrid')),
  -- The office person who looks after the loan (loan sales only; office-set).
  loan_handled_by text
    constraint work_orders_loan_handled_by_valid
    check (loan_handled_by is null
           or (loan_handled_by = btrim(loan_handled_by)
               and char_length(loan_handled_by) between 1 and 100)),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- A custom plan has no KSEB process.
  constraint work_orders_feasibility_solar_only
    check (plan_type = 'solar' or feasibility_date is null),
  constraint work_orders_site_survey_solar_only
    check (plan_type = 'solar' or site_survey_on is null),
  constraint work_orders_location_url_https
    check (location_url is null
           or (location_url ~ '^https://[^[:space:]]+$' and char_length(location_url) <= 2000)),
  -- Cleared by guard_work_order_update rather than refused.
  constraint work_orders_system_type_solar_only
    check (plan_type = 'solar' or system_type is null),
  constraint work_orders_loan_handler_loan_only
    check (financing_type = 'loan' or loan_handled_by is null)
);
comment on column work_orders.system_type is
  'On-grid, off-grid or hybrid (solar only), chosen with the sale. A new project takes it; an edit moves the project''s too while the project still had the old value or none.';
comment on column work_orders.loan_handled_by is
  'The name of the office person who looks after the loan (loan sales only). Set by the office only.';
comment on column work_orders.feasibility_date is
  'The KSEB feasibility date (solar only), captured with the sale. Kept equal to projects.feasibility_date — the clock''s column — by trigger. Valid 30 days, never renewed.';

comment on column work_orders.location_url is
  'An optional Google Maps link to the site (https only), for the service engineer.';

comment on column work_orders.site_survey_on is
  'The day the site survey was done (solar only, never in the future). Recorded by a coordinator of the sale (the office too); a solar work order is approved only with this and the KSEB feasibility date.';

create index idx_work_orders_coordinator on work_orders(coordinator_id);
create index idx_work_orders_status on work_orders(status);
create index idx_work_orders_order_date on work_orders(order_date);
create index idx_work_orders_consumer_number on work_orders(consumer_number);
create index idx_work_orders_created_at on work_orders (created_at desc);

-- ============ PROJECTS ============
create table projects (
  id uuid primary key default uuid_generate_v4(),
  work_order_id uuid not null unique references work_orders(id) on delete cascade,
  -- DEPRECATED copy of the work order's first coordinator (forced equal by
  -- trigger; dropped in the contract release).
  coordinator_id uuid not null references profiles(id) on delete restrict,
  current_stage project_stage not null default 'kseb_portal_registration',
  -- When it entered current_stage (restamped by trigger; "days in stage").
  stage_entered_at timestamptz not null default now(),
  is_completed boolean not null default false,
  started_at timestamptz not null default now(),
  completed_at timestamptz,               -- commissioning; stops the feasibility clock

  -- KSEB feasibility date: the clock's column (deadline = date + 30 days),
  -- kept equal to work_orders.feasibility_date by trigger.
  feasibility_date date,

  -- The plant's equipment; both are required to commission a solar plant.
  panel_brand text
    constraint projects_panel_brand_valid
    check (panel_brand is null
           or (panel_brand = btrim(panel_brand) and char_length(panel_brand) between 1 and 80)),
  inverter_brand text
    constraint projects_inverter_brand_valid
    check (inverter_brand is null
           or (inverter_brand = btrim(inverter_brand) and char_length(inverter_brand) between 1 and 80)),

  -- The equipment in detail (2026-12-21), all optional: the system type,
  -- the panel model or wattage and count, the inverter model or capacity, and
  -- the battery (whether there is one, and its brand, model, capacity, count).
  system_type text
    constraint projects_system_type_valid
    check (system_type is null or system_type in ('on_grid', 'off_grid', 'hybrid')),
  panel_model text
    constraint projects_panel_model_valid
    check (panel_model is null
           or (panel_model = btrim(panel_model) and char_length(panel_model) between 1 and 100)),
  panel_count integer
    constraint projects_panel_count_valid
    check (panel_count is null or panel_count between 1 and 10000),
  inverter_model text
    constraint projects_inverter_model_valid
    check (inverter_model is null
           or (inverter_model = btrim(inverter_model) and char_length(inverter_model) between 1 and 100)),
  has_battery boolean,
  battery_brand text
    constraint projects_battery_brand_valid
    check (battery_brand is null
           or (battery_brand = btrim(battery_brand) and char_length(battery_brand) between 1 and 80)),
  battery_model text
    constraint projects_battery_model_valid
    check (battery_model is null
           or (battery_model = btrim(battery_model) and char_length(battery_model) between 1 and 100)),
  battery_capacity text
    constraint projects_battery_capacity_valid
    check (battery_capacity is null
           or (battery_capacity = btrim(battery_capacity) and char_length(battery_capacity) between 1 and 50)),
  battery_count integer
    constraint projects_battery_count_valid
    check (battery_count is null or battery_count between 1 and 1000),

  -- Invoices & certificates handed to the customer (after commissioning and
  -- full payment). Who marked it is stamped from the session.
  documents_handed_over_on date,
  documents_handed_over_by uuid references profiles(id) on delete set null,
  documents_note text
    constraint projects_documents_note_length
    check (documents_note is null or char_length(documents_note) <= 500),
  -- Plants commissioned and paid up before the handover was tracked
  -- (2026-12-17): handed over, with no day and nobody recorded.
  documents_handed_over_before_tracking boolean not null default false,

  -- DEPRECATED (dropped in the contract release): the single per-project
  -- incentive of the previous build. Incentives now live per person in
  -- coordinator_incentives; a TEMPORARY trigger carries legacy writes over.
  coordinator_incentive numeric(12,2)
    constraint projects_incentive_non_negative
    check (coordinator_incentive is null or coordinator_incentive >= 0),
  incentive_paid_on date,

  -- Cancelled / refunded (office only, by RLS; reversible). NULL = live.
  cancellation project_cancellation,
  cancelled_on date,                      -- IST date; stops the feasibility clock
  cancelled_by uuid references profiles(id) on delete set null,
  cancellation_remarks text,              -- kept after reinstating

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- A paid date without an amount is meaningless.
  constraint projects_incentive_paid_needs_amount
    check (incentive_paid_on is null or coordinator_incentive is not null),
  constraint projects_cancelled_on_needs_cancellation
    check (cancelled_on is null or cancellation is not null),
  -- A cancelled project with a running clock must say when it stopped.
  constraint projects_cancellation_stops_clock
    check (cancellation is null or cancelled_on is not null or feasibility_date is null),
  constraint projects_cancellation_remarks_length
    check (cancellation_remarks is null or char_length(cancellation_remarks) <= 2000),
  -- No battery: none of its details.
  constraint projects_battery_details
    check (has_battery is distinct from false
           or (battery_brand is null and battery_model is null
               and battery_capacity is null and battery_count is null))
);
create index idx_projects_coordinator on projects(coordinator_id);
create index idx_projects_stage on projects(current_stage);
create index idx_projects_created_at on projects (created_at desc);
create index idx_projects_feasibility_date
  on projects (feasibility_date)
  where feasibility_date is not null;
create index idx_projects_cancellation
  on projects (cancellation) where cancellation is not null;
comment on column projects.stage_entered_at is
  'When the project entered its current stage (restamped by trigger whenever current_stage changes, and when a project is reinstated or un-commissioned).';
comment on column projects.panel_brand is
  'The plant''s solar panel brand. A solar plant is commissioned with both brands on record (guard_project_commissioning).';
comment on column projects.inverter_brand is
  'The plant''s inverter brand. A solar plant is commissioned with both brands on record (guard_project_commissioning).';
comment on column projects.documents_handed_over_on is
  'The day every invoice and certificate was handed to the customer (after commissioning and full payment).';
comment on column projects.documents_handed_over_by is
  'Who marked the documents handed over (stamped from the session by stamp_project_documents).';
comment on column projects.documents_handed_over_before_tracking is
  'Handed over before the app tracked handovers: set once (2026-12-17) on every plant commissioned and fully paid before then (and not settled since), with no day and nobody recorded. A recorded day clears it (stamp_project_documents); the office undoes it where the documents were not handed over.';

-- ============ PROJECT MILESTONES (Kanban) ============
create table project_milestones (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid not null references projects(id) on delete cascade,
  stage project_stage not null,
  sort_order int not null,
  status milestone_status not null default 'pending',
  notes text,
  completed_at timestamptz,
  -- The day the step was really done (IST); never in the future.
  completed_on date,
  -- Who last changed the step and when (stamped from the session).
  updated_at timestamptz,
  updated_by uuid references profiles(id) on delete set null,
  unique (project_id, stage),
  constraint project_milestones_done_on_needs_completed
    check (completed_on is null or status = 'completed')
);
create index idx_milestones_project on project_milestones(project_id);
comment on column project_milestones.completed_on is
  'The day the step was really done (IST), as the person recording it says; never in the future. NULL while the step is open, and for a completed step whose day was never recorded.';
comment on column project_milestones.updated_at is
  'When the step was last changed by a signed-in person (stamped by stamp_milestone_update); NULL until then.';
comment on column project_milestones.updated_by is
  'Who last changed the step (stamped from the session by stamp_milestone_update).';

-- Auto-seed the project's milestones when it is created: the eight stages of
-- a solar plant, or the single Handover step of a custom plan. Mirrored by
-- stagesFor() in lib/domain/plan.ts.
create or replace function public.seed_project_milestones()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select w.plan_type from work_orders w where w.id = new.work_order_id) = 'custom' then
    -- No KSEB process: one Handover step.
    insert into project_milestones (project_id, stage, sort_order)
    values (new.id, 'plant_commissioning', 8);
  else
    insert into project_milestones (project_id, stage, sort_order) values
      (new.id, 'kseb_portal_registration', 1),
      (new.id, 'material_dispatch', 2),
      (new.id, 'structure_fabrication', 3),
      (new.id, 'panel_installation', 4),
      (new.id, 'wcr_submitted', 5),
      (new.id, 'meter_installation', 6),
      (new.id, 'kseb_inspection_meter', 7),
      (new.id, 'plant_commissioning', 8);
  end if;
  return new;
end;
$$;
create trigger on_project_created
  after insert on projects
  for each row execute function seed_project_milestones();

-- ============ SHARED COORDINATORS (sale team + private incentives) ============
-- work_order_coordinators is the single source of truth for who shares a sale;
-- a project's coordinators are its work order's. work_orders.coordinator_id is
-- the FIRST coordinator (lowest sort_order), kept by trigger.
-- Each person's incentive lives in coordinator_incentives (one row per
-- membership, opened and closed by trigger; the office edits the agreed amount,
-- and what is paid out of it is recorded in dated instalments in
-- coordinator_incentive_payments) and is private: office all, a coordinator
-- their own row.

-- Most people who can share one sale (a typo guard). Mirrored as
-- MAX_SALE_COORDINATORS in lib/domain/coordinators.ts; a test pins the two.
create or replace function max_sale_coordinators()
returns integer language sql immutable as $$
  select 5;
$$;

create table work_order_coordinators (
  work_order_id  uuid not null references work_orders(id) on delete cascade,
  coordinator_id uuid not null references profiles(id) on delete restrict,
  -- Display order ("Ravi + Abhijith"); the lowest is the first coordinator,
  -- mirrored to work_orders.coordinator_id.
  sort_order smallint not null
    constraint work_order_coordinators_sort_order_positive check (sort_order >= 1),
  added_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (work_order_id, coordinator_id)
);
create index idx_woc_coordinator
  on work_order_coordinators (coordinator_id, work_order_id);

-- One row per membership (opened by trigger, removed with it). NO direct FK to
-- work_orders or profiles on purpose: either would make this table a PostgREST
-- junction and the existing embeds ambiguous.
create table coordinator_incentives (
  work_order_id  uuid not null,
  coordinator_id uuid not null,
  amount numeric(12,2)
    constraint coordinator_incentives_amount_non_negative check (amount is null or amount >= 0),
  paid_on date,
  updated_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (work_order_id, coordinator_id),
  constraint coordinator_incentives_member_fkey
    foreign key (work_order_id, coordinator_id)
    references work_order_coordinators (work_order_id, coordinator_id)
    on delete cascade,
  constraint coordinator_incentives_paid_needs_amount
    check (paid_on is null or amount is not null)
);
create index idx_coordinator_incentives_coordinator
  on coordinator_incentives (coordinator_id)
  where amount is not null;

-- Writes only through SECURITY DEFINER code (triggers, set_work_order_coordinators,
-- import_projects). The office edits an incentive's agreed amount (and, for the
-- previous build, its paid date — derived from the instalments since 2026-11-04).
revoke insert, update, delete on work_order_coordinators from anon, authenticated;
revoke insert, update, delete on coordinator_incentives from anon, authenticated;
grant select on work_order_coordinators, coordinator_incentives to authenticated;
grant update (amount, paid_on) on coordinator_incentives to authenticated;
grant select, insert, update, delete
  on work_order_coordinators, coordinator_incentives to service_role;

-- ---- Incentive instalments ------------------------------------------------
-- coordinator_incentives.amount is the AGREED incentive; what is paid out of it
-- is recorded here in dated instalments (paid = Σ instalments, pending = amount
-- − paid). coordinator_incentives.paid_on is DERIVED from them by trigger.
-- One row per dated payment against a coordinator's incentive. The composite
-- foreign key (no direct one to work_orders) keeps PostgREST embeds from
-- projects / work_order_coordinators unambiguous; name the key in an embed.
create table coordinator_incentive_payments (
  id uuid primary key default gen_random_uuid(),
  work_order_id  uuid not null,
  coordinator_id uuid not null,
  amount numeric(12,2) not null
    constraint coordinator_incentive_payments_amount_positive check (amount > 0),
  paid_on date not null,
  note text,
  recorded_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The submission that recorded it (made by the browser when the form opens):
  -- one instalment per submission, so a double tap or a retry after a lost
  -- response records it once. NULL when recorded without one.
  request_id uuid,
  constraint coordinator_incentive_payments_incentive_fkey
    foreign key (work_order_id, coordinator_id)
    references coordinator_incentives (work_order_id, coordinator_id)
    on delete cascade
);
create index idx_incentive_payments_incentive
  on coordinator_incentive_payments (work_order_id, coordinator_id, paid_on);
create unique index uniq_incentive_payments_request_id
  on coordinator_incentive_payments (request_id)
  where request_id is not null;
comment on column coordinator_incentive_payments.request_id is
  'The submission that recorded the instalment (made by the browser when the form opens): one row per submission. NULL for instalments recorded without one.';

alter table coordinator_incentive_payments enable row level security;

-- The office records, corrects and removes instalments; a coordinator reads
-- their own. Column grants: who recorded it, when, and which incentive it
-- belongs to are never client-writable; the request id is set on insert only.
revoke all on coordinator_incentive_payments from anon, authenticated;
grant select on coordinator_incentive_payments to authenticated;
grant insert (work_order_id, coordinator_id, amount, paid_on, note, request_id)
  on coordinator_incentive_payments to authenticated;
grant update (amount, paid_on, note) on coordinator_incentive_payments to authenticated;
grant delete on coordinator_incentive_payments to authenticated;
grant select, insert, update, delete
  on coordinator_incentive_payments to service_role;

-- Σ instalments, and the date an incentive was settled in full. Internal
-- (triggers only). Instalments never exceed the amount, so "settled" means
-- Σ = amount, and the instalment that settles it is the latest by date.
create or replace function incentive_paid(p_work_order_id uuid, p_coordinator_id uuid)
returns numeric language sql stable set search_path = public as $$
  select coalesce(sum(p.amount), 0)
  from coordinator_incentive_payments p
  where p.work_order_id = p_work_order_id and p.coordinator_id = p_coordinator_id;
$$;
revoke execute on function incentive_paid(uuid, uuid) from public, anon, authenticated;
grant execute on function incentive_paid(uuid, uuid) to service_role;

create or replace function incentive_paid_date(
  p_work_order_id uuid, p_coordinator_id uuid, p_amount numeric
)
returns date language sql stable set search_path = public as $$
  select case when p_amount > 0 and sum(p.amount) >= p_amount then max(p.paid_on) end
  from coordinator_incentive_payments p
  where p.work_order_id = p_work_order_id and p.coordinator_id = p_coordinator_id;
$$;
revoke execute on function incentive_paid_date(uuid, uuid, numeric) from public, anon, authenticated;
grant execute on function incentive_paid_date(uuid, uuid, numeric) to service_role;

-- Membership helpers. SECURITY DEFINER: they read work_order_coordinators
-- without its RLS, so policies call them without recursing. Set-returning, so
-- a policy uses them as `x in (select f())` — one hashed subplan per statement.
-- Default EXECUTE (like is_admin()): policies are evaluated for anon too, where
-- they return nothing.
create or replace function my_work_order_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
  select work_order_id from work_order_coordinators where coordinator_id = auth.uid();
$$;

create or replace function my_project_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
  select p.id
  from projects p
  join work_order_coordinators c on c.work_order_id = p.work_order_id
  where c.coordinator_id = auth.uid();
$$;

-- People the caller shares at least one sale with (not the caller).
create or replace function my_partner_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
  select distinct theirs.coordinator_id
  from work_order_coordinators mine
  join work_order_coordinators theirs on theirs.work_order_id = mine.work_order_id
  where mine.coordinator_id = auth.uid()
    and theirs.coordinator_id <> auth.uid();
$$;

-- The first coordinator of a work order (internal: triggers and RPCs).
create or replace function first_coordinator(p_work_order_id uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coordinator_id
  from work_order_coordinators
  where work_order_id = p_work_order_id
  order by sort_order, created_at, coordinator_id
  limit 1;
$$;
revoke execute on function first_coordinator(uuid) from public, anon, authenticated;
grant execute on function first_coordinator(uuid) to service_role;

comment on column coordinator_incentives.amount is
  'The agreed incentive. What has been paid out of it is coordinator_incentive_payments.';
comment on column coordinator_incentives.paid_on is
  'DERIVED by trigger from coordinator_incentive_payments: the date the incentive was settled in full, NULL while any of it is unpaid.';

-- ============ SERVICE-ONLY PLANTS ============
-- Plants BSS services but did not install (or installed before the app): the
-- site of their service tickets, as a BSS project is for its own. A client
-- name plus a consumer number or a phone; one plant per consumer number;
-- never the consumer number of a live BSS project (guard_service_plant()).
-- The office and supervisors read, record and edit them; can_delete() deletes
-- one with no tickets (logged). Engineers see a plant only through their
-- tickets, coordinators never.
-- installer: 'BSS' for a plant BSS installed before the app, else the
-- installer's name (NULL when not known). Brands as on projects.
create table service_plants (
  id uuid primary key default gen_random_uuid(),
  client_name text not null,
  client_phone text,
  address text,
  location_url text,
  consumer_number text,
  kseb_section text,
  plant_capacity text,
  panel_brand text,
  inverter_brand text,
  installer text,
  installed_on date,
  notes text,
  -- The equipment in detail (2026-12-21), all optional: the system type,
  -- the panel model or wattage and count, the inverter model or capacity, and
  -- the battery (whether there is one, and its brand, model, capacity, count).
  system_type text
    constraint service_plants_system_type_valid
    check (system_type is null or system_type in ('on_grid', 'off_grid', 'hybrid')),
  panel_model text
    constraint service_plants_panel_model_valid
    check (panel_model is null
           or (panel_model = btrim(panel_model) and char_length(panel_model) between 1 and 100)),
  panel_count integer
    constraint service_plants_panel_count_valid
    check (panel_count is null or panel_count between 1 and 10000),
  inverter_model text
    constraint service_plants_inverter_model_valid
    check (inverter_model is null
           or (inverter_model = btrim(inverter_model) and char_length(inverter_model) between 1 and 100)),
  has_battery boolean,
  battery_brand text
    constraint service_plants_battery_brand_valid
    check (battery_brand is null
           or (battery_brand = btrim(battery_brand) and char_length(battery_brand) between 1 and 80)),
  battery_model text
    constraint service_plants_battery_model_valid
    check (battery_model is null
           or (battery_model = btrim(battery_model) and char_length(battery_model) between 1 and 100)),
  battery_capacity text
    constraint service_plants_battery_capacity_valid
    check (battery_capacity is null
           or (battery_capacity = btrim(battery_capacity) and char_length(battery_capacity) between 1 and 50)),
  battery_count integer
    constraint service_plants_battery_count_valid
    check (battery_count is null or battery_count between 1 and 1000),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_plants_client_name_valid
    check (client_name = btrim(client_name) and char_length(client_name) between 1 and 200),
  -- Someone to find it by: a consumer number or a phone.
  constraint service_plants_reachable
    check (consumer_key(consumer_number) is not null
           or digits_only(client_phone) is not null),
  constraint service_plants_client_phone_length
    check (client_phone is null or char_length(client_phone) <= 100),
  constraint service_plants_address_length
    check (address is null or char_length(address) <= 1000),
  constraint service_plants_location_url_https
    check (location_url is null
           or (location_url ~ '^https://[^[:space:]]+$' and char_length(location_url) <= 2000)),
  constraint service_plants_consumer_number_length
    check (consumer_number is null or char_length(consumer_number) <= 50),
  -- One connection, one number: no list ("…941, …942") and no sheet's
  -- trailing commas, so its key is the number itself.
  constraint service_plants_one_consumer_number
    check (consumer_number is null or consumer_number !~ '[,;&|\r\n]'),
  constraint service_plants_kseb_section_length
    check (kseb_section is null or char_length(kseb_section) <= 100),
  constraint service_plants_plant_capacity_length
    check (plant_capacity is null or char_length(plant_capacity) <= 100),
  constraint service_plants_panel_brand_valid
    check (panel_brand is null
           or (panel_brand = btrim(panel_brand) and char_length(panel_brand) between 1 and 80)),
  constraint service_plants_inverter_brand_valid
    check (inverter_brand is null
           or (inverter_brand = btrim(inverter_brand) and char_length(inverter_brand) between 1 and 80)),
  constraint service_plants_installer_valid
    check (installer is null
           or (installer = btrim(installer) and char_length(installer) between 1 and 200)),
  constraint service_plants_notes_length
    check (notes is null or char_length(notes) <= 1000),
  constraint service_plants_battery_details
    check (has_battery is distinct from false
           or (battery_brand is null and battery_model is null
               and battery_capacity is null and battery_count is null))
);
comment on table service_plants is
  'Plants BSS services but did not install (or installed before the app): the site of their service tickets. The office and supervisors record and edit them; can_delete() deletes one with no tickets.';
comment on column service_plants.installer is
  'Who installed the plant: ''BSS'' for a plant BSS installed before the app, else the installer''s name; NULL when not known.';
comment on column service_plants.location_url is
  'An optional Google Maps link to the site (https only).';

-- One plant per consumer number, whatever spaces or dashes it was typed with.
create unique index uniq_service_plants_consumer_key
  on service_plants (consumer_key(consumer_number))
  where consumer_key(consumer_number) is not null;
revoke all on service_plants from anon;

-- ============ SERVICE TICKETS (BSS Service Sheet) ============
create table service_tickets (
  id uuid primary key default uuid_generate_v4(),
  -- The site: a BSS project, or a service-only plant (service_plant_id, at
  -- the end) — never both; an old ticket, or one whose project was deleted,
  -- may have neither.
  project_id uuid references projects(id) on delete set null,
  ticket_no text unique,                       -- human-friendly ref for PDF
  ticket_type ticket_type not null default 'routine_6m',
  status ticket_status not null default 'open',
  assigned_to uuid references profiles(id) on delete set null, -- a service engineer
  scheduled_date date,
  service_date date,

  -- System Details
  sys_capacity text,
  sys_loading_capacity text,
  sys_make text,
  sys_model text,
  sys_serial_no text,

  -- Battery Details
  bat_capacity_ah text,
  bat_make text,
  bat_model text,
  bat_qty int,
  bat_bank_nos int,

  -- SPV Details
  spv_module_capacity text,
  spv_make text,
  spv_voc text,
  spv_total_nos int,
  spv_total_watts numeric(12,2),
  spv_no_of_strings int,

  -- Post-Service Status (variable arrays as JSONB)
  -- spv_strings: [{ "string": 1, "voltage": "", "ampere": "" }, ... up to 5]
  spv_string_readings jsonb default '[]'::jsonb,
  -- mppt: [{ "mppt": 1, "in_volt":"", "out_volt":"", "in_ampere":"", "out_ampere":"" }, {mppt:2,...}]
  mppt_readings jsonb default '[]'::jsonb,
  battery_voltage text,
  charging_current text,
  battery_water_level text,

  -- Resolution
  nature_of_complaint text,
  defects_found text,
  action_taken text,

  -- Financials
  service_charge numeric(12,2) default 0,
  cost_of_spares numeric(12,2) default 0,
  amc_charge numeric(12,2) default 0,
  total numeric(12,2) default 0,

  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,                       -- completed / cancelled (by trigger)
  -- A service-only plant's ticket (2026-12-18; listed last so its column
  -- comment follows closed_at's, as in the migrations).
  service_plant_id uuid references service_plants(id) on delete restrict,

  -- A coordinator's ticket is a REQUEST until a supervisor or the office lets
  -- it through (2026-12-26): see guard_ticket_approval().
  approval ticket_approval not null default 'approved',
  approval_by uuid references profiles(id) on delete set null,
  approval_at timestamptz,
  rejection_reason text,
  request_id uuid,

  constraint service_tickets_one_site
    check (project_id is null or service_plant_id is null),
  -- A request that is waiting or was rejected is nobody's job, whoever writes
  -- the row: no engineer, no visit date, no progress, no plant BSS did not
  -- install. So an engineer (who reads only what is assigned to them) never
  -- sees one, and a status count of scheduled / in progress / completed never
  -- holds one.
  constraint service_tickets_approval_state check (
    case approval
      when 'approved' then rejection_reason is null
      when 'pending' then status = 'open' and assigned_to is null
        and scheduled_date is null and service_plant_id is null
        and approval_at is null and rejection_reason is null
      when 'rejected' then status = 'cancelled' and assigned_to is null
        and scheduled_date is null and service_plant_id is null
        and rejection_reason is not null
        and char_length(btrim(rejection_reason)) between 1 and 500
    end
  )
);
comment on column service_tickets.closed_at is
  'When the ticket was completed or cancelled (stamped by guard_service_ticket); NULL while it is open.';
comment on column service_tickets.service_plant_id is
  'The service-only plant the ticket is for (a ticket is for a BSS project or a plant, never both). Set and changed by the service desk only.';
comment on column service_tickets.approval is
  'pending: a coordinator''s request waiting for a supervisor or the office; approved: a service job (every ticket raised by the desk, and every ticket from before 2026-12-26); rejected: a request turned down, kept with its reason (status cancelled). Changed only by approve_ticket_request() and reject_ticket_request().';
comment on column service_tickets.approval_by is
  'Who approved or rejected the request; NULL while it waits, and for a ticket that never needed approval.';
comment on column service_tickets.approval_at is
  'When the request was approved or rejected; NULL while it waits, and for a ticket that never needed approval.';
comment on column service_tickets.rejection_reason is
  'Why the request was rejected (1 to 500 characters), as the coordinator reads it; NULL otherwise.';
comment on column service_tickets.request_id is
  'The submission that raised the request (made by the browser when the form opens): one ticket per submission. NULL for tickets raised without one.';
create index idx_tickets_project on service_tickets(project_id);
create index idx_tickets_service_plant
  on service_tickets (service_plant_id)
  where service_plant_id is not null;
create index idx_tickets_status on service_tickets(status);
create index idx_tickets_type on service_tickets(ticket_type);
create index idx_tickets_created_at on service_tickets (created_at desc);
create index idx_tickets_assigned_to
  on service_tickets (assigned_to)
  where assigned_to is not null;
create index idx_tickets_waiting on service_tickets (created_at)
  where approval = 'pending';
create index idx_tickets_rejected_by_raiser on service_tickets (created_by)
  where approval = 'rejected';
create unique index uniq_tickets_request_id on service_tickets (request_id)
  where request_id is not null;

-- ============ PAYMENTS LEDGER ============
-- Every collection after the booking advance, in any number of stages, keyed to
-- the work order (the money's natural anchor: it exists before approval and
-- survives a project being rebuilt).
--   net received = work_orders.advance_amount + Σ contract − Σ refund
--   balance due  = total_cost − net received − Σ write_off
create table payments (
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references work_orders(id) on delete cascade,
  amount numeric(12,2) not null
    constraint payments_amount_positive check (amount > 0),
  paid_on date not null,
  method payment_method not null default 'bank_transfer',
  purpose payment_purpose not null default 'contract',
  reference text,
  notes text,
  -- kseb_fees only: false = the customer paid the fee through BSS, true = the
  -- BSS office paid KSEB for the customer.
  paid_by_office boolean not null default false,
  recorded_by uuid references profiles(id) on delete set null,
  -- Which of the old fixed work-order slots (1 = first, 2 = second payment,
  -- dropped 2026-10) this row was carried over from; NULL for every payment
  -- recorded in the ledger itself.
  legacy_slot smallint
    constraint payments_legacy_slot_valid check (legacy_slot in (1, 2)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The submission that recorded the entry (made by the browser when the form
  -- opens): one row per submission, so a double tap or a retry after a lost
  -- response records it once. NULL for imports, backfills and entries
  -- recorded before 2026-12-19.
  request_id uuid,
  constraint payments_paid_by_office_only_kseb
    check (paid_by_office = false or purpose = 'kseb_fees'),
  -- A write-off without its reason is not recordable.
  constraint payments_write_off_needs_reason
    check (purpose <> 'write_off' or nullif(btrim(notes), '') is not null)
);
create index idx_payments_work_order on payments (work_order_id, paid_on);
create unique index uniq_payments_legacy_slot
  on payments (work_order_id, legacy_slot)
  where legacy_slot is not null;
create unique index uniq_payments_request_id
  on payments (request_id)
  where request_id is not null;
comment on column payments.request_id is
  'The submission that recorded the entry (made by the browser when the form opens): one row per submission. NULL for entries recorded without one (imports, backfills, the build before 2026-12-19).';
comment on column payments.paid_by_office is
  'kseb_fees only: false = the customer paid the fee through BSS, true = the BSS office paid KSEB for the customer.';

-- ============ NOTIFICATIONS (in-app inbox) ============
-- Rows are written ONLY by trusted server code (service role, through
-- insert_notifications()): there is no INSERT/UPDATE policy or grant, so a
-- signed-in user cannot forge a notification for anyone, themselves included.
-- A user reads and clears their own inbox and marks it read through
-- mark_notifications_read().
create table notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references profiles(id) on delete cascade,
  type text not null,
  title text not null,
  body text,
  link text,
  dedupe_key text,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  -- In-app paths only. Browsers treat "//host", "/\host" and paths carrying
  -- control characters ("/\t/host") as off-site, so the second character may be
  -- neither "/" nor "\" and no control character may appear anywhere.
  constraint notifications_link_internal
    check (link is null or (link ~ '^/([^/\\]|$)' and link !~ '[[:cntrl:]]')),
  constraint notifications_title_present check (length(btrim(title)) > 0)
);
create index idx_notifications_recipient_created
  on notifications (recipient_id, created_at desc);
create index idx_notifications_unread
  on notifications (recipient_id)
  where read_at is null;
-- One row per keyed alert in an inbox. NULL keys never collide, and the index
-- is the ON CONFLICT arbiter of insert_notifications().
create unique index uniq_notifications_dedupe
  on notifications (recipient_id, dedupe_key);

revoke insert, update on notifications from anon, authenticated;
grant select, delete on notifications to authenticated;
grant select, insert, update, delete on notifications to service_role;

-- Which keyed alerts (dedupe_key) each user has been sent, so the daily cron
-- may run every day without notifying twice. Kept apart from the inbox, which
-- the user may clear: a key a user could delete is a key the cron would send
-- again. Service role only — RLS on with no policy, no grant to users.
create table notification_dedupe (
  recipient_id uuid not null references profiles(id) on delete cascade,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  primary key (recipient_id, dedupe_key)
);

revoke all on notification_dedupe from anon, authenticated;
grant select, insert, update, delete on notification_dedupe to service_role;

-- ============ WEB PUSH SUBSCRIPTIONS ============
-- One row per browser endpoint. A device follows whoever signed in on it last
-- (shared phones are common in the field); writes go through the RPCs below,
-- which accept only real push-service endpoints, at most 10 per user.
create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint push_endpoint_https check (endpoint like 'https://%'),
  constraint push_endpoint_length check (length(endpoint) <= 2048)
);
create index idx_push_subscriptions_user on push_subscriptions (user_id);

revoke insert, update on push_subscriptions from anon, authenticated;
grant select, delete on push_subscriptions to authenticated;
grant select, insert, update, delete on push_subscriptions to service_role;

-- ============ DELETION LOG ============
-- Every delete made by a signed-in user, with a full snapshot of the row, who
-- did it and when; cascaded children carry the same tx, so a sale and
-- everything that went with it read as one event: its project (with the ids of
-- the service tickets that were linked to it), milestones, ledger, the people
-- who shared it and their incentives. Wipe and reset scripts,
-- service-role clean-ups and SQL run by the owner (no auth.uid()) are not
-- logged. Rows are recovered with SQL from the snapshot; there is no restore
-- button. Deleters read it; nobody writes it through the API (the trigger is a
-- definer function, and the team page's service role logs the accounts it
-- deletes through the auth admin API).
create table deleted_records (
  id bigint generated always as identity primary key,
  -- work_orders | projects | project_milestones | payments | service_tickets
  -- | service_plants | work_order_coordinators | coordinator_incentives
  -- | coordinator_incentive_payments | profiles
  table_name text not null,
  -- The row's id; work_order_coordinators and coordinator_incentives (no id)
  -- as '<work_order_id>:<coordinator_id>'.
  record_id text not null,
  -- to_jsonb(old): everything needed to put the row back with SQL. A project's
  -- also lists the service tickets linked to it (service_ticket_ids).
  snapshot jsonb not null,
  deleted_by uuid references profiles(id) on delete set null,
  -- The actor's name when they deleted it (survives the actor's own deletion).
  deleted_by_name text,
  deleted_at timestamptz not null default now(),
  -- Groups a delete with its cascades (one transaction).
  tx bigint not null default txid_current()
);
create index idx_deleted_records_deleted_at on deleted_records (deleted_at desc);
create index idx_deleted_records_tx on deleted_records (tx);
comment on table deleted_records is
  'Every delete made by a signed-in user, with a full snapshot of the row (written by log_deletion()): work orders, projects (with service_ticket_ids, the tickets linked at the time), milestones, payments, service tickets, service-only plants, who shared a deleted sale, incentives, instalments and profiles. Rows of one delete share its tx. Restore with SQL from the snapshot (DEPLOY.md, "Restoring a deleted sale").';

revoke all on deleted_records from anon, authenticated;
revoke all on sequence deleted_records_id_seq from anon, authenticated;
grant select on deleted_records to authenticated;
grant all on deleted_records to service_role;

-- One row per deleted row, cascaded children included (auth.uid() is still the
-- caller's inside a cascade). Only for a signed-in user. The actor's profile
-- may be gone by the time this runs (deleted in the same statement): the row
-- is still logged, with their id and name left empty.
-- Who shared a sale is logged only when the sale goes with them: taking
-- someone off a sale that stays is an edit, not a delete. A project's service
-- tickets stay but lose their link (on delete set null), so its snapshot also
-- lists which were linked (service_ticket_ids); its trigger runs BEFORE the
-- delete for that reason, ahead of the SET NULL.
create or replace function log_deletion()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_old jsonb := to_jsonb(old);
  v_by uuid;
  v_name text;
begin
  if v_uid is not null
     and not (tg_table_name = 'work_order_coordinators' and exists (
       select 1 from work_orders w where w.id = (v_old ->> 'work_order_id')::uuid
     )) then
    if tg_table_name = 'projects' then
      v_old := v_old || jsonb_build_object('service_ticket_ids', coalesce(
        (select jsonb_agg(t.id order by t.id)
           from service_tickets t
          where t.project_id = (v_old ->> 'id')::uuid),
        '[]'::jsonb));
    end if;
    select p.id, p.full_name into v_by, v_name from profiles p where p.id = v_uid;
    insert into deleted_records (table_name, record_id, snapshot, deleted_by, deleted_by_name)
    values (
      tg_table_name,
      case
        when tg_table_name in ('coordinator_incentives', 'work_order_coordinators')
          then (v_old ->> 'work_order_id') || ':' || (v_old ->> 'coordinator_id')
        else v_old ->> 'id'
      end,
      v_old,
      v_by,
      v_name
    );
  end if;
  -- A BEFORE trigger hands the row back: NULL would silently skip the delete.
  if tg_when = 'BEFORE' then
    return old;
  end if;
  return null;
end;
$$;
create trigger t_work_orders_log_delete after delete on work_orders
  for each row execute function log_deletion();
-- BEFORE, to read the project's tickets ahead of the SET NULL that unlinks
-- them. It fires for a project deleted with its sale too, and a delete that
-- fails takes its log row with it.
create trigger t_projects_log_delete before delete on projects
  for each row execute function log_deletion();
create trigger t_project_milestones_log_delete after delete on project_milestones
  for each row execute function log_deletion();
create trigger t_payments_log_delete after delete on payments
  for each row execute function log_deletion();
create trigger t_service_tickets_log_delete after delete on service_tickets
  for each row execute function log_deletion();
-- A plant with tickets cannot be deleted (service_tickets.service_plant_id is
-- ON DELETE RESTRICT).
create trigger t_service_plants_log_delete after delete on service_plants
  for each row execute function log_deletion();
-- An incentive row goes with its membership; one without an amount is noise.
create trigger t_coordinator_incentives_log_delete after delete on coordinator_incentives
  for each row when (old.amount is not null) execute function log_deletion();
-- Only with its sale (see log_deletion()).
create trigger t_work_order_coordinators_log_delete after delete on work_order_coordinators
  for each row execute function log_deletion();
create trigger t_coordinator_incentive_payments_log_delete
  after delete on coordinator_incentive_payments
  for each row execute function log_deletion();
create trigger t_profiles_log_delete after delete on profiles
  for each row execute function log_deletion();

-- ============ updated_at AUTO-TOUCH ============
create or replace function touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end; $$;
create trigger t_wo_updated before update on work_orders
  for each row execute function touch_updated_at();
create trigger t_proj_updated before update on projects
  for each row execute function touch_updated_at();
create trigger t_ticket_updated before update on service_tickets
  for each row execute function touch_updated_at();
create trigger t_service_plants_updated before update on service_plants
  for each row execute function touch_updated_at();
create trigger t_payment_updated before update on payments
  for each row execute function touch_updated_at();
create trigger t_cip_updated before update on coordinator_incentive_payments
  for each row execute function touch_updated_at();

-- ============ ROW LEVEL SECURITY ============
alter table profiles enable row level security;
alter table work_orders enable row level security;
alter table projects enable row level security;
alter table project_milestones enable row level security;
alter table service_tickets enable row level security;
alter table payments enable row level security;
alter table notifications enable row level security;
alter table notification_dedupe enable row level security;
alter table push_subscriptions enable row level security;
alter table work_order_coordinators enable row level security;
alter table coordinator_incentives enable row level security;
alter table deleted_records enable row level security;
alter table service_plants enable row level security;

-- PROFILES: user reads own; admin reads all; user updates own (never their
-- roles, only which held role they work in — see guard_profile_role, which
-- also leaves an Admin's roles to the Super Admin, so an Admin cannot demote
-- another Admin to delete them). DELETE: a deleter (can_delete()), never the
-- Super Admin's seat, never yourself, and an Admin deletes people who hold
-- field roles only (coordinators, engineers, supervisors — never another
-- Admin). The team page deletes through the auth admin API (service role),
-- where the app's teamDeleteAuthority applies the same rules.
create policy profiles_select_self on profiles for select using (id = auth.uid() or is_admin());
create policy profiles_update_self on profiles for update using (id = auth.uid()) with check (id = auth.uid());
create policy profiles_admin_insert on profiles for insert with check (is_admin());
create policy profiles_admin_update on profiles for update using (is_admin()) with check (is_admin());
create policy profiles_delete on profiles for delete using (
  can_delete()
  and not ('superadmin' = any (roles))
  and id <> auth.uid()
  and (is_superadmin() or roles <@ '{coordinator,service_engineer,supervisor}'::user_role[])
);
-- Partners (people who share a sale) see each other's profile row — name, role,
-- phone, created_at — nobody else's.
create policy profiles_select_partners on profiles for select using (
  id in (select my_partner_ids())
);
-- Supervisors assign tickets and coordinators see who services their
-- clients: both read the profile rows of everyone who HOLDS a role a ticket
-- may be assigned to — service engineer or supervisor (2026-12-24) — (name,
-- roles, phone), whatever role they are working in now; nobody else's.
create policy profiles_select_engineers on profiles for select using (
  roles && '{service_engineer,supervisor}'::user_role[]
  and (select current_user_role())::text in ('supervisor', 'coordinator')
);

-- WORK ORDERS: every coordinator of the sale (work_order_coordinators) reads and
-- edits it; admin all. Only a coordinator logs business for themselves, and only
-- as 'pending' (the office approves it); office staff may log it on anyone's
-- behalf; a service engineer cannot create one at all.
create policy wo_select on work_orders for select using (
  (select is_admin())
  -- Row-intrinsic on purpose: INSERT … RETURNING checks this policy before the
  -- AFTER INSERT trigger has added the creator's membership row.
  or coordinator_id = (select auth.uid())
  or id in (select my_work_order_ids())
);
create policy wo_insert on work_orders for insert
  with check (
    is_admin()
    or (
      coordinator_id = auth.uid()
      and current_user_role() = 'coordinator'
      and status = 'pending'
    )
  );
create policy wo_update on work_orders for update
  using ((select is_admin()) or id in (select my_work_order_ids()))
  with check ((select is_admin()) or id in (select my_work_order_ids()));
create policy wo_delete on work_orders for delete using (can_delete());

-- PROJECTS: every coordinator of the sale reads them (their own incentive lives
-- in coordinator_incentives, read-only); admin writes (only admin creates via
-- approval); a deleter (can_delete()) deletes.
create policy proj_select on projects for select using (
  (select is_admin()) or work_order_id in (select my_work_order_ids())
);
create policy proj_admin_insert on projects for insert with check (is_admin());
create policy proj_admin_update on projects for update
  using (is_admin()) with check (is_admin());
create policy proj_delete on projects for delete using (can_delete());

-- MILESTONES: visible to the project's coordinators + admin; admin writes
create policy ms_select on project_milestones for select using (
  (select is_admin()) or project_id in (select my_project_ids())
);
create policy ms_admin_write on project_milestones for all using (is_admin());

-- SERVICE TICKETS: admin all; a supervisor reads, raises and edits every
-- ticket (never deletes); the assigned engineer reads theirs while working as
-- an engineer and may move its status (guard_service_ticket limits WHAT they
-- change); a coordinator reads tickets on their projects (every coordinator of
-- the sale) and raises one for a client of theirs — own project, own name,
-- open, unassigned (the request carries only the project, the type and the
-- complaint, and waits for approval: guard_ticket_approval). Someone who is a coordinator and an engineer does not see, as a
-- coordinator, their engineer jobs on other coordinators' clients.
create policy ticket_select on service_tickets for select using (
  (select can_manage_tickets())
  or (assigned_to = (select auth.uid()) and (select is_service_engineer()))
  or project_id in (select my_project_ids())
);
create policy ticket_admin_write on service_tickets for all using (is_admin());
create policy ticket_engineer_update on service_tickets for update
  using (assigned_to = auth.uid() and is_service_engineer())
  with check (assigned_to = auth.uid() and is_service_engineer());
create policy ticket_manager_insert on service_tickets for insert
  with check ((select can_manage_tickets()));
create policy ticket_manager_update on service_tickets for update
  using ((select can_manage_tickets()))
  with check ((select can_manage_tickets()));
create policy ticket_coordinator_insert on service_tickets for insert
  with check (
    (select current_user_role())::text = 'coordinator'
    and project_id in (select my_project_ids())
    and created_by = (select auth.uid())
    and assigned_to is null
    and status = 'open'
  );

-- SERVICE-ONLY PLANTS: the office and supervisors (the service desk) read,
-- record and edit them; deleting is the one delete switch's. Engineers read a
-- plant only through their tickets (definer views and RPCs), coordinators
-- never.
create policy service_plants_select on service_plants for select
  using ((select can_manage_tickets()));
create policy service_plants_insert on service_plants for insert
  with check ((select can_manage_tickets()));
create policy service_plants_update on service_plants for update
  using ((select can_manage_tickets()))
  with check ((select can_manage_tickets()));
create policy service_plants_delete on service_plants for delete
  using ((select can_delete()));

-- PAYMENTS: the office records and corrects; a deleter (can_delete()) deletes;
-- a coordinator reads the payments on their work orders (every coordinator of
-- the sale).
create policy payment_select on payments for select using (
  (select is_admin()) or work_order_id in (select my_work_order_ids())
);
create policy payment_admin_insert on payments for insert with check (is_admin());
create policy payment_admin_update on payments for update
  using (is_admin()) with check (is_admin());
create policy payment_delete on payments for delete using (can_delete());

-- SALE TEAMS AND INCENTIVES: a sale's team is visible to its members; an
-- incentive only to the office and the person it belongs to (RLS cannot hide
-- columns, which is why it is a table of its own). No INSERT/DELETE policy and
-- no grant: rows come and go with the membership, by trigger. The office may
-- UPDATE amount and paid_on (column grant).
create policy woc_select on work_order_coordinators for select using (
  (select is_admin()) or work_order_id in (select my_work_order_ids())
);
create policy ci_select on coordinator_incentives for select using (
  (select is_admin()) or coordinator_id = (select auth.uid())
);
create policy ci_admin_update on coordinator_incentives for update
  using ((select is_admin())) with check ((select is_admin()));

-- INCENTIVE INSTALMENTS: the office records, corrects and removes them; a
-- coordinator reads their own (never anyone else's).
create policy cip_select on coordinator_incentive_payments for select using (
  (select is_admin()) or coordinator_id = (select auth.uid())
);
create policy cip_admin_insert on coordinator_incentive_payments
  for insert with check ((select is_admin()));
create policy cip_admin_update on coordinator_incentive_payments
  for update using ((select is_admin())) with check ((select is_admin()));
create policy cip_admin_delete on coordinator_incentive_payments
  for delete using ((select is_admin()));

-- NOTIFICATIONS / PUSH: own rows only; no INSERT/UPDATE policies (see above).
create policy notification_select_own on notifications for select
  using (recipient_id = auth.uid());
create policy notification_delete_own on notifications for delete
  using (recipient_id = auth.uid());
create policy push_select_own on push_subscriptions for select
  using (user_id = auth.uid());
create policy push_delete_own on push_subscriptions for delete
  using (user_id = auth.uid());

-- DELETION LOG: deleters read it; no write policy (see the table).
create policy deleted_records_select on deleted_records for select using (can_delete());

-- ============ SECURITY & DATA-INTEGRITY GUARDS ============
-- Guards allow server-side contexts (service-role key / superuser: auth.uid()
-- is NULL) and admins; only a logged-in NON-admin is restricted.

-- Who may change a person's roles. `roles` are the roles a person HOLDS; `role`
-- is the one they work in now.
-- 1. Tidy, in every context: writing `role` alone, to a role the person does
--    not hold, makes them that role only (SQL, fixtures and the previous build
--    write `role` only); roles are kept once each, in rank order; and when the
--    role worked in is taken away, the first role left becomes it.
-- 2. Signed in: moving between the roles you hold is yours alone (switch_role()).
--    Anything else is the office's: only an admin changes roles (blocks
--    privilege escalation); the SuperAdmin role is IMMUTABLE from the
--    application — no signed-in user, not even the SuperAdmin, can grant or
--    revoke it; only a server-side context (service-role / migration
--    superuser, auth.uid() IS NULL) can, which is the deliberate provisioning
--    path (production-bootstrap.sql). Only the Super Admin changes an Admin's
--    roles: otherwise an Admin could demote another Admin and then delete them,
--    or change their sign-in. Nobody changes their own roles either (the app
--    refuses it too): an Admin is caught by that rule, the Super Admin by the
--    seat rule, everyone else by the first check.
-- 3. Two integrity rules apply in EVERY context, the service role included,
--    whenever the roles held change (never on a switch): nobody loses their
--    last role that can own a sale while they own or share one, and someone
--    holding open tickets keeps a role that may hold them (service engineer
--    or supervisor) until they are handed over. Adding a role
--    is fine: a coordinator with sales may also be an engineer or a supervisor.
create or replace function guard_profile_role()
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
create trigger t_profiles_guard_role before insert or update on profiles
  for each row execute function guard_profile_role();

-- The signed-in person works in another role they hold. 42501 when they do
-- not hold it — signed out, never held, or taken away by the office a moment
-- before (the UPDATE re-reads the row it waited for, so that race matches
-- nothing and is refused rather than reported as done).
create or replace function switch_role(p_role user_role)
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
revoke execute on function switch_role(user_role) from public, anon;
grant execute on function switch_role(user_role) to authenticated, service_role;

-- Office decisions on a work order. A signed-in non-admin may create one only
-- as 'pending' (an order inserted as 'approved' would skip approval and never
-- get its project — t_wo_create_project fires on UPDATE only), may never change
-- its status or owner, and may not change its advance (amount, method, date or
-- reference) or total cost once it has left 'pending' (they feed the money
-- received and the balance), nor its KSEB feasibility date once one is set (a
-- missing one may still be added). A date they give — new or changed — is
-- today or earlier (IST): it becomes the project's clock. In EVERY context the
-- plan is fixed once the work order has a project. (2026-12-23) The system
-- type follows the feasibility date's rule; only the office sets or changes
-- loan_handled_by; a non-loan sale's handler and a non-solar plan's system type
-- are cleared in every context (so the previous build's writes still save).
create or replace function public.guard_work_order_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.plan_type is distinct from old.plan_type
     and exists (select 1 from projects p where p.work_order_id = new.id) then
    raise exception 'The plan is fixed once the work order has a project'
      using errcode = '23514';
  end if;

  -- In every context: a sale that is not on a loan has no loan handler, and a
  -- plan that is not solar has no system type. Cleared, not refused, so a
  -- write that does not name them (the previous build) still saves.
  if new.financing_type is distinct from 'loan' then
    new.loan_handled_by := null;
  end if;
  if new.plan_type is distinct from 'solar' then
    new.system_type := null;
  end if;

  -- In every context: the survey day is never in the future, and a solar work
  -- order is approved only with its site survey date AND its KSEB feasibility
  -- date. (An order INSERTed as approved — the import, the seed, a restore —
  -- is not an approval.)
  if new.site_survey_on > ist_today()
     and (tg_op = 'INSERT' or new.site_survey_on is distinct from old.site_survey_on) then
    raise exception 'The site survey date cannot be in the future'
      using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and new.status = 'approved' and old.status is distinct from 'approved'
     and new.plan_type = 'solar'
     and (new.site_survey_on is null or new.feasibility_date is null) then
    raise exception 'Record % before approving this work order',
      case
        when new.site_survey_on is null and new.feasibility_date is null
          then 'the site survey date and the KSEB feasibility date'
        when new.site_survey_on is null then 'the site survey date'
        else 'the KSEB feasibility date'
      end
      using errcode = '23514';
  end if;

  if auth.uid() is not null and not public.is_admin() then
    if new.feasibility_date > ist_today()
       and (tg_op = 'INSERT' or new.feasibility_date is distinct from old.feasibility_date) then
      raise exception 'The KSEB feasibility date cannot be in the future'
        using errcode = '23514';
    end if;

    if tg_op = 'INSERT' then
      if new.status is distinct from 'pending' then
        raise exception 'A new work order starts as pending; only the office can approve or reject it'
          using errcode = '42501';
      end if;
      if new.loan_handled_by is not null then
        raise exception 'Only the office can choose who handles the loan'
          using errcode = '42501';
      end if;
      return new;
    end if;

    if new.status is distinct from old.status then
      raise exception 'Only an administrator can change a work order status'
        using errcode = '42501';
    end if;
    if new.coordinator_id is distinct from old.coordinator_id then
      raise exception 'Only an administrator can reassign a work order'
        using errcode = '42501';
    end if;
    if old.status <> 'pending'
       and (coalesce(new.advance_amount, 0) is distinct from coalesce(old.advance_amount, 0)
            or new.total_cost is distinct from old.total_cost
            or new.advance_method is distinct from old.advance_method
            or new.advance_paid_on is distinct from old.advance_paid_on
            or new.advance_reference is distinct from old.advance_reference) then
      raise exception 'Only the office can change the amounts of an approved or rejected work order'
        using errcode = '42501';
    end if;
    if old.status <> 'pending'
       and old.feasibility_date is not null
       and new.feasibility_date is distinct from old.feasibility_date then
      raise exception 'Only the office can change the KSEB feasibility date of an approved or rejected work order'
        using errcode = '42501';
    end if;
    if old.status <> 'pending'
       and new.site_survey_on is distinct from old.site_survey_on then
      raise exception 'Only the office can change the site survey date of an approved or rejected work order'
        using errcode = '42501';
    end if;
    if old.status <> 'pending'
       and old.system_type is not null
       and new.system_type is distinct from old.system_type then
      raise exception 'Only the office can change the system type of an approved or rejected work order'
        using errcode = '42501';
    end if;
    -- Still a loan, and the name changed (a switch away from a loan clears it
    -- above, which is not the coordinator choosing a handler).
    if new.financing_type = 'loan'
       and new.loan_handled_by is distinct from old.loan_handled_by then
      raise exception 'Only the office can choose who handles the loan'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
create trigger t_wo_guard before insert or update on work_orders
  for each row execute function guard_work_order_update();

-- A work order belongs to someone who HOLDS coordinator or an office role
-- (whatever role they are working in), never to someone who is only a service
-- engineer or a supervisor; and coordinator_id only ever equals the first
-- member of its team (the role check stays first: tests expect 23514 for an
-- engineer).
create or replace function guard_work_order_owner()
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
create trigger t_wo_guard_owner
  before insert or update of coordinator_id on work_orders
  for each row execute function guard_work_order_owner();

-- Atomically create the project when a work order is approved (un-bypassable).
-- Approval completes no step: the project starts at Portal Registration, and
-- took its feasibility date from its work order (t_proj_feasibility_inherit).
create or replace function public.create_project_on_approval()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    insert into public.projects (work_order_id, coordinator_id)
    values (new.id, new.coordinator_id)
    on conflict (work_order_id) do nothing;
  end if;
  return new;
end;
$$;
create trigger t_wo_create_project after update on work_orders
  for each row execute function create_project_on_approval();

-- ---- KSEB feasibility: the work order's and the project's stay equal -------
-- projects.feasibility_date is the clock's column; the work order captures it
-- with the sale. Copies are guarded with IS DISTINCT FROM, so they never loop.
-- (a) A new project takes its work order's feasibility date (approval, the
--     app's fallback insert) unless it brings its own (the import, the seed).
create or replace function inherit_work_order_feasibility()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.feasibility_date := coalesce(
    new.feasibility_date,
    (select w.feasibility_date from work_orders w where w.id = new.work_order_id)
  );
  return new;
end;
$$;
-- Named to run before t_proj_plan (BEFORE triggers fire in name order), which
-- refuses a date on a custom plan.
create trigger t_proj_feasibility_inherit
  before insert on projects
  for each row execute function inherit_work_order_feasibility();

-- (b) A change on the work order (a coordinator's form, the office's) moves
--     its project's clock too — past the office-only project policies.
create or replace function sync_work_order_feasibility()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update projects
     set feasibility_date = new.feasibility_date
   where work_order_id = new.id
     and feasibility_date is distinct from new.feasibility_date;
  return null;
end;
$$;
create trigger t_wo_sync_feasibility
  after update of feasibility_date on work_orders
  for each row when (old.feasibility_date is distinct from new.feasibility_date)
  execute function sync_work_order_feasibility();

-- ---- The system type: the project's follows the sale's (2026-12-23) --------
-- (a) A new project takes its work order's system type (approval, the import)
--     unless it brings its own.
create or replace function public.inherit_work_order_system_type()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.system_type := coalesce(
    new.system_type,
    (select w.system_type from work_orders w where w.id = new.work_order_id)
  );
  return new;
end;
$$;
create trigger t_proj_system_type_inherit
  before insert on projects
  for each row execute function inherit_work_order_system_type();

-- (b) An edit of the sale's system type moves the project's while the project
--     still had the old value or none — never one the office set differently
--     (the plant as built). Clearing the sale's leaves the project's alone.
create or replace function public.sync_work_order_system_type()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update projects
     set system_type = new.system_type
   where work_order_id = new.id
     and new.system_type is not null
     and (system_type is null or system_type = old.system_type);
  return null;
end;
$$;
create trigger t_wo_sync_system_type
  after update of system_type on work_orders
  for each row when (old.system_type is distinct from new.system_type)
  execute function sync_work_order_system_type();

-- (c) A project's date (the import, the office's correction, the date KSEB
--     clearance captures) is the work order's too.
create or replace function sync_project_feasibility()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update work_orders
     set feasibility_date = new.feasibility_date
   where id = new.work_order_id
     and feasibility_date is distinct from new.feasibility_date;
  return null;
end;
$$;
create trigger t_proj_sync_feasibility
  after insert or update of feasibility_date on projects
  for each row execute function sync_project_feasibility();

-- ---- Sale teams: membership, first coordinator, projects in step ----------
-- Every context: a sale's team is people who HOLD coordinator or an office
-- role, never someone who is only an engineer; a membership row is added or
-- removed, never re-pointed.
create or replace function guard_work_order_coordinator()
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
create trigger t_woc_guard
  before insert or update on work_order_coordinators
  for each row execute function guard_work_order_coordinator();

create or replace function open_coordinator_incentive()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into coordinator_incentives (work_order_id, coordinator_id)
  values (new.work_order_id, new.coordinator_id)
  on conflict do nothing;
  return null;
end;
$$;
create trigger t_woc_open_incentive
  after insert on work_order_coordinators
  for each row execute function open_coordinator_incentive();

-- Stamps only a real change of the money: the FK's ON DELETE SET NULL of
-- updated_by (a profile deleted) must not re-attribute the row.
create or replace function touch_coordinator_incentive()
returns trigger language plpgsql as $$
begin
  if (new.amount, new.paid_on) is distinct from (old.amount, old.paid_on) then
    new.updated_at := now();
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;
create trigger t_ci_touch
  before update on coordinator_incentives
  for each row execute function touch_coordinator_incentive();

-- ---- Incentive instalments: caps, derived paid date ------------------------
-- An instalment needs the agreed amount, and the instalments together can never
-- exceed it. The incentive row is locked first, so two instalments recorded at
-- once cannot both slip under the cap. Who recorded it comes from the session.
create or replace function guard_incentive_payment()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_amount numeric;
  v_others numeric;
begin
  -- A BEFORE trigger runs ahead of the row policy, and this one reads an
  -- incentive its caller may not be allowed to see: without this a coordinator's
  -- insert aimed at a partner's incentive would learn from the messages below
  -- whether it is set and how much of it is still unpaid.
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'new row violates row-level security policy for table "coordinator_incentive_payments"'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    new.recorded_by := coalesce(auth.uid(), new.recorded_by);
  else
    if new.work_order_id is distinct from old.work_order_id
       or new.coordinator_id is distinct from old.coordinator_id then
      raise exception 'A payment cannot move to another incentive' using errcode = '23514';
    end if;
    -- Never re-attributed; the FK's ON DELETE SET NULL (a profile deleted) passes.
    if new.recorded_by is not null and new.recorded_by is distinct from old.recorded_by then
      new.recorded_by := old.recorded_by;
    end if;
  end if;

  select i.amount into v_amount
  from coordinator_incentives i
  where i.work_order_id = new.work_order_id and i.coordinator_id = new.coordinator_id
  for update;
  if not found then
    return new;   -- the foreign key refuses it
  end if;
  if v_amount is null then
    raise exception 'Set the incentive amount first' using errcode = '23514';
  end if;

  select coalesce(sum(p.amount), 0) into v_others
  from coordinator_incentive_payments p
  where p.work_order_id = new.work_order_id
    and p.coordinator_id = new.coordinator_id
    and p.id <> new.id;
  if v_others + new.amount > v_amount then
    raise exception 'Instalments exceed the incentive' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger t_cip_guard
  before insert or update on coordinator_incentive_payments
  for each row execute function guard_incentive_payment();

-- coordinator_incentives.paid_on follows the instalments. The write is skipped
-- when nothing changes, so a part-payment does not restamp the incentive.
create or replace function sync_incentive_paid_on()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_wo uuid := case tg_op when 'DELETE' then old.work_order_id else new.work_order_id end;
  v_co uuid := case tg_op when 'DELETE' then old.coordinator_id else new.coordinator_id end;
begin
  update coordinator_incentives i
     set paid_on = incentive_paid_date(i.work_order_id, i.coordinator_id, i.amount)
   where i.work_order_id = v_wo
     and i.coordinator_id = v_co
     and i.amount > 0
     and i.paid_on is distinct from incentive_paid_date(i.work_order_id, i.coordinator_id, i.amount);
  return null;
end;
$$;
create trigger t_cip_sync_paid_on
  after insert or update or delete on coordinator_incentive_payments
  for each row execute function sync_incentive_paid_on();

-- The agreed amount can never drop below what has been paid out of it, and the
-- paid date is the derived one. The previous build writes (amount, paid_on) in
-- one update: a date newly set while part of the amount is unpaid means "paid
-- in full" there, kept as written for settle_incentive_paid_on to record as the
-- settling instalment. Any other direct change of the date — clearing or moving
-- the date of an incentive the instalments have settled — is refused. A stale
-- date that is merely re-sent, or left behind by a changed amount, is derived.
-- Runs before t_ci_touch, which then stamps the final figures.
create or replace function guard_incentive_paid()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_paid numeric := incentive_paid(new.work_order_id, new.coordinator_id);
  v_derived date;
begin
  if v_paid > 0 and (new.amount is null or new.amount < v_paid) then
    raise exception 'The incentive cannot be less than the % already paid', v_paid
      using errcode = '23514';
  end if;
  -- No amount: nothing to derive (coordinator_incentives_paid_needs_amount
  -- refuses a date). A zero incentive has no instalment to date it by.
  if new.amount is null or new.amount = 0 then
    return new;
  end if;

  v_derived := incentive_paid_date(new.work_order_id, new.coordinator_id, new.amount);
  if new.paid_on is distinct from old.paid_on and new.paid_on is distinct from v_derived then
    if new.paid_on is not null and v_paid < new.amount then
      return new;
    end if;
    raise exception 'The paid date follows the incentive payments — record, change or remove a payment instead'
      using errcode = '23514';
  end if;
  new.paid_on := v_derived;
  return new;
end;
$$;
create trigger t_ci_guard_paid
  before update on coordinator_incentives
  for each row execute function guard_incentive_paid();

-- Records the instalment that settles an incentive the previous build marked
-- paid (the rest of the amount, on the date it entered).
create or replace function settle_incentive_paid_on()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_paid numeric := incentive_paid(new.work_order_id, new.coordinator_id);
begin
  if new.amount > 0 and v_paid < new.amount then
    insert into coordinator_incentive_payments
      (work_order_id, coordinator_id, amount, paid_on, note, recorded_by)
    values
      (new.work_order_id, new.coordinator_id, new.amount - v_paid, new.paid_on,
       'Marked paid', auth.uid());
  end if;
  return null;
end;
$$;
create trigger t_ci_settle_paid
  after update of paid_on on coordinator_incentives
  for each row
  when (new.paid_on is not null and new.paid_on is distinct from old.paid_on)
  execute function settle_incentive_paid_on();

-- Every new work order starts with its coordinator as first member (the app,
-- the import and fixtures alike).
create or replace function seed_work_order_coordinator()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into work_order_coordinators (work_order_id, coordinator_id, sort_order, added_by, created_at)
  values (new.id, new.coordinator_id, 1, auth.uid(), new.created_at)
  on conflict do nothing;
  return null;
end;
$$;
create trigger t_wo_seed_coordinator
  after insert on work_orders
  for each row execute function seed_work_order_coordinator();

create or replace function sync_work_order_first_coordinator()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_wo uuid := case tg_op when 'DELETE' then old.work_order_id else new.work_order_id end;
  v_first uuid := first_coordinator(v_wo);
begin
  -- No member left: the work order is being deleted (cascade) or emptied; the
  -- deferred t_woc_require_one decides.
  if v_first is not null then
    update work_orders set coordinator_id = v_first
     where id = v_wo and coordinator_id is distinct from v_first;
  end if;
  return null;
end;
$$;
create trigger t_woc_sync_first
  after insert or delete or update of sort_order on work_order_coordinators
  for each row execute function sync_work_order_first_coordinator();

-- At commit: a work order that still exists keeps at least one coordinator.
create or replace function require_work_order_coordinator()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from work_orders where id = old.work_order_id)
     and not exists (select 1 from work_order_coordinators where work_order_id = old.work_order_id) then
    raise exception 'A work order needs at least one coordinator' using errcode = '23514';
  end if;
  return null;
end;
$$;
create constraint trigger t_woc_require_one
  after delete on work_order_coordinators
  deferrable initially deferred
  for each row execute function require_work_order_coordinator();

-- DEPRECATED copy on projects follows the work order.
create or replace function sync_project_coordinator()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update projects set coordinator_id = new.coordinator_id
   where work_order_id = new.id and coordinator_id is distinct from new.coordinator_id;
  return null;
end;
$$;
create trigger t_wo_sync_project_coordinator
  after update of coordinator_id on work_orders
  for each row when (old.coordinator_id is distinct from new.coordinator_id)
  execute function sync_project_coordinator();

-- A project's coordinator is its work order's: set on insert whatever the
-- caller sent; refused when changed directly.
create or replace function derive_project_coordinator()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_coordinator uuid;
begin
  select coordinator_id into v_coordinator from work_orders where id = new.work_order_id;
  if tg_op = 'INSERT' then
    new.coordinator_id := coalesce(v_coordinator, new.coordinator_id);
  elsif new.coordinator_id is distinct from v_coordinator then
    raise exception 'A project''s coordinators are its work order''s — change them on the work order'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger t_proj_coordinator
  before insert or update of coordinator_id, work_order_id on projects
  for each row execute function derive_project_coordinator();

-- TEMPORARY — drop in the contract release together with
-- projects.coordinator_incentive / incentive_paid_on. The build deployed before
-- the shared-coordinators release writes a project's incentive there; carry it
-- to the first coordinator's own row. One-way: the new build never writes those
-- columns. set_work_order_coordinators clears them with the transaction-local
-- switch bss.skip_legacy_mirror = 'on', which must not wipe the incentive rows.
create or replace function mirror_legacy_project_incentive()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if current_setting('bss.skip_legacy_mirror', true) = 'on' then
    return null;
  end if;
  if tg_op = 'INSERT' and new.coordinator_incentive is null and new.incentive_paid_on is null then
    return null;
  end if;
  -- `update of <column>` fires when the column is merely named in SET, so the
  -- old build's "Project settings" save (which always writes both) would push
  -- its stale or blank form values over the real row. Only a real change of
  -- the legacy values is carried over.
  if tg_op = 'UPDATE'
     and (new.coordinator_incentive, new.incentive_paid_on)
         is not distinct from (old.coordinator_incentive, old.incentive_paid_on) then
    return null;
  end if;
  update coordinator_incentives i
     set amount = new.coordinator_incentive,
         paid_on = new.incentive_paid_on
   where i.work_order_id = new.work_order_id
     and i.coordinator_id = new.coordinator_id
     and (i.amount, i.paid_on) is distinct from (new.coordinator_incentive, new.incentive_paid_on);
  return null;
end;
$$;
create trigger t_proj_mirror_legacy_incentive
  after insert or update of coordinator_incentive, incentive_paid_on on projects
  for each row execute function mirror_legacy_project_incentive();

-- ---- Plans and cancellation ------------------------------------------------
-- Every context: a custom plan starts at its only stage and never has a KSEB
-- feasibility date.
create or replace function guard_project_plan()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select w.plan_type from work_orders w where w.id = new.work_order_id) = 'custom' then
    if tg_op = 'INSERT' then
      new.current_stage := 'plant_commissioning';
    end if;
    if new.feasibility_date is not null then
      raise exception 'A custom plan has no KSEB feasibility date' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
create trigger t_proj_plan
  before insert or update of feasibility_date on projects
  for each row execute function guard_project_plan();

-- Who recorded the cancellation comes from the session, never from the
-- request. Stamped only when the status itself changes; otherwise a forged
-- cancelled_by is put back, while the FK's ON DELETE SET NULL (new value NULL,
-- a profile deleted) passes untouched instead of re-attributing the row.
create or replace function stamp_project_cancellation()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' or new.cancellation is distinct from old.cancellation then
    new.cancelled_by := case when new.cancellation is null then null else auth.uid() end;
  elsif new.cancelled_by is not null and new.cancelled_by is distinct from old.cancelled_by then
    new.cancelled_by := old.cancelled_by;
  end if;
  return new;
end;
$$;
create trigger t_proj_stamp_cancellation
  before insert or update of cancellation, cancelled_by on projects
  for each row execute function stamp_project_cancellation();

-- ---- The stage clock, plant brands, documents handover ----------------------
-- A new project keeps the stage_entered_at it is given (a restore from the
-- deletion log; otherwise the default, now()) — a snapshot from before this
-- column falls back to started_at. A project set up in the transaction that
-- created it (the import, approval) is dated by its milestones: the latest
-- completion before its stage, never earlier than its start. After that,
-- every change of stage restamps it, and so does coming back into the
-- pipeline — reinstated, or un-commissioned — so the time spent cancelled or
-- commissioned is not counted as time in the stage.
create or replace function stamp_project_stage_entered()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.stage_entered_at := coalesce(new.stage_entered_at, new.started_at, now());
  elsif old.created_at = now() then
    new.stage_entered_at := greatest(new.started_at, (
      select max(m.completed_at)
      from project_milestones m
      join project_milestones cur
        on cur.project_id = m.project_id and cur.stage = new.current_stage
      where m.project_id = new.id
        and m.status = 'completed'
        and m.sort_order < cur.sort_order
    ));
  elsif new.current_stage is distinct from old.current_stage
     or (old.cancellation is not null and new.cancellation is null)
     or (old.is_completed and not new.is_completed) then
    new.stage_entered_at := now();
  end if;
  return new;
end;
$$;
create trigger t_proj_stage_entered
  before insert or update of current_stage, cancellation, is_completed on projects
  for each row execute function stamp_project_stage_entered();

-- A solar plant is commissioned with its panel and inverter brands on record.
-- Custom plans are exempt; so is a project set up in the transaction that
-- created it (the onboarding import inserts the row, then moves it to its
-- stage), and inserts never pass here.
create or replace function guard_project_commissioning()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.panel_brand is null or new.inverter_brand is null)
     and old.created_at <> now()
     and (select w.plan_type from work_orders w where w.id = new.work_order_id) = 'solar' then
    raise exception 'Record the panel and inverter brands before commissioning'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger t_proj_guard_commissioning
  before update on projects
  for each row when (new.is_completed and not old.is_completed)
  execute function guard_project_commissioning();

-- The same rule one step earlier, on the last open milestone, so a commissioning
-- made in two requests (the milestone, then the project — the previous build)
-- is refused whole rather than half-saved. The app records the brands before it
-- writes the milestone. Exempt like the guard above (custom plans, the
-- transaction that created the project), and cancelled projects, whose
-- milestones are locked in the app.
create or replace function guard_milestone_commissioning()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (
       select 1
       from projects p
       join work_orders w on w.id = p.work_order_id
       where p.id = new.project_id
         and w.plan_type = 'solar'
         and not p.is_completed
         and p.cancellation is null
         and p.created_at <> now()
         and (p.panel_brand is null or p.inverter_brand is null)
     )
     and not exists (
       select 1 from project_milestones m
       where m.project_id = new.project_id
         and m.id <> new.id
         and m.status <> 'completed'
     ) then
    raise exception 'Record the panel and inverter brands before commissioning'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger t_ms_guard_commissioning
  before update on project_milestones
  for each row when (new.status = 'completed' and old.status is distinct from 'completed')
  execute function guard_milestone_commissioning();

-- Who changed a milestone and the day it was done (see the migration
-- 20261220120100): the session's, never the request's; the day is never in the
-- future; a step completed without a day is dated from when it was recorded.
create or replace function public.stamp_milestone_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- The day done: only a completed step has one; a step completed without a
  -- day (the previous build) is dated from when it was recorded; a day given
  -- or changed is never in the future (IST).
  if new.status is distinct from 'completed' then
    new.completed_on := null;
  elsif new.completed_on is null then
    if (tg_op = 'INSERT' or old.status is distinct from 'completed')
       and new.completed_at is not null then
      new.completed_on := (new.completed_at at time zone 'Asia/Kolkata')::date;
    end if;
  elsif (tg_op = 'INSERT' or new.completed_on is distinct from old.completed_on)
        and new.completed_on > ist_today() then
    raise exception 'The day a step was done cannot be in the future'
      using errcode = '23514';
  end if;

  -- Who changed it and when: the session's, never the request's. A server
  -- context (a restore from the deletion log, a migration) keeps what it brings
  -- while that member exists.
  if auth.uid() is null then
    if new.updated_by is not null
       and not exists (select 1 from profiles where id = new.updated_by) then
      new.updated_by := null;
    end if;
  elsif tg_op = 'INSERT' then
    new.updated_at := null;
    new.updated_by := null;
  elsif (new.status, new.notes, new.completed_on, new.completed_at)
        is distinct from (old.status, old.notes, old.completed_on, old.completed_at) then
    new.updated_at := now();
    new.updated_by := auth.uid();
  else
    -- Nothing changed: a forged value is put back, while the FK's ON DELETE
    -- SET NULL (new value NULL, a profile deleted) passes untouched.
    new.updated_at := old.updated_at;
    if new.updated_by is not null and new.updated_by is distinct from old.updated_by then
      new.updated_by := old.updated_by;
    end if;
  end if;
  return new;
end;
$$;
create trigger t_ms_stamp
  before insert or update on project_milestones
  for each row execute function stamp_milestone_update();

-- The office, or a coordinator of the project's sale (working as one), sets the
-- meter step of a live solar project: pending, in progress or completed (on a
-- day, default today IST). Refused for anyone else — an engineer, a
-- supervisor, another coordinator, anon — and for a cancelled, refunded or
-- commissioned project, a custom plan, a day in the future or before WCR was
-- submitted, completing the meter before WCR is, and reopening it after the
-- KSEB inspection is done. The caller who is not allowed learns nothing about
-- whether the project exists. Derives the project's stage (restamping its
-- clock when it moves). Returns what the step was and is, so the app can
-- announce a real transition.
create or replace function public.set_meter_installation(
  p_project uuid,
  p_status milestone_status,
  p_completed_on date default null
)
returns table (
  milestone_id uuid,
  previous_status milestone_status,
  new_status milestone_status,
  done_on date
)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_plan plan_type;
  v_completed boolean;
  v_cancellation project_cancellation;
  v_ms project_milestones%rowtype;
  v_wcr_status milestone_status;
  v_wcr_on date;
  v_insp_status milestone_status;
  v_on date;
  v_stage project_stage;
begin
  if v_uid is not null
     and not (public.is_admin()
              or (public.current_user_role() = 'coordinator'
                  and p_project in (select my_project_ids()))) then
    raise exception 'Only the office or a coordinator of this sale can update the meter installation'
      using errcode = '42501';
  end if;

  select w.plan_type, p.is_completed, p.cancellation
    into v_plan, v_completed, v_cancellation
  from projects p
  join work_orders w on w.id = p.work_order_id
  where p.id = p_project
  for update of p;
  if not found then
    raise exception 'Project not found' using errcode = '22023';
  end if;
  if v_plan <> 'solar' then
    raise exception 'A custom plan has no meter installation step' using errcode = '23514';
  end if;
  if v_cancellation is not null then
    raise exception 'This project is % — its steps are locked', v_cancellation
      using errcode = '23514';
  end if;
  if v_completed then
    raise exception 'The plant is already commissioned' using errcode = '23514';
  end if;

  select * into v_ms
  from project_milestones m
  where m.project_id = p_project and m.stage = 'meter_installation'
  for update;
  if not found then
    raise exception 'This project has no meter installation step' using errcode = '23514';
  end if;
  select m.status, m.completed_on into v_wcr_status, v_wcr_on
  from project_milestones m where m.project_id = p_project and m.stage = 'wcr_submitted';
  select m.status into v_insp_status
  from project_milestones m where m.project_id = p_project and m.stage = 'kseb_inspection_meter';

  if p_status = 'completed' then
    if v_wcr_status is distinct from 'completed' then
      raise exception 'WCR has to be submitted before the meter is installed'
        using errcode = '23514';
    end if;
    v_on := coalesce(p_completed_on, ist_today());
    if v_on > ist_today() then
      raise exception 'The meter installation day cannot be in the future'
        using errcode = '23514';
    end if;
    if v_wcr_on is not null and v_on < v_wcr_on then
      raise exception 'The meter cannot be installed before WCR was submitted (%)',
        to_char(v_wcr_on, 'DD Mon YYYY')
        using errcode = '23514';
    end if;
  else
    v_on := null;
    if v_insp_status = 'completed' then
      raise exception 'KSEB inspection is already done — the meter step cannot be reopened'
        using errcode = '23514';
    end if;
  end if;

  update project_milestones m
     set status = p_status,
         completed_at = case when p_status = 'completed' then coalesce(m.completed_at, now()) end,
         completed_on = v_on
   where m.id = v_ms.id;

  select m.stage into v_stage
  from project_milestones m
  where m.project_id = p_project and m.status <> 'completed'
  order by m.sort_order
  limit 1;
  if v_stage is not null then
    update projects p set current_stage = v_stage
     where p.id = p_project and p.current_stage is distinct from v_stage;
  end if;

  return query select v_ms.id, v_ms.status, p_status, v_on;
end;
$$;
revoke execute on function public.set_meter_installation(uuid, milestone_status, date)
  from public, anon;
grant execute on function public.set_meter_installation(uuid, milestone_status, date)
  to authenticated, service_role;

-- Who marked the documents handed over comes from the session, never from the
-- request: stamped when the date changes (cleared with it); otherwise a forged
-- value is put back, while the FK's ON DELETE SET NULL (a profile deleted)
-- passes untouched. A server context inserting a project (a restore from the
-- deletion log) keeps the name it brings while that member still exists.
-- "Handed over before the app tracked handovers" is cleared by a recorded day,
-- and a restored snapshot from before the flag existed comes back without it.
create or replace function stamp_project_documents()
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
create trigger t_proj_stamp_documents
  before insert or update of documents_handed_over_on, documents_handed_over_by,
    documents_handed_over_before_tracking on projects
  for each row execute function stamp_project_documents();

-- Only the service desk records a plant — checked first, before the consumer
-- number is looked up: this BEFORE trigger runs ahead of the insert policy,
-- so anyone else would otherwise learn from the error whether a number is a
-- BSS client's. (An update reaches the trigger only for rows the update
-- policy lets through; fill_site_equipment() updates a plant's brands for its
-- engineer.) Who recorded a plant, and when, come from the session and never
-- change — not to another member, not to nobody; a server context (the seed,
-- a restore from the deletion log) keeps what it brings while that member
-- still exists, and the FK's ON DELETE SET NULL (the member's profile is
-- already gone) passes. In every context a consumer number of a live BSS
-- project (not cancelled or refunded) is refused when it is given or
-- changed: that plant's tickets are raised on its project. A sale's field
-- may hold more than one number ("…941, …942") or trail a sheet's commas
-- ("…941,,,,"): each number in it counts.
create or replace function guard_service_plant()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_key text := consumer_key(new.consumer_number);
begin
  if tg_op = 'INSERT' and auth.uid() is not null and not can_manage_tickets() then
    raise exception 'Only the service desk can record a service-only plant'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.created_by := auth.uid();
      new.created_at := now();
      new.updated_at := now();
    elsif new.created_by is not null
          and not exists (select 1 from profiles where id = new.created_by) then
      new.created_by := null;
    end if;
  else
    if new.created_by is distinct from old.created_by
       and (new.created_by is not null
            or exists (select 1 from profiles where id = old.created_by)) then
      new.created_by := old.created_by;
    end if;
    if auth.uid() is not null then
      new.created_at := old.created_at;
    end if;
  end if;

  if v_key is not null
     and (tg_op = 'INSERT' or v_key is distinct from consumer_key(old.consumer_number))
     and exists (
       select 1
       from projects p
       join work_orders w on w.id = p.work_order_id
       cross join lateral regexp_split_to_table(w.consumer_number, '[,;&|\r\n]+') as piece
       where p.cancellation is null
         and consumer_key(piece) = v_key
     ) then
    raise exception 'This consumer number belongs to a BSS project: raise the ticket on that project'
      using errcode = '23505',
            hint = 'Search for the consumer number when raising the ticket and pick the project.';
  end if;
  return new;
end;
$$;
create trigger t_service_plants_guard before insert or update on service_plants
  for each row execute function guard_service_plant();

-- Service tickets: (a) only someone who HOLDS the service engineer or the
-- supervisor role can hold one, whichever role they are working in; (b) field staff
-- may change ONLY the status, and only to in_progress / completed — the trigger
-- diffs the whole row, so new columns (the site among them) are protected
-- automatically; (c) a request raised by someone who does not manage tickets
-- is for a BSS project (only the desk raises one for a service-only plant)
-- and starts with an empty sheet; (d) completing a ticket without a service
-- date stamps today (IST); (e) closed_at follows the status.
create or replace function guard_service_ticket()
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
create trigger t_ticket_guard
  before insert or update on service_tickets
  for each row execute function guard_service_ticket();

-- A coordinator's ticket is a request (2026-12-26): it waits for a supervisor
-- or the office. Raised by someone who does not manage tickets it is 'pending',
-- whatever the caller says; raised by the desk it is 'approved' with no
-- decision on it; a server context (the seed, a restore from the deletion log,
-- whose snapshot may be from before approvals) keeps what it brings, else
-- 'approved'. After that a signed-in caller never writes the decision, nor
-- anything else on a request that is waiting or was rejected: only
-- approve_ticket_request() and reject_ticket_request() do.
-- SECURITY INVOKER on purpose: a direct write runs as the caller's database
-- role, those two functions (and a foreign key's SET NULL) as the tables'
-- owner, and a caller cannot pass one for the other. Named to run before the
-- other ticket triggers.
create or replace function guard_ticket_approval()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is null then
      new.approval := coalesce(new.approval, 'approved');
    else
      new.approval := case when can_manage_tickets() then 'approved' else 'pending' end;
      new.approval_by := null;
      new.approval_at := null;
      new.rejection_reason := null;
    end if;
    return new;
  end if;

  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if (new.approval, new.approval_by, new.approval_at, new.rejection_reason)
     is distinct from (old.approval, old.approval_by, old.approval_at, old.rejection_reason) then
    raise exception 'A request is approved or rejected with Approve and Reject, not by editing the ticket'
      using errcode = '42501';
  end if;
  if old.approval = 'pending' then
    raise exception 'This request is waiting for approval. Approve or reject it first.'
      using errcode = '42501';
  elsif old.approval = 'rejected' then
    raise exception 'This request was rejected. Approve it first to work on it.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function guard_ticket_approval() from public, anon, authenticated;
create or replace trigger t_ticket_approval before insert or update on service_tickets
  for each row execute function guard_ticket_approval();

-- ============ SERVICE TICKET NUMBERING ============
-- Monotonic, collision-free ticket numbers. A ticket's number is the system's:
-- assigned on insert when none is given, and always for a request raised by
-- someone who does not manage tickets (a coordinator), so a number can never
-- be forged or taken ahead of the sequence.
create sequence if not exists service_ticket_no_seq;
create or replace function assign_ticket_no()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.ticket_no is null
     or (auth.uid() is not null and not public.can_manage_tickets()) then
    new.ticket_no :=
      'BSS-'
      || to_char((now() at time zone 'Asia/Kolkata'), 'YYMM')
      || '-'
      || lpad(nextval('service_ticket_no_seq')::text, 4, '0');
  end if;
  return new;
end;
$$;
create trigger t_ticket_assign_no before insert on service_tickets
  for each row execute function assign_ticket_no();

-- ============ FLATTENED LIST VIEWS (server-side pagination) ============
-- work_orders_list / projects_list are SECURITY INVOKER: the caller's RLS on
-- every base table (payments included) still applies.
--   amount_received = advance + Σ contract − Σ refund   (net of refunds)
--   balance_due     = total_cost − amount_received − Σ write-off
-- refunded_total, written_off_total, kseb_fees_collected (the customer paid) and
-- kseb_fees_by_office are the other ledger totals; an incentive is unpaid while
-- its instalments fall short of its agreed amount (incentive_paid = Σ instalments).
-- coordinator_name lists every coordinator of the sale ("A, B"). Cancelled /
-- refunded projects leave payment_pending, feasibility_days_left and
-- days_in_stage. A feasibility is valid 30 days and never renewed: the old
-- periods / renewals / extension-cost columns stay for the previous build (one
-- period, no renewal, no cost); feasibility_days_left goes negative once the
-- deadline has passed (feasibility_expired). The incentive columns are the
-- caller's (RLS on coordinator_incentives: the office sees everyone's, a
-- coordinator only their own). coordinator_id, coordinator_incentive and
-- incentive_paid_on are DEPRECATED compat columns for the previous build.
-- consumer_key (consumer_key()) and client_phone_digits (digits_only()) are
-- what a search by consumer number or phone matches, however it was typed.
-- Columns are only ever appended (the previous build reads them by name), and
-- a CREATE OR REPLACE restates security_invoker — left out, the view would
-- turn into a definer view and bypass RLS.
create view work_orders_list
with (security_invoker = true) as
select
  w.id, w.coordinator_id, w.client_name, w.client_phone, w.address,
  w.plant_capacity, w.plant_capacity_kw, w.advance_amount, w.total_cost,
  w.order_date, w.status, w.created_at, w.updated_at,
  team.label as coordinator_name,
  pr.id as project_id, pr.current_stage, pr.is_completed,
  w.consumer_number, w.notes, w.kseb_section,
  w.financing_type, w.loan_bank_name,
  coalesce(pay.contract_total, 0)::numeric(12,2) as payments_total,
  coalesce(pay.contract_count, 0)::integer as payment_count,
  pay.last_paid_on as last_payment_on,
  -- Net of refunds: money handed back is no longer received.
  (coalesce(w.advance_amount, 0) + coalesce(pay.contract_total, 0)
     - coalesce(pay.refunded_total, 0))::numeric(12,2)
    as amount_received,
  -- Net received and written-off both reduce what is still due.
  (w.total_cost - coalesce(w.advance_amount, 0) - coalesce(pay.contract_total, 0)
     + coalesce(pay.refunded_total, 0) - coalesce(pay.written_off_total, 0))::numeric(12,2)
    as balance_due,
  -- 2026-10-22
  coalesce(team.ids, '{}'::uuid[]) as coordinator_ids,
  coalesce(team.names, '{}'::text[]) as coordinator_names,
  w.plan_type,
  pr.cancellation,
  pr.cancelled_on,
  -- 2026-11-04
  coalesce(pay.refunded_total, 0)::numeric(12,2) as refunded_total,
  coalesce(pay.written_off_total, 0)::numeric(12,2) as written_off_total,
  coalesce(pay.kseb_collected, 0)::numeric(12,2) as kseb_fees_collected,
  coalesce(pay.kseb_by_office, 0)::numeric(12,2) as kseb_fees_by_office,
  -- 2026-12-17: the clock runs from the sale, before approval too — for a live
  -- sale only (pending, or approved with a live project).
  w.feasibility_date,
  case when w.feasibility_date is not null
        and (w.status = 'pending'
             or (w.status = 'approved' and pr.id is not null
                 and not pr.is_completed and pr.cancellation is null))
       then (w.feasibility_date + feasibility_validity_days()) - ist_today()
  end as feasibility_days_left,
  -- 2026-12-18: the search keys (consumer number and phone as they are
  -- compared) and the site's map pin.
  consumer_key(w.consumer_number) as consumer_key,
  digits_only(w.client_phone) as client_phone_digits,
  w.location_url,
  digits_only(w.consumer_number) as consumer_digits,
  -- 2026-12-23
  w.system_type,
  w.loan_handled_by
from work_orders w
left join projects pr on pr.work_order_id = w.id
left join lateral (
  -- RLS: the office sees everyone; a member sees the sale's team and partners.
  select
    array_agg(c.coordinator_id order by c.sort_order, c.created_at, c.coordinator_id) as ids,
    array_agg(coalesce(p.full_name, 'Unknown') order by c.sort_order, c.created_at, c.coordinator_id) as names,
    string_agg(coalesce(p.full_name, 'Unknown'), ', ' order by c.sort_order, c.created_at, c.coordinator_id) as label
  from work_order_coordinators c
  left join profiles p on p.id = c.coordinator_id
  where c.work_order_id = w.id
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
  where p.work_order_id = w.id
) pay on true;

-- The loan handlers' names in use, A to Z — the list's filter and the form's
-- suggestions. INVOKER: the caller's RLS on work_orders applies.
create or replace function public.loan_handler_names()
returns setof text
language sql stable security invoker set search_path = public as $$
  select distinct w.loan_handled_by
  from work_orders w
  where w.loan_handled_by is not null
  order by 1;
$$;
revoke execute on function public.loan_handler_names() from public, anon;
grant execute on function public.loan_handler_names() to authenticated, service_role;

create view projects_list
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
  pr.documents_handed_over_before_tracking,
  -- 2026-12-18: the search keys (consumer number and phone as they are
  -- compared) and the site's map pin.
  consumer_key(wo.consumer_number) as consumer_key,
  digits_only(wo.client_phone) as client_phone_digits,
  wo.location_url,
  digits_only(wo.consumer_number) as consumer_digits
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

-- A DEFINER view: it reads the base tables as its owner, so the WHERE clause
-- is the access rule (ticket_select's, plus the supervisor) — keep the two in
-- step. Signed-in users only. A ticket's site is its BSS project or its
-- service-only plant (never both): the site columns fall back to the plant;
-- project_id stays a BSS project's only. A plant's tickets reach the office,
-- supervisors and the engineer assigned, never a coordinator.
create view service_tickets_list
with (security_invoker = false) as
select
  t.id, t.ticket_no, t.ticket_type, t.status, t.scheduled_date, t.service_date,
  t.total, t.created_at, t.project_id,
  coalesce(wo.client_name, sp.client_name) as client_name,
  t.assigned_to,
  eng.full_name as assignee_name,
  -- 2026-12-17
  t.updated_at,
  t.closed_at,
  t.created_by,
  creator.full_name as created_by_name,
  coalesce(wo.client_phone, sp.client_phone) as client_phone,
  coalesce(wo.address, sp.address) as address,
  coalesce(wo.plant_capacity, sp.plant_capacity) as plant_capacity,
  coalesce(wo.consumer_number, sp.consumer_number) as consumer_number,
  coalesce(wo.kseb_section, sp.kseb_section) as kseb_section,
  coalesce(pr.panel_brand, sp.panel_brand) as panel_brand,
  coalesce(pr.inverter_brand, sp.inverter_brand) as inverter_brand,
  -- 2026-12-18
  t.service_plant_id,
  case when t.project_id is not null then 'project'
       when t.service_plant_id is not null then 'service_plant'
  end as site_kind,
  wo.plan_type,
  case when t.project_id is not null then 'BSS' else sp.installer end as installer,
  case when t.project_id is not null
       then case when pr.is_completed then (pr.completed_at at time zone 'Asia/Kolkata')::date end
       else sp.installed_on
  end as commissioned_on,
  coalesce(wo.location_url, sp.location_url) as location_url,
  consumer_key(coalesce(wo.consumer_number, sp.consumer_number)) as consumer_key,
  digits_only(coalesce(wo.client_phone, sp.client_phone)) as client_phone_digits,
  case when t.project_id is not null then pr.is_completed
       when t.service_plant_id is not null then true
  end as site_completed,
  digits_only(coalesce(wo.consumer_number, sp.consumer_number)) as consumer_digits,
  -- 2026-12-21
  coalesce(pr.system_type, sp.system_type) as system_type,
  coalesce(pr.panel_model, sp.panel_model) as panel_model,
  coalesce(pr.panel_count, sp.panel_count) as panel_count,
  coalesce(pr.inverter_model, sp.inverter_model) as inverter_model,
  coalesce(pr.has_battery, sp.has_battery) as has_battery,
  coalesce(pr.battery_brand, sp.battery_brand) as battery_brand,
  coalesce(pr.battery_model, sp.battery_model) as battery_model,
  coalesce(pr.battery_capacity, sp.battery_capacity) as battery_capacity,
  coalesce(pr.battery_count, sp.battery_count) as battery_count,
  -- 2026-12-26
  t.approval,
  t.approval_by,
  decider.full_name as approval_by_name,
  t.approval_at,
  t.rejection_reason
from service_tickets t
left join projects pr on pr.id = t.project_id
left join work_orders wo on wo.id = pr.work_order_id
left join service_plants sp on sp.id = t.service_plant_id
left join profiles eng on eng.id = t.assigned_to
left join profiles creator on creator.id = t.created_by
left join profiles decider on decider.id = t.approval_by
where (select is_admin())
   or (select is_supervisor())
   or (t.assigned_to = (select auth.uid()) and (select is_service_engineer()))
   or t.project_id in (select my_project_ids());

revoke all on service_tickets_list from anon, authenticated, service_role;
grant select on service_tickets_list to authenticated;

-- The projects a ticket may be raised for (the ticket form's picker): all of
-- them for the office and supervisors, a coordinator's own (shared sales
-- included). A definer view with its own access filter, so a supervisor gets
-- the client's name without reading the sales tables — and no money.
create view ticket_project_options
with (security_invoker = false) as
select
  pr.id, wo.client_name, wo.client_phone, wo.address, wo.plant_capacity,
  pr.is_completed, pr.cancellation
from projects pr
join work_orders wo on wo.id = pr.work_order_id
where (select can_manage_tickets())
   or pr.id in (select my_project_ids());

revoke all on ticket_project_options from anon, authenticated, service_role;
grant select on ticket_project_options to authenticated;

-- The service-only plants list (/projects/service-plants). SECURITY INVOKER:
-- the caller's RLS decides — the office and supervisors see every plant and
-- ticket, anyone else nothing. A last visit is a completed ticket's service
-- date.
create view service_plants_list
with (security_invoker = true) as
select
  sp.id, sp.client_name, sp.client_phone, sp.address, sp.location_url,
  sp.consumer_number, sp.kseb_section, sp.plant_capacity,
  sp.panel_brand, sp.inverter_brand, sp.installer, sp.installed_on, sp.notes,
  sp.created_by, sp.created_at, sp.updated_at,
  consumer_key(sp.consumer_number) as consumer_key,
  digits_only(sp.client_phone) as client_phone_digits,
  coalesce(tk.total_count, 0)::integer as tickets_total,
  coalesce(tk.open_count, 0)::integer as open_tickets,
  tk.open_ticket_no,
  tk.last_visit_on,
  tk.last_ticket_at,
  digits_only(sp.consumer_number) as consumer_digits,
  -- 2026-12-21
  sp.system_type,
  sp.panel_model,
  sp.panel_count,
  sp.inverter_model,
  sp.has_battery,
  sp.battery_brand,
  sp.battery_model,
  sp.battery_capacity,
  sp.battery_count
from service_plants sp
left join lateral (
  select
    count(*) as total_count,
    count(*) filter (where t.status in ('open', 'scheduled', 'in_progress')) as open_count,
    (array_agg(t.ticket_no order by t.created_at desc, t.id desc)
       filter (where t.status in ('open', 'scheduled', 'in_progress')))[1] as open_ticket_no,
    max(t.service_date) filter (where t.status = 'completed') as last_visit_on,
    max(t.created_at) as last_ticket_at
  from service_tickets t
  where t.service_plant_id = sp.id
) tk on true;

revoke all on service_plants_list from anon;
grant select on service_plants_list to authenticated, service_role;

-- Every site a ticket may be raised for (the ticket form's picker): BSS
-- projects — all of them for the office and supervisors, a coordinator's own
-- (shared sales included) — and service-only plants for the office and
-- supervisors. A DEFINER view with its own access filter, so a supervisor gets
-- the client's name and consumer number without reading the sales tables —
-- and no money. A plant is installed, so it reads as completed. open_tickets
-- counts the site's open, scheduled and in-progress tickets; open_ticket_no is
-- the newest of them. A request still waiting for approval is not one of them:
-- pending_ticket_id / _no name the newest of those, so the same fault is not
-- sent twice.
create view ticket_site_options
with (security_invoker = false) as
select
  'project'::text as kind,
  pr.id,
  wo.client_name,
  wo.client_phone,
  wo.address,
  wo.consumer_number,
  consumer_key(wo.consumer_number) as consumer_key,
  digits_only(wo.client_phone) as client_phone_digits,
  wo.kseb_section,
  wo.plant_capacity,
  pr.cancellation,
  pr.is_completed,
  coalesce(o.open_tickets, 0)::integer as open_tickets,
  o.open_ticket_no,
  digits_only(wo.consumer_number) as consumer_digits,
  -- 2026-12-26
  w.pending_ticket_id,
  w.pending_ticket_no
from projects pr
join work_orders wo on wo.id = pr.work_order_id
left join lateral (
  select
    count(*) as open_tickets,
    (array_agg(t.ticket_no order by t.created_at desc, t.id desc))[1] as open_ticket_no
  from service_tickets t
  where t.project_id = pr.id
    and t.approval = 'approved'
    and t.status in ('open', 'scheduled', 'in_progress')
) o on true
left join lateral (
  select t.id as pending_ticket_id, t.ticket_no as pending_ticket_no
  from service_tickets t
  where t.project_id = pr.id and t.approval = 'pending'
  order by t.created_at desc, t.id desc
  limit 1
) w on true
where (select can_manage_tickets())
   or pr.id in (select my_project_ids())
union all
select
  'service_plant'::text,
  sp.id,
  sp.client_name,
  sp.client_phone,
  sp.address,
  sp.consumer_number,
  consumer_key(sp.consumer_number),
  digits_only(sp.client_phone),
  sp.kseb_section,
  sp.plant_capacity,
  null::project_cancellation,
  true,
  coalesce(o.open_tickets, 0)::integer,
  o.open_ticket_no,
  digits_only(sp.consumer_number),
  null::uuid,
  null::text
from service_plants sp
left join lateral (
  select
    count(*) as open_tickets,
    (array_agg(t.ticket_no order by t.created_at desc, t.id desc))[1] as open_ticket_no
  from service_tickets t
  where t.service_plant_id = sp.id
    and t.status in ('open', 'scheduled', 'in_progress')
) o on true
where (select can_manage_tickets());

revoke all on ticket_site_options from anon, authenticated, service_role;
grant select on ticket_site_options to authenticated;

-- ============ COLLECTION FOLLOW-UPS (2026-12-21) ============
-- The office's collection desk (/collections): what was done to collect a
-- sale's balance — a call and its outcome, a note, a promised payment day and
-- the next follow-up day. Office only (is_admin()), read and written; never
-- edited or deleted by a user (the history is the record): a follow-up goes
-- with its sale, and that cascade is logged like every delete. Who logged it
-- and when are stamped from the session.
create table collection_followups (
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references work_orders(id) on delete cascade,
  -- called | no_answer | promised | disputed | other
  outcome text not null,
  note text,
  -- The day the client promised to pay (a promise needs one).
  promised_on date,
  -- The day the office means to follow up again.
  next_followup_on date,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  -- The submission that logged it (the browser makes the id when the form
  -- opens): one row per submission. NULL when logged without one.
  request_id uuid,
  constraint collection_followups_outcome_valid
    check (outcome in ('called', 'no_answer', 'promised', 'disputed', 'other')),
  constraint collection_followups_note_valid
    check (note is null or (note = btrim(note) and char_length(note) between 1 and 1000)),
  constraint collection_followups_promise_dated
    check (outcome <> 'promised' or promised_on is not null),
  constraint collection_followups_other_noted
    check (outcome <> 'other' or note is not null)
);
comment on table collection_followups is
  'The office''s collection follow-ups on a sale''s balance: the outcome of a call, a note, a promised payment day and the next follow-up day. Office only; never edited or deleted (it goes with its sale, logged).';

create index idx_collection_followups_work_order
  on collection_followups (work_order_id, created_at desc);
create index idx_collection_followups_next
  on collection_followups (next_followup_on)
  where next_followup_on is not null;
create unique index uniq_collection_followups_request_id
  on collection_followups (request_id)
  where request_id is not null;
comment on column collection_followups.request_id is
  'The submission that logged the follow-up (made by the browser when the form opens): one row per submission. NULL for follow-ups logged without one (the build before 2026-12-21).';

-- Who logged it and when come from the session (a server context may give
-- its own, kept only when that person exists).
create or replace function stamp_collection_followup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();
    new.created_at := now();
  elsif new.created_by is not null
        and not exists (select 1 from profiles where id = new.created_by) then
    new.created_by := null;
  end if;
  return new;
end;
$$;
revoke execute on function stamp_collection_followup() from public, anon, authenticated;

create trigger t_collection_followups_stamp before insert on collection_followups
  for each row execute function stamp_collection_followup();

-- Only with its sale (users have no delete): logged like every delete.
create trigger t_collection_followups_log_delete after delete on collection_followups
  for each row execute function log_deletion();

alter table collection_followups enable row level security;

create policy collection_followups_select on collection_followups for select
  using ((select is_admin()));
create policy collection_followups_insert on collection_followups for insert
  with check ((select is_admin()));

revoke all on collection_followups from anon;
revoke update, delete, truncate on collection_followups from authenticated;
grant select, insert on collection_followups to authenticated;
grant select, insert, update, delete on collection_followups to service_role;

-- ---------------------------------------------------------------------------
-- 2. Each sale's latest follow-up
-- ---------------------------------------------------------------------------
create or replace view collection_followups_latest
with (security_invoker = true) as
select distinct on (f.work_order_id)
  f.id,
  f.work_order_id,
  f.outcome,
  f.note,
  f.promised_on,
  f.next_followup_on,
  f.created_by,
  p.full_name as created_by_name,
  f.created_at,
  count(*) over (partition by f.work_order_id) as followups
from collection_followups f
left join profiles p on p.id = f.created_by
order by f.work_order_id, f.created_at desc, f.id desc;

revoke all on collection_followups_latest from anon;
grant select on collection_followups_latest to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Follow-ups due (the dashboard tile)
-- ---------------------------------------------------------------------------
-- Live sales (a project, not cancelled or refunded) with a balance whose
-- latest follow-up names a next day: due today, or overdue.
create or replace function collection_followups_due()
returns table (due_today bigint, overdue bigint)
language sql stable security invoker set search_path = public as $$
  select
    count(*) filter (where l.next_followup_on = ist_today()),
    count(*) filter (where l.next_followup_on < ist_today())
  from collection_followups_latest l
  join work_orders_list w on w.id = l.work_order_id
  where l.next_followup_on <= ist_today()
    and w.project_id is not null
    and w.cancellation is null
    and w.balance_due > 0;
$$;
revoke execute on function collection_followups_due() from public, anon;
grant execute on function collection_followups_due() to authenticated, service_role;


-- ============ AGGREGATES (scalability) ============
-- Single aggregate queries instead of loading every row to count in the app.
-- SECURITY INVOKER: they respect the caller's RLS (a coordinator's call only
-- ever sums their own rows).
-- One pass over projects_list (2026-12-19): the KPIs read the view once, not
-- five times. Same figures as before (tests/integration/
-- dashboard-metrics-single-pass.test.ts compares it with the old body).
create or replace function dashboard_metrics()
returns table (
  total_work_orders bigint,
  pending_approvals bigint,
  active_projects bigint,
  commissioned bigint,
  open_tickets bigint,
  approved_pipeline numeric,
  commissioned_unpaid bigint,
  outstanding_amount numeric,
  feasibility_expiring bigint,
  feasibility_extension_cost numeric,
  incentive_pending numeric,
  cancelled_projects bigint,
  refunded_projects bigint,
  feasibility_expired bigint,
  documents_pending bigint,
  -- 2026-12-26: coordinators' requests waiting for approval (not open tickets).
  ticket_requests_pending bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  -- One pass over each source: projects_list (its ledger, team and incentive
  -- LATERALs) is read once, not five times. The figures are the 2026-12-17
  -- definition's (tests/integration/dashboard-metrics-single-pass.test.ts
  -- keeps that body and compares the two as every kind of user).
  with wo as (
    select
      count(*) as total,
      count(*) filter (where w.status = 'pending') as pending,
      sum(w.total_cost) filter (
        where w.status = 'approved'
          and not exists (
            select 1 from projects p
            where p.work_order_id = w.id and p.cancellation is not null)
      ) as pipeline
    from work_orders w
  ),
  pr as (
    select
      count(*) filter (where not p.is_completed and p.cancellation is null) as active,
      count(*) filter (where p.is_completed and p.cancellation is null) as commissioned,
      count(*) filter (where p.cancellation = 'cancelled') as cancelled,
      count(*) filter (where p.cancellation = 'refunded') as refunded
    from projects p
  ),
  pl as (
    select
      count(*) filter (where l.payment_pending) as unpaid,
      sum(l.balance_due) filter (where l.payment_pending) as outstanding,
      count(*) filter (
        where l.feasibility_days_left between 0 and feasibility_warning_days()
      ) as expiring,
      count(*) filter (where l.feasibility_expired) as expired,
      count(*) filter (where l.documents_pending) as documents
    from projects_list l
  )
  select
    wo.total::bigint,
    wo.pending::bigint,
    pr.active::bigint,
    pr.commissioned::bigint,
    (select count(*) from service_tickets
       where approval = 'approved'
         and status in ('open', 'scheduled', 'in_progress'))::bigint,
    coalesce(wo.pipeline, 0)::numeric,
    pl.unpaid::bigint,
    coalesce(pl.outstanding, 0)::numeric,
    pl.expiring::bigint,
    -- DEPRECATED: KSEB no longer renews a feasibility, so nothing is borne.
    0.00::numeric,
    -- Every coordinator's agreed incentive not yet paid out in instalments (a
    -- coordinator's call: their own).
    coalesce(
      (select sum(i.amount - coalesce((
                select sum(ip.amount) from coordinator_incentive_payments ip
                where ip.work_order_id = i.work_order_id
                  and ip.coordinator_id = i.coordinator_id), 0))
         from coordinator_incentives i
         join projects p on p.work_order_id = i.work_order_id
        where i.amount is not null), 0
    )::numeric,
    pr.cancelled::bigint,
    pr.refunded::bigint,
    pl.expired::bigint,
    pl.documents::bigint,
    (select count(*) from service_tickets where approval = 'pending')::bigint
  from wo, pr, pl;
$$;

-- Incentive totals per person (same signature). SECURITY INVOKER: a
-- coordinator's call only ever sums their own rows; the office may narrow to
-- one coordinator. A shared project counts once. paid = Σ instalments.
create or replace function incentive_summary(p_coordinator uuid default null)
returns table (
  projects bigint, pending_projects bigint,
  total numeric, paid numeric, pending numeric
)
language sql stable security invoker set search_path = public as $$
  select
    count(distinct i.work_order_id)::bigint,
    count(distinct i.work_order_id) filter (where ip.paid < i.amount)::bigint,
    coalesce(sum(i.amount), 0)::numeric,
    coalesce(sum(ip.paid), 0)::numeric,
    coalesce(sum(i.amount - ip.paid), 0)::numeric
  from coordinator_incentives i
  join projects p on p.work_order_id = i.work_order_id
  cross join lateral (
    select coalesce(sum(x.amount), 0) as paid
    from coordinator_incentive_payments x
    where x.work_order_id = i.work_order_id and x.coordinator_id = i.coordinator_id
  ) ip
  where i.amount is not null
    and (p_coordinator is null or i.coordinator_id = p_coordinator);
$$;

-- ============ RPCs ============
-- SECURITY DEFINER entry points with exactly the reach their callers need.
-- EXECUTE is revoked from PUBLIC/anon on each: they are for signed-in users.

-- A service engineer's worklist, with just enough site detail to do the job:
-- the BSS project's or the service-only plant's. Engineers get NO table access
-- to work_orders / projects / service_plants, so contract values, payments and
-- coordinator incentives never reach them. Filterable, orderable and paginated
-- by PostgREST like a view. Columns are only ever appended. The tickets are
-- the caller's only while they work as an engineer (ticket_select's rule): a
-- coordinator who also holds the engineer's role sees none here until they
-- switch.
create or replace function engineer_tickets()
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  status ticket_status,
  scheduled_date date,
  service_date date,
  nature_of_complaint text,
  created_at timestamptz,
  project_id uuid,
  client_name text,
  client_phone text,
  address text,
  plant_capacity text,
  consumer_number text,
  kseb_section text,
  -- 2026-12-18
  panel_brand text,
  inverter_brand text,
  commissioned_on date,
  plan_type plan_type,
  site_kind text,
  service_plant_id uuid,
  location_url text,
  consumer_key text,
  client_phone_digits text,
  installer text,
  site_completed boolean,
  consumer_digits text,
  -- 2026-12-21
  system_type text,
  panel_model text,
  panel_count integer,
  inverter_model text,
  has_battery boolean,
  battery_brand text,
  battery_model text,
  battery_capacity text,
  battery_count integer
)
language sql stable security definer set search_path = public as $$
  select
    t.id, t.ticket_no, t.ticket_type, t.status, t.scheduled_date,
    t.service_date, t.nature_of_complaint, t.created_at, t.project_id,
    coalesce(wo.client_name, sp.client_name),
    coalesce(wo.client_phone, sp.client_phone),
    coalesce(wo.address, sp.address),
    coalesce(wo.plant_capacity, sp.plant_capacity),
    coalesce(wo.consumer_number, sp.consumer_number),
    coalesce(wo.kseb_section, sp.kseb_section),
    coalesce(p.panel_brand, sp.panel_brand),
    coalesce(p.inverter_brand, sp.inverter_brand),
    case when t.project_id is not null
         then case when p.is_completed then (p.completed_at at time zone 'Asia/Kolkata')::date end
         else sp.installed_on
    end,
    wo.plan_type,
    case when t.project_id is not null then 'project'
         when t.service_plant_id is not null then 'service_plant'
    end,
    t.service_plant_id,
    coalesce(wo.location_url, sp.location_url),
    consumer_key(coalesce(wo.consumer_number, sp.consumer_number)),
    digits_only(coalesce(wo.client_phone, sp.client_phone)),
    case when t.project_id is not null then 'BSS' else sp.installer end,
    case when t.project_id is not null then p.is_completed
         when t.service_plant_id is not null then true
    end,
    digits_only(coalesce(wo.consumer_number, sp.consumer_number)),
    coalesce(p.system_type, sp.system_type),
    coalesce(p.panel_model, sp.panel_model),
    coalesce(p.panel_count, sp.panel_count),
    coalesce(p.inverter_model, sp.inverter_model),
    coalesce(p.has_battery, sp.has_battery),
    coalesce(p.battery_brand, sp.battery_brand),
    coalesce(p.battery_model, sp.battery_model),
    coalesce(p.battery_capacity, sp.battery_capacity),
    coalesce(p.battery_count, sp.battery_count)
  from service_tickets t
  left join projects p on p.id = t.project_id
  left join work_orders wo on wo.id = p.work_order_id
  left join service_plants sp on sp.id = t.service_plant_id
  where t.assigned_to = auth.uid() and (select is_service_engineer());
$$;
revoke execute on function engineer_tickets() from public, anon;
grant execute on function engineer_tickets() to authenticated, service_role;

-- The other tickets of a ticket's site (its BSS project or its service-only
-- plant), newest visit first, the last 10: what was found and done, by whom,
-- and the equipment the sheet recorded — never the charges. Keyed by a ticket
-- the caller may read (ticket_select's rule: the office and supervisors, the
-- engineer assigned while working as one, a coordinator of the project; and
-- server contexts), so nobody can list an arbitrary site; anything else reads
-- as no history. A ticket with no site has none. A coordinator's request that
-- is waiting or was rejected is listed as such for the desk and the
-- coordinators — how a repeat is spotted — and never for an engineer.
create or replace function ticket_site_history(p_ticket_id uuid)
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  status ticket_status,
  created_at timestamptz,
  scheduled_date date,
  service_date date,
  closed_at timestamptz,
  nature_of_complaint text,
  defects_found text,
  action_taken text,
  engineer_name text,
  sys_make text,
  sys_model text,
  sys_serial_no text,
  spv_make text,
  approval ticket_approval
)
language sql stable security definer set search_path = public as $$
  with anchor as (
    select a.id, a.project_id, a.service_plant_id
    from service_tickets a
    where a.id = p_ticket_id
      and (auth.uid() is null
           or (select can_manage_tickets())
           or (a.assigned_to = auth.uid() and (select is_service_engineer()))
           or a.project_id in (select my_project_ids()))
  )
  select
    t.id, t.ticket_no, t.ticket_type, t.status, t.created_at, t.scheduled_date,
    t.service_date, t.closed_at, t.nature_of_complaint, t.defects_found,
    t.action_taken, e.full_name, t.sys_make, t.sys_model, t.sys_serial_no,
    t.spv_make, t.approval
  from anchor a
  join service_tickets t
    on t.id <> a.id
   and (t.approval = 'approved' or not (select is_service_engineer()))
   and ((a.project_id is not null and t.project_id = a.project_id)
        or (a.service_plant_id is not null and t.service_plant_id = a.service_plant_id))
  left join profiles e on e.id = t.assigned_to
  order by coalesce(t.service_date, (t.created_at at time zone 'Asia/Kolkata')::date) desc,
           t.created_at desc,
           t.id
  limit 10;
$$;
revoke execute on function ticket_site_history(uuid) from public, anon;
grant execute on function ticket_site_history(uuid) to authenticated, service_role;

-- One site's card and its latest tickets, for the new-ticket form (2026-12-21).
-- Whoever may raise a ticket for the site (ticket_site_options' rule): the
-- office and supervisors any project or plant, a coordinator the projects of
-- their own sales. Anything else — or a site that is gone — is no row.
create or replace function ticket_site_card(p_kind text, p_id uuid)
returns table (
  kind text,
  id uuid,
  client_name text,
  client_phone text,
  address text,
  location_url text,
  consumer_number text,
  kseb_section text,
  plant_capacity text,
  plan_type plan_type,
  panel_brand text,
  inverter_brand text,
  installer text,
  commissioned_on date,
  site_completed boolean,
  cancellation project_cancellation,
  system_type text,
  panel_model text,
  panel_count integer,
  inverter_model text,
  has_battery boolean,
  battery_brand text,
  battery_model text,
  battery_capacity text,
  battery_count integer,
  notes text
)
language sql stable security definer set search_path = public as $$
  select
    'project'::text, pr.id, wo.client_name, wo.client_phone, wo.address,
    wo.location_url, wo.consumer_number, wo.kseb_section, wo.plant_capacity,
    wo.plan_type, pr.panel_brand, pr.inverter_brand, 'BSS'::text,
    case when pr.is_completed then (pr.completed_at at time zone 'Asia/Kolkata')::date end,
    pr.is_completed, pr.cancellation,
    pr.system_type, pr.panel_model, pr.panel_count, pr.inverter_model,
    pr.has_battery, pr.battery_brand, pr.battery_model, pr.battery_capacity,
    pr.battery_count, null::text
  from projects pr
  join work_orders wo on wo.id = pr.work_order_id
  where p_kind = 'project'
    and pr.id = p_id
    and ((select can_manage_tickets()) or pr.id in (select my_project_ids()))
  union all
  select
    'service_plant'::text, sp.id, sp.client_name, sp.client_phone, sp.address,
    sp.location_url, sp.consumer_number, sp.kseb_section, sp.plant_capacity,
    null::plan_type, sp.panel_brand, sp.inverter_brand, sp.installer,
    sp.installed_on, true, null::project_cancellation,
    sp.system_type, sp.panel_model, sp.panel_count, sp.inverter_model,
    sp.has_battery, sp.battery_brand, sp.battery_model, sp.battery_capacity,
    sp.battery_count, sp.notes
  from service_plants sp
  where p_kind = 'service_plant'
    and sp.id = p_id
    and (select can_manage_tickets());
$$;
revoke execute on function ticket_site_card(text, uuid) from public, anon;
grant execute on function ticket_site_card(text, uuid) to authenticated, service_role;

-- The site's latest 10 tickets, newest first: when, what for and how it
-- stands (never the sheet's charges). Same rule as ticket_site_card().
create or replace function ticket_site_tickets(p_kind text, p_id uuid)
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  status ticket_status,
  created_at timestamptz,
  scheduled_date date,
  service_date date,
  nature_of_complaint text,
  approval ticket_approval
)
language sql stable security definer set search_path = public as $$
  select
    t.id, t.ticket_no, t.ticket_type, t.status, t.created_at,
    t.scheduled_date, t.service_date, t.nature_of_complaint, t.approval
  from service_tickets t
  where (p_kind = 'project'
         and t.project_id = p_id
         and ((select can_manage_tickets()) or p_id in (select my_project_ids())))
     or (p_kind = 'service_plant'
         and t.service_plant_id = p_id
         and (select can_manage_tickets()))
  order by coalesce(t.service_date, (t.created_at at time zone 'Asia/Kolkata')::date) desc,
           t.created_at desc,
           t.id
  limit 10;
$$;
revoke execute on function ticket_site_tickets(text, uuid) from public, anon;
grant execute on function ticket_site_tickets(text, uuid) to authenticated, service_role;

-- ---- Coordinators' requests: approve, reject, the waiting list (2026-12-26) ----
-- The only way a request is decided. SECURITY DEFINER: who may is checked here
-- (the office and supervisors, in the role they are working in), the row is
-- locked so two people deciding at once cannot both succeed, and who decided
-- and when come from the session, never from the request. A supervisor who
-- raised the request while working as a coordinator does not decide it; the
-- office may.

-- Locks the request and refuses whoever may not decide it (internal).
create or replace function lock_ticket_request(p_ticket_id uuid)
returns service_tickets language plpgsql security definer set search_path = public as $$
declare
  v_ticket service_tickets;
begin
  if auth.uid() is null or not can_manage_tickets() then
    raise exception 'Only a supervisor or the office can approve or reject a request'
      using errcode = '42501';
  end if;
  select * into v_ticket from service_tickets where id = p_ticket_id for update;
  if not found then
    raise exception 'This request no longer exists.';
  end if;
  if v_ticket.created_by = auth.uid() and not is_admin() then
    raise exception 'You raised this request, so another supervisor or the office must decide it.'
      using errcode = '42501';
  end if;
  return v_ticket;
end;
$$;
revoke execute on function lock_ticket_request(uuid) from public, anon, authenticated, service_role;

-- Approve a request: it becomes a service job, with an engineer and a visit
-- date when they are given (guard_service_ticket checks who may hold it). A
-- rejected request can be approved after all — p_was_rejected says the caller
-- knows it was, so an approval never quietly undoes a rejection made a moment
-- before. The rejection stays in the audit log.
create or replace function approve_ticket_request(
  p_ticket_id uuid,
  p_assigned_to uuid default null,
  p_scheduled_date date default null,
  p_was_rejected boolean default false
)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_ticket service_tickets := lock_ticket_request(p_ticket_id);
  v_by text := coalesce((select full_name from profiles where id = v_ticket.approval_by), 'someone else');
begin
  if v_ticket.approval = 'approved' then
    if v_ticket.approval_at is null then
      raise exception 'This ticket does not need approval.';
    end if;
    raise exception 'This request was already approved by %.', v_by;
  end if;
  if v_ticket.approval = 'rejected' and not coalesce(p_was_rejected, false) then
    raise exception 'This request was already rejected by %.', v_by;
  end if;
  if v_ticket.project_id is null then
    raise exception 'The project of this request was deleted, so it cannot be approved.';
  end if;

  update service_tickets
     set approval = 'approved',
         approval_by = auth.uid(),
         approval_at = now(),
         rejection_reason = null,
         status = case when p_scheduled_date is null then 'open' else 'scheduled' end::ticket_status,
         assigned_to = p_assigned_to,
         scheduled_date = p_scheduled_date
   where id = p_ticket_id;
end;
$$;
revoke execute on function approve_ticket_request(uuid, uuid, date, boolean) from public, anon, service_role;
grant execute on function approve_ticket_request(uuid, uuid, date, boolean) to authenticated;

-- Reject a request that is waiting, with the reason the coordinator reads. It
-- is kept, cancelled; nothing deletes it.
create or replace function reject_ticket_request(p_ticket_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_ticket service_tickets := lock_ticket_request(p_ticket_id);
  v_by text := coalesce((select full_name from profiles where id = v_ticket.approval_by), 'someone else');
  v_reason text := btrim(coalesce(p_reason, ''), E' \t\r\n');
begin
  if v_ticket.approval = 'approved' then
    if v_ticket.approval_at is null then
      raise exception 'This ticket does not need approval.';
    end if;
    raise exception 'This request was already approved by %.', v_by;
  end if;
  if v_ticket.approval = 'rejected' then
    raise exception 'This request was already rejected by %.', v_by;
  end if;
  if char_length(v_reason) not between 1 and 500 then
    raise exception 'Give the reason for rejecting, in 500 characters or fewer.'
      using errcode = '22023';
  end if;

  update service_tickets
     set approval = 'rejected',
         approval_by = auth.uid(),
         approval_at = now(),
         rejection_reason = v_reason,
         status = 'cancelled'
   where id = p_ticket_id;
end;
$$;
revoke execute on function reject_ticket_request(uuid, text) from public, anon, service_role;
grant execute on function reject_ticket_request(uuid, text) to authenticated;

-- The requests waiting for a decision, the longest wait first: who raised it
-- and when, the client and how to call them, the complaint, how many of that
-- person's requests were rejected before, and the plant's other latest tickets
-- and requests (site_tickets, the last 3 of site_ticket_count) — a repeat shows.
-- The office and supervisors only; no charges.
create or replace function ticket_requests_waiting()
returns table (
  id uuid,
  ticket_no text,
  ticket_type ticket_type,
  created_at timestamptz,
  nature_of_complaint text,
  project_id uuid,
  client_name text,
  client_phone text,
  address text,
  plant_capacity text,
  created_by uuid,
  created_by_name text,
  rejected_before integer,
  site_ticket_count integer,
  site_tickets jsonb
)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not can_manage_tickets() then
    raise exception 'Only a supervisor or the office can see the requests waiting for approval'
      using errcode = '42501';
  end if;
  return query
    select
      t.id, t.ticket_no, t.ticket_type, t.created_at, t.nature_of_complaint,
      t.project_id, wo.client_name, wo.client_phone, wo.address, wo.plant_capacity,
      t.created_by, creator.full_name,
      (select count(*) from service_tickets r
        where r.created_by = t.created_by and r.approval = 'rejected')::integer,
      (select count(*) from service_tickets o
        where o.project_id = t.project_id and o.id <> t.id)::integer,
      coalesce((
        select jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id)
        from (
          select o.id, o.ticket_no, o.ticket_type, o.status, o.approval, o.created_at,
                 o.service_date, o.nature_of_complaint
          from service_tickets o
          where o.project_id = t.project_id and o.id <> t.id
          order by o.created_at desc, o.id
          limit 3
        ) x), '[]'::jsonb)
    from service_tickets t
    left join projects pr on pr.id = t.project_id
    left join work_orders wo on wo.id = pr.work_order_id
    left join profiles creator on creator.id = t.created_by
    where t.approval = 'pending'
    order by t.created_at, t.id;
end;
$$;
revoke execute on function ticket_requests_waiting() from public, anon, service_role;
grant execute on function ticket_requests_waiting() to authenticated;

-- A ticket the role the caller works in cannot see may be one another role
-- they HOLD can: a ticket link from a notification (they go to every role a
-- person holds) opened in the wrong role. Which role, so the ticket page can
-- offer the switch: the engineer's when the ticket is assigned to them (their
-- job), else the supervisor's (the whole desk), else the coordinator's when
-- it is on one of their clients' projects — each as ticket_select shows it in
-- that role. NULL when the role worked in already shows it, when no other
-- role held would, and for anything else (no such ticket, signed out): the
-- page then shows the ticket, or not found. Only a role comes back, never
-- anything of the ticket.
create or replace function ticket_switch_role(p_ticket_id uuid)
returns user_role
language sql stable security definer set search_path = public as $$
  with seen_as as (
    select r.pref, r.role, r.role = me.role as working
    from profiles me
    join service_tickets t on t.id = p_ticket_id
    cross join lateral (values
      (1, 'service_engineer'::user_role, t.assigned_to = me.id),
      (2, 'supervisor'::user_role, true),
      (2, 'admin'::user_role, true),
      (2, 'superadmin'::user_role, true),
      (3, 'coordinator'::user_role,
         t.project_id is not null and t.project_id in (select my_project_ids()))
    ) as r (pref, role, sees)
    where me.id = auth.uid()
      and r.sees
      and r.role = any (me.roles)
  )
  select s.role
  from seen_as s
  where not exists (select 1 from seen_as w where w.working)
  order by s.pref
  limit 1;
$$;
revoke execute on function ticket_switch_role(uuid) from public, anon;
grant execute on function ticket_switch_role(uuid) to authenticated;

-- Live commissioned plants per panel and inverter brand: the ticket filters,
-- the services report's "Complaints by brand" and the brand suggestions. One
-- brand typed in two cases is one row, shown in its most common spelling. The
-- office and supervisors (and server contexts); nobody else.
create or replace function equipment_brand_stats()
returns table (kind text, brand text, plants bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is not null and not can_manage_tickets() then
    raise exception 'Only the office and supervisors can read the brand figures'
      using errcode = '42501';
  end if;
  return query
    select 'panel'::text, mode() within group (order by p.panel_brand), count(*)::bigint
    from projects p
    where p.is_completed and p.cancellation is null and p.panel_brand is not null
    group by lower(p.panel_brand)
    union all
    select 'inverter'::text, mode() within group (order by p.inverter_brand), count(*)::bigint
    from projects p
    where p.is_completed and p.cancellation is null and p.inverter_brand is not null
    group by lower(p.inverter_brand)
    order by 1, 3 desc, 2;
end;
$$;
revoke execute on function equipment_brand_stats() from public, anon;
grant execute on function equipment_brand_stats() to authenticated, service_role;

-- Every brand on record, on BSS projects (whatever their status) and on
-- service-only plants: what a typed brand is matched against, so one brand
-- keeps one spelling from its first plant on. The office and supervisors (and
-- server contexts); nobody else.
create or replace function equipment_brands()
returns table (kind text, brand text)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is not null and not can_manage_tickets() then
    raise exception 'Only the office and supervisors can read the brand figures'
      using errcode = '42501';
  end if;
  return query
    select 'panel'::text, p.panel_brand from projects p where p.panel_brand is not null
    union
    select 'panel'::text, s.panel_brand from service_plants s where s.panel_brand is not null
    union
    select 'inverter'::text, p.inverter_brand from projects p where p.inverter_brand is not null
    union
    select 'inverter'::text, s.inverter_brand from service_plants s where s.inverter_brand is not null
    order by 1, 2;
end;
$$;
revoke execute on function equipment_brands() from public, anon;
grant execute on function equipment_brands() to authenticated, service_role;

-- Records a panel and/or inverter brand missing on a ticket's site (its BSS
-- project or service-only plant) and returns the site's brands. A brand on
-- record is never overwritten; a typed brand is tidied (spaces) and takes the
-- spelling of a brand on record that matches it whatever its case (the one
-- with capitals and small letters first, then in capitals, then in small
-- letters, as recordedBrandsOf() orders them). The office and supervisors,
-- and the engineer the ticket is assigned to while working as one (and server
-- contexts); a ticket the caller may not work on reads as refused.
create or replace function fill_site_equipment(
  p_ticket_id uuid,
  p_panel text default null,
  p_inverter text default null
)
returns table (panel_brand text, inverter_brand text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_project uuid;
  v_plant uuid;
  v_panel text := nullif(btrim(regexp_replace(coalesce(p_panel, ''), '\s+', ' ', 'g')), '');
  v_inverter text := nullif(btrim(regexp_replace(coalesce(p_inverter, ''), '\s+', ' ', 'g')), '');
begin
  select t.project_id, t.service_plant_id
    into v_project, v_plant
  from service_tickets t
  where t.id = p_ticket_id
    and (auth.uid() is null
         or can_manage_tickets()
         or (t.assigned_to = auth.uid() and is_service_engineer()));
  if not found then
    raise exception 'Only the service desk or the engineer on this ticket can record the plant''s brands'
      using errcode = '42501';
  end if;
  if v_project is null and v_plant is null then
    raise exception 'This ticket is not linked to a plant' using errcode = '22023';
  end if;
  if char_length(v_panel) > 80 or char_length(v_inverter) > 80 then
    raise exception 'A brand can be at most 80 characters' using errcode = '23514';
  end if;

  select coalesce((
    select k.brand
    from (
      select p.panel_brand as brand from projects p where p.panel_brand is not null
      union
      select s.panel_brand from service_plants s where s.panel_brand is not null
    ) k
    where lower(regexp_replace(k.brand, '\s+', ' ', 'g')) = lower(v_panel)
    order by case when k.brand <> lower(k.brand) and k.brand <> upper(k.brand) then 0
                  when k.brand <> lower(k.brand) then 1
                  else 2 end,
             k.brand
    limit 1), v_panel)
    into v_panel;
  select coalesce((
    select k.brand
    from (
      select p.inverter_brand as brand from projects p where p.inverter_brand is not null
      union
      select s.inverter_brand from service_plants s where s.inverter_brand is not null
    ) k
    where lower(regexp_replace(k.brand, '\s+', ' ', 'g')) = lower(v_inverter)
    order by case when k.brand <> lower(k.brand) and k.brand <> upper(k.brand) then 0
                  when k.brand <> lower(k.brand) then 1
                  else 2 end,
             k.brand
    limit 1), v_inverter)
    into v_inverter;

  if v_project is not null then
    update projects p
       set panel_brand = coalesce(p.panel_brand, v_panel),
           inverter_brand = coalesce(p.inverter_brand, v_inverter)
     where p.id = v_project
       and ((p.panel_brand is null and v_panel is not null)
            or (p.inverter_brand is null and v_inverter is not null));
    return query
      select p.panel_brand, p.inverter_brand from projects p where p.id = v_project;
  else
    update service_plants s
       set panel_brand = coalesce(s.panel_brand, v_panel),
           inverter_brand = coalesce(s.inverter_brand, v_inverter)
     where s.id = v_plant
       and ((s.panel_brand is null and v_panel is not null)
            or (s.inverter_brand is null and v_inverter is not null));
    return query
      select s.panel_brand, s.inverter_brand from service_plants s where s.id = v_plant;
  end if;
end;
$$;
revoke execute on function fill_site_equipment(uuid, text, text) from public, anon;
grant execute on function fill_site_equipment(uuid, text, text) to authenticated, service_role;

-- The only write path for who shares a sale. Office (or a server context): any
-- list. The first coordinator of a PENDING work order: add partners only
-- (appended; nobody removed or reordered), and only people who hold the
-- coordinator role — office accounts (an office role is held alone) join a sale
-- through the office. Everyone on it must hold coordinator or an office role.
-- Returns who was added / removed.
create or replace function set_work_order_coordinators(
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
revoke execute on function set_work_order_coordinators(uuid, uuid[]) from public, anon;
grant execute on function set_work_order_coordinators(uuid, uuid[]) to authenticated, service_role;

-- Accounts that can own a sale (they hold coordinator or an office role), for
-- the partner picker and filters. Names and each person's highest-ranked role
-- only (no e-mail, no phone). Engineers get nothing; a server context
-- (service role, no auth.uid()) gets the full list.
create or replace function coordinator_directory()
returns table (id uuid, full_name text, role user_role)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, ranked_role(p.roles)
  from profiles p
  where p.roles && '{coordinator,admin,superadmin}'::user_role[]
    and (auth.uid() is null
         or current_user_role()::text in ('coordinator', 'admin', 'superadmin'))
  order by p.full_name, p.id;
$$;
revoke execute on function coordinator_directory() from public, anon;
grant execute on function coordinator_directory() to authenticated, service_role;

-- Every account with its login e-mail and highest-ranked role, for the
-- importer's name matching (engineers included so a row can say "X is a
-- service engineer"; someone who also holds coordinator is reported as a
-- coordinator). Office only.
create or replace function account_directory()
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
revoke execute on function account_directory() from public, anon;
grant execute on function account_directory() to authenticated, service_role;

-- Deletes the given sales in one statement (all or nothing) and returns the ids
-- that went. SECURITY INVOKER: wo_delete decides, so a caller who may not
-- delete removes nothing and gets '{}'. Ids that are already gone are skipped.
create or replace function delete_work_orders(p_ids uuid[])
returns uuid[] language plpgsql security invoker set search_path = public as $$
declare
  v_deleted uuid[];
begin
  if cardinality(p_ids) > 500 then
    raise exception 'At most 500 sales can be deleted at once' using errcode = '22023';
  end if;
  with gone as (
    delete from work_orders w where w.id = any (p_ids) returning w.id
  )
  select coalesce(array_agg(gone.id), '{}') into v_deleted from gone;
  return v_deleted;
end;
$$;
revoke execute on function delete_work_orders(uuid[]) from public, anon;
grant execute on function delete_work_orders(uuid[]) to authenticated, service_role;

-- "Delete an incentive": the agreed amount and every instalment paid against
-- it. The incentive row itself belongs to the membership and stays, with no
-- amount. Office only (can_delete()). The instalments are logged by their own
-- trigger; the agreed amount is logged here, since no row is deleted for it.
create or replace function delete_coordinator_incentive(
  p_work_order_id uuid,
  p_coordinator_id uuid
)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_row coordinator_incentives;
begin
  if not can_delete() then
    raise exception 'Only the office can delete an incentive' using errcode = '42501';
  end if;

  select * into v_row
  from coordinator_incentives i
  where i.work_order_id = p_work_order_id and i.coordinator_id = p_coordinator_id
  for update;
  if not found then
    raise exception 'That incentive was not found' using errcode = 'P0002';
  end if;

  -- Instalments first: the agreed amount can never drop below what has been
  -- paid out of it.
  delete from coordinator_incentive_payments p
  where p.work_order_id = p_work_order_id and p.coordinator_id = p_coordinator_id;

  if v_row.amount is not null then
    insert into deleted_records (table_name, record_id, snapshot, deleted_by, deleted_by_name)
    select 'coordinator_incentives',
           p_work_order_id::text || ':' || p_coordinator_id::text,
           to_jsonb(v_row), p.id, p.full_name
    from profiles p
    where p.id = auth.uid();
  end if;

  -- No amount, no paid date (coordinator_incentives_paid_needs_amount).
  update coordinator_incentives i
     set amount = null, paid_on = null
   where i.work_order_id = p_work_order_id and i.coordinator_id = p_coordinator_id;
end;
$$;
revoke execute on function delete_coordinator_incentive(uuid, uuid) from public, anon;
grant execute on function delete_coordinator_incentive(uuid, uuid) to authenticated, service_role;

-- The latest deletes, newest first: the tx of each (at most 200), so that
-- Recently deleted reads every row of a delete, however many one bulk
-- clean-up logged. SECURITY INVOKER: the log's own policy decides, so anyone
-- who may not read it gets nothing.
create or replace function recent_deletion_txs(p_limit int default 50)
returns setof bigint language sql stable security invoker set search_path = public as $$
  select r.tx
  from deleted_records r
  group by r.tx
  order by max(r.deleted_at) desc, max(r.id) desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;
revoke execute on function recent_deletion_txs(int) from public, anon;
grant execute on function recent_deletion_txs(int) to authenticated, service_role;

-- Marks the caller's own notifications read; NULL = every unread one.
create or replace function mark_notifications_read(p_ids uuid[] default null)
returns integer language plpgsql security definer set search_path = public as $$
declare
  affected integer;
begin
  update notifications
     set read_at = now()
   where recipient_id = auth.uid()
     and read_at is null
     and (p_ids is null or id = any (p_ids));
  get diagnostics affected = row_count;
  return affected;
end;
$$;
revoke execute on function mark_notifications_read(uuid[]) from public, anon;
grant execute on function mark_notifications_read(uuid[]) to authenticated, service_role;

-- The notification fan-out's only write path (server code, service role only).
-- A row with a dedupe_key is written only when this call claims its key in
-- notification_dedupe, so an alert the user has since cleared from their inbox
-- is not sent again; rows without a key are always written. Claims and rows
-- land in one statement. Returns the rows written: the recipients to push to.
create or replace function insert_notifications(p_rows jsonb)
returns table (id uuid, recipient_id uuid)
language sql security definer set search_path = public as $$
  with incoming as (
    select r.*
    from jsonb_to_recordset(p_rows)
      as r (recipient_id uuid, type text, title text, body text, link text, dedupe_key text)
  ),
  claimed as (
    insert into notification_dedupe (recipient_id, dedupe_key)
    select distinct i.recipient_id, i.dedupe_key
    from incoming i
    where i.dedupe_key is not null
    on conflict do nothing
    returning notification_dedupe.recipient_id, notification_dedupe.dedupe_key
  )
  insert into notifications (recipient_id, type, title, body, link, dedupe_key)
  select i.recipient_id, i.type, i.title, i.body, i.link, i.dedupe_key
  from incoming i
  where i.dedupe_key is null
     or exists (
       select 1 from claimed c
       where c.recipient_id = i.recipient_id and c.dedupe_key = i.dedupe_key
     )
  -- A repeat within one batch, or a row written straight into the inbox.
  on conflict (recipient_id, dedupe_key) do nothing
  returning notifications.id, notifications.recipient_id;
$$;
revoke execute on function insert_notifications(jsonb) from public, anon, authenticated;
grant execute on function insert_notifications(jsonb) to service_role;

-- Upserts a browser's push endpoint and (re)assigns it to the caller. Only a
-- real push service is accepted — every notification makes the server POST to
-- each endpoint, so anything else would let a user aim those requests at a
-- host of their choosing — and a user keeps their 10 most recently seen
-- devices. Mirrored in lib/domain/notification-input.ts.
create or replace function register_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_host text;
begin
  if auth.uid() is null then
    raise exception 'Sign in to enable notifications' using errcode = '42501';
  end if;

  -- The authority must be a plain host name, optionally with :443.
  v_host := substring(
    lower(substring(p_endpoint from '^https://([^/?#]*)'))
    from '^([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::443)?$'
  );
  if v_host is null
     or length(p_endpoint) > 2048
     or not (
       v_host in ('fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com')
       or v_host ~ '\.(push\.apple\.com|notify\.windows\.com|push\.services\.mozilla\.com)$'
     )
     or coalesce(length(p_p256dh), 0) not between 1 and 512
     or coalesce(length(p_auth), 0) not between 1 and 512 then
    raise exception 'Invalid push subscription' using errcode = '22023';
  end if;

  insert into push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id      = excluded.user_id,
        p256dh       = excluded.p256dh,
        auth         = excluded.auth,
        user_agent   = excluded.user_agent,
        last_seen_at = now()
  returning id into v_id;

  delete from push_subscriptions
   where id in (
     select id from push_subscriptions
      where user_id = auth.uid()
      order by last_seen_at desc, created_at desc, id desc
      offset 10
   );

  return v_id;
end;
$$;

create or replace function unregister_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from push_subscriptions
  where endpoint = p_endpoint and user_id = auth.uid();
$$;

revoke execute on function register_push_subscription(text, text, text, text) from public, anon;
revoke execute on function unregister_push_subscription(text) from public, anon;
grant execute on function register_push_subscription(text, text, text, text) to authenticated, service_role;
grant execute on function unregister_push_subscription(text) to authenticated, service_role;

-- Bulk project import (onboarding CSV), atomic per row. Takes rows the app has
-- already validated and normalised (lib/domain/import.ts); for each row, inside
-- its own subtransaction: resolves who shares the sale (people who hold
-- coordinator or an office role), optionally skips an
-- existing consumer number, inserts the approved work order, its extra
-- coordinators and its project (the trigger seeds the plan's milestones),
-- advances the milestones to the requested stage, sets the cancellation, the
-- incentives (agreed amount first, then each dated instalment) and records
-- every payment in the ledger. Office only; runs with the caller's identity for
-- payments.recorded_by and cancelled_by. Concurrent imports run one after the
-- other. A commissioning date the sheet does not give stays unknown — it is
-- never invented.
-- Row (JSON): row_no, client_name, client_phone, address, plant_capacity (the
-- plan label), plan_type, total_cost, advance_amount, advance_method,
-- advance_paid_on, advance_reference, order_date, coordinator_ids
-- (1..max_sale_coordinators(), first = first coordinator), current_stage,
-- is_completed, commissioned_on, consumer_number, kseb_section, financing_type,
-- loan_bank_name, notes, feasibility_date, cancellation, cancelled_on,
-- cancellation_remarks, site_survey_on (solar only), incentives [{coordinator_id, amount (the agreed total),
-- payments [{amount, paid_on, note}]}] (or the v3 element {coordinator_id,
-- amount, paid_on}: one instalment for the whole amount), payments [{amount,
-- paid_on, method, purpose (contract | kseb_fees | refund | write_off), reference,
-- notes, paid_by_office}] (a write_off's reason is its notes, or its reference
-- when notes is blank; refund and write-off caps are the app's checks).
-- Still accepted from the previous builds: coordinator_email (blank = the
-- default coordinator), coordinator_incentive and incentive_paid_on (its only
-- coordinator's; refused on a shared sale — use incentives).
create or replace function import_projects(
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
  v_survey date;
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
      v_survey := nullif(r->>'site_survey_on', '')::date;
      v_completed := coalesce((r->>'is_completed')::boolean, false);
      v_cancellation := nullif(r->>'cancellation', '')::project_cancellation;
      v_cancelled_on := nullif(r->>'cancelled_on', '')::date;
      v_remarks := nullif(btrim(r->>'cancellation_remarks'), '');
      if v_plan = 'custom' and v_feasibility is not null then
        raise exception 'A custom plan has no KSEB feasibility date';
      end if;
      if v_plan = 'custom' and v_survey is not null then
        raise exception 'A custom plan has no site survey date';
      end if;
      if v_plan = 'custom' and nullif(r->>'system_type', '') is not null then
        raise exception 'A custom plan has no system type';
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
        kseb_section, financing_type, loan_bank_name, notes, site_survey_on,
        system_type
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
        nullif(btrim(r->>'notes'), ''),
        v_survey,
        nullif(r->>'system_type', '')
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
      -- The survey and the feasibility clearance are no longer steps (the
      -- previous build still names them): the project starts at its portal
      -- registration.
      if v_stage in ('site_feasibility_survey', 'kseb_feasibility_clearance') then
        v_stage := 'kseb_portal_registration';
      end if;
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

revoke execute on function import_projects(jsonb, uuid, boolean) from public, anon;
grant execute on function import_projects(jsonb, uuid, boolean) to authenticated, service_role;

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

-- ============ AUDIT LOG ============
-- Who changed what, to which value, and when (docs/AUDIT.md). One generic
-- AFTER row trigger on every audited table writes to the append-only,
-- monthly-partitioned audit_log; Super Admin read only; fail closed.
-- Migrations 20261222120000_audit_log.sql and 20261222120100_audit_triggers.sql.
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

-- ---- Which tables are audited (the one attach list) ----
select audit_ensure_partitions(3);

-- Noise left out of every table: updated_at (touched on every write). On top:
--   projects            stage_entered_at (kept by trigger from current_stage, which IS
--                       logged; no signed-in caller can write it), the legacy copies of the first coordinator and of their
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

-- ============ REALTIME ============
-- Live bell: stream inbox inserts to the recipient (Realtime applies the
-- SELECT RLS). Guarded so the script also runs where the publication is absent.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public' and tablename = 'notifications'
     ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;
