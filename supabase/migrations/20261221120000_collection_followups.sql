-- ============================================================================
-- BSS Solar — The collection desk's follow-ups (2026-12-21)
-- ----------------------------------------------------------------------------
-- 1. collection_followups: what the office did to collect a sale's balance —
--    a call and its outcome (called / no answer / promised / disputed /
--    other), a note, the day the client promised to pay and the day to
--    follow up next. Office only (is_admin()), read and written; nobody
--    edits or deletes one (the history is the record). Who logged it and when
--    are stamped from the session. A follow-up goes with its sale when the
--    sale is deleted, and that cascade is logged like every delete.
--
-- 2. collection_followups_latest: each sale's latest follow-up, with how many
--    there are and who logged it (SECURITY INVOKER: the office's RLS).
--
-- 3. collection_followups_due(): how many live sales with a balance have
--    their next follow-up due today, and how many are overdue — the
--    dashboard's tile, in one query (the caller's RLS: zero for anyone but
--    the office).
--
-- Expand-only: a new table, view and function; the previous build never
-- names them. Idempotent; safe to re-run.
-- ============================================================================

begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The follow-ups
-- ---------------------------------------------------------------------------
create table if not exists public.collection_followups (
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references public.work_orders(id) on delete cascade,
  -- called | no_answer | promised | disputed | other
  outcome text not null,
  note text,
  -- The day the client promised to pay (a promise needs one).
  promised_on date,
  -- The day the office means to follow up again.
  next_followup_on date,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint collection_followups_outcome_valid
    check (outcome in ('called', 'no_answer', 'promised', 'disputed', 'other')),
  constraint collection_followups_note_valid
    check (note is null or (note = btrim(note) and char_length(note) between 1 and 1000)),
  constraint collection_followups_promise_dated
    check (outcome <> 'promised' or promised_on is not null),
  constraint collection_followups_other_noted
    check (outcome <> 'other' or note is not null)
);
comment on table public.collection_followups is
  'The office''s collection follow-ups on a sale''s balance: the outcome of a call, a note, a promised payment day and the next follow-up day. Office only; never edited or deleted (it goes with its sale, logged).';

create index if not exists idx_collection_followups_work_order
  on public.collection_followups (work_order_id, created_at desc);
create index if not exists idx_collection_followups_next
  on public.collection_followups (next_followup_on)
  where next_followup_on is not null;

-- Who logged it and when come from the session (a server context may give
-- its own, kept only when that person exists).
create or replace function public.stamp_collection_followup()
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
revoke execute on function public.stamp_collection_followup() from public, anon, authenticated;

drop trigger if exists t_collection_followups_stamp on public.collection_followups;
create trigger t_collection_followups_stamp before insert on public.collection_followups
  for each row execute function public.stamp_collection_followup();

-- Only with its sale (users have no delete): logged like every delete.
drop trigger if exists t_collection_followups_log_delete on public.collection_followups;
create trigger t_collection_followups_log_delete after delete on public.collection_followups
  for each row execute function public.log_deletion();

alter table public.collection_followups enable row level security;

drop policy if exists collection_followups_select on public.collection_followups;
create policy collection_followups_select on public.collection_followups for select
  using ((select is_admin()));
drop policy if exists collection_followups_insert on public.collection_followups;
create policy collection_followups_insert on public.collection_followups for insert
  with check ((select is_admin()));

revoke all on public.collection_followups from anon;
revoke update, delete, truncate on public.collection_followups from authenticated;
grant select, insert on public.collection_followups to authenticated;
grant select, insert, update, delete on public.collection_followups to service_role;

-- ---------------------------------------------------------------------------
-- 2. Each sale's latest follow-up
-- ---------------------------------------------------------------------------
create or replace view public.collection_followups_latest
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
from public.collection_followups f
left join public.profiles p on p.id = f.created_by
order by f.work_order_id, f.created_at desc, f.id desc;

revoke all on public.collection_followups_latest from anon;
grant select on public.collection_followups_latest to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Follow-ups due (the dashboard tile)
-- ---------------------------------------------------------------------------
-- Live sales (a project, not cancelled or refunded) with a balance whose
-- latest follow-up names a next day: due today, or overdue.
create or replace function public.collection_followups_due()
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
revoke execute on function public.collection_followups_due() from public, anon;
grant execute on function public.collection_followups_due() to authenticated, service_role;

commit;
