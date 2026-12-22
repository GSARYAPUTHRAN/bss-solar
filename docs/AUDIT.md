# The audit log

Who changed what, to which value, and when. Built so that when two people disagree
about a change, the owner can state exactly which account made it, at what time
(to the second, India time), and the value before and after.

- **Where:** the app's **Audit log** page (`/audit`), visible to the **Super Admin
  only**. Nobody else sees the menu entry, the page, the downloads, or a single
  row through the API (the database itself refuses them).
- **How:** the database records every change by itself, with a trigger on each
  business table. No screen, server action, import or later code can skip it.
- **Migrations:** `supabase/migrations/20261222120000_audit_log.sql` (the log and
  its functions) and `20261222120100_audit_triggers.sql` (which tables are audited).

## What is recorded

Every **insert, update and delete** on these tables:

| Table | In the app | Notes |
| --- | --- | --- |
| `work_orders` | Sale | client, plan, money terms, status, KSEB details |
| `work_order_coordinators` | Sale coordinator | who is on a sale, in which order |
| `projects` | Project | stage, completion, cancellation, equipment, documents |
| `project_milestones` | Step | the empty steps created with a project are not logged on their own; their first change is (and one removed still empty, with its project, is not logged either) |
| `payments` | Payment | every ledger entry: payments, refunds, write-offs, KSEB fees |
| `coordinator_incentives` | Incentive | the empty placeholder opened with each coordinator is not logged; setting the amount is |
| `coordinator_incentive_payments` | Incentive payment | instalments |
| `service_tickets` | Ticket | assignment, status, schedule, readings, charges; a coordinator's request approved or rejected, with the reason |
| `service_plants` | Plant | service-only plants |
| `collection_followups` | Follow-up | the collection desk |
| `profiles` | Team member | name, phone, roles, the role worked in (switching roles shows here). No secrets live in this table. |

For each change: the time (`at`, microseconds, shown in IST with seconds), the
**account** (`actor_id`, plus the name and role it had at that moment, kept even if the
account is later deleted), **through what** (`source`: `app` = a signed-in person,
`service` = the app's server, `cron` = the daily job, `sql` = a direct database
connection, `auth` = the sign-in service), the table and record id, a readable label
(the client's name, the ticket number, the member's name), the sale the row belongs to,
and the **values**: for an update only the columns that changed, as `{column: {old, new}}`;
for an insert or delete the row's filled-in columns. Rows written together share a
transaction number (`txid`); a delete's full snapshot is also in `deleted_records`
under the same number (`deleted_records.tx`).

Also recorded, as **events** (`operation = 'EVENT'`):

| Event | When |
| --- | --- |
| `audit.enabled` | once, when the log was switched on (nothing before it exists — there is no back-fill) |
| `auth.login` | a successful sign-in (failed attempts are not) |
| `team.member_created`, `team.member_deleted` | an account made or removed on the Team page, naming who did it |
| `team.credentials_changed` | an e-mail, password or name changed on the Team page — *which* fields, never the values; for a password, whether the account's open sessions were ended |
| `import.started`, `import.finished` | a bulk import, with its row counts (every row it wrote is logged as well) |
| `export.csv`, `export.csv.done`, `export.report` | every download and evidence report from the audit page, with the filters, row count and SHA-256 |
| `cron.daily` | the daily job's run |
| `data.wiped`, `data.reset` | the wipe/reset scripts, with how many rows each table lost (and, for a reset, which accounts) |
| `audit.month_dropped` | an old month removed by the owner (below) |

### What is not recorded (and why)

- `notifications`, `notification_dedupe` — derived inbox rows written from events the
  log already holds; high volume.
- `push_subscriptions` — device endpoints and push keys (secrets).
- `deleted_records` — the deletion log itself (and every delete is already in the audit log).
- `updated_at` columns and other derived columns (`work_orders.plant_capacity_kw`,
  `projects.stage_entered_at` — which the database keeps and no signed-in person can
  write —, the legacy copies on `projects` of the first coordinator
  and their incentive, `updated_by` — which is simply the person already recorded). A
  change to only these records nothing.
- **Reads.** Who *looked* at what is not logged (it would multiply the volume for little
  value).
- **Failed sign-ins, sign-outs, password resets by e-mail link** — they happen inside
  Supabase Auth. Supabase keeps its own Auth log (Dashboard → Logs → Auth) and
  `auth.users.last_sign_in_at`.
- **Who was physically holding the phone.** The log names the *account*. If people share
  passwords, the log cannot tell them apart.
- **IP address and browser** are supporting detail only: they are what the person's device
  and the app's server reported. When the address the app forwarded differs from the one
  the database's gateway saw, both are kept (`203.0.113.9 via 76.76.21.21`); the gateway
  address of a normal app request is the app's server. The **account** cannot be forged:
  it comes from the signed session. Since 2026-12-25 the address *seen* is Cloudflare's
  `cf-connecting-ip` when the gateway passes it on, and only otherwise the first entry of
  `x-forwarded-for`, which a direct API caller can choose. Whether the hosted gateway
  passes it on is **not proven until the check below has been run**.
- **Changes made with the database owner's password** (SQL Editor, `psql`) are logged with
  `source = 'sql'` and no person. The wipe and reset scripts deliberately silence their
  per-row entries and write one summary event instead.
- **Deleting a team member** removes their sign-in through Supabase Auth; the profile
  delete that follows is logged by the database with `source = 'auth'`, and the
  `team.member_deleted` event beside it names who did it.

## Who can see it, and why it cannot be altered

- **Read:** the Super Admin only (row-level security on `audit_log`, checked again in
  every read function). Admins, coordinators, engineers, supervisors and signed-out
  visitors get nothing, not even a count. Nothing from the log goes into notifications or
  any other page.
- **Write:** only the database triggers and two definer functions
  (`log_audit_event()` for events, used by the server; `audit_drop_month()` for the owner).
  No API role — not even the server's service role — may insert, update or delete a row:
  the privileges are revoked, and a trigger on the table raises on any UPDATE, DELETE or
  TRUNCATE whoever runs it. The only way around that is a schema change by the database
  owner, which would itself be a migration in the repository.
- **Fail closed.** If a change cannot be logged, the change itself fails (the trigger has
  no error handler). Nothing is silently lost; the trigger is kept small and every month
  has a partition to write to (plus a default one), so in practice it does not fail.

## Using the page

- **Date range:** Today / 7 days / 30 days / Custom (IST calendar days). Following one
  record or one sale with no range chosen searches **all time** (the scope line, the CSV's
  log entry and the report then say *All time*).
- **Person:** everything one account did in the window, with a summary by area; or
  *No signed-in person* for the server, jobs and direct SQL.
- **Area** (Sale, Project, Step, Payment, Incentive, Ticket, Plant, Follow-up, Team
  member, System events) and **Kind** (Added, Changed, Deleted, Event).
- **Search:** a client's name, a ticket number, a record id, a person's name, or a value
  (e.g. an amount or a UTR number).
- On each entry: **History of this …** (that record, all time), **Whole sale** (the sale
  and everything under it: project, steps, payments, coordinators, incentives, tickets,
  follow-ups), **All by …** (that person, 30 days). **Technical details** shows the raw
  old/new JSON, the entry number, the transaction, IP and browser.
- **Changed by more than one person:** lists each field (of a record) that two or more
  people changed in the window, as a chain — *Anu changed it from ₹25,000 to ₹52,000 at
  10:02 → Ravi changed it back to ₹25,000 at 10:40*. A drill-down shows its own chains
  automatically.
- **Download CSV:** the current filters, newest first, up to 50,000 entries (a last line
  says if it was cut — narrow the range and download again). Opens in Excel with ₹ and
  Malayalam intact; formula-looking text is neutralised. Columns include IST and UTC
  times, the sentence, and the raw JSON. The last line carries a SHA-256 fingerprint.
- **Evidence report:** a printable page (Print → Save as PDF) for the current filters —
  best for one record, one sale, or one person in a window: when and by whom it was made,
  the scope, the count, up to 500 entries oldest first, the SHA-256, and a disclaimer.
  Like the CSV it is requested with a form, not a link, so the search text (a client's
  name or phone) never sits in a URL, the browser history or a server log.

Every download and report is itself logged.

### Checking a fingerprint

Each entry has a fingerprint, `audit_row_hash(row)`: the SHA-256 of its id, UTC time,
actor id, source, table, record id, operation, action, changed JSON, txid, actor name,
actor role, record label, sale id, IP address and browser, joined with `|` (an empty
field as an empty string) — every field the CSV and the report print, so nothing shown
is outside the fingerprint. A CSV's or
report's SHA-256 is the SHA-256 of those fingerprints, newest first, joined with
newlines. To recompute one record's from the SQL Editor:

```sql
select encode(sha256(convert_to(string_agg(h, E'\n' order by at desc, id desc), 'UTF8')), 'hex')
from (select at, id, audit_row_hash(a) as h
        from audit_log a
       where table_name = 'payments' and record_id = '<payment id>') s;
```

## Checking the recorded address on the hosted project

**Status: not run yet.** The local stack has no Cloudflare in front of it, so this can only
be checked on production, once, after the 2026-12-25 migration is live. It reads and
changes nothing (a `GET` of `audit_request_address()`, which only answers the Super Admin
and returns what the log *would* record for that very request); signing in for it opens an
ordinary session. In Git Bash, from any computer:

```bash
API=https://YOUR-PROJECT-REF.supabase.co
KEY=sb_publishable_...                      # the public key, not the secret one
read -rp "Super Admin e-mail: " EMAIL; read -rsp "Password: " PASS; echo
TOKEN=$(E="$EMAIL" P="$PASS" node -p 'JSON.stringify({email:process.env.E,password:process.env.P})' \
  | curl -s "$API/auth/v1/token?grant_type=password" -H "apikey: $KEY" \
      -H "content-type: application/json" --data-binary @- \
  | node -p 'JSON.parse(require("fs").readFileSync(0)).access_token')
unset PASS

# 1. The forgery: a made-up address in both headers a caller can set.
curl -s "$API/rest/v1/rpc/audit_request_address" -H "apikey: $KEY" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Forwarded-For: 203.0.113.9" -H "x-bss-client-ip: 203.0.113.9"; echo

# 2. The same, also claiming to be Cloudflare.
curl -s "$API/rest/v1/rpc/audit_request_address" -H "apikey: $KEY" \
  -H "Authorization: Bearer $TOKEN" -H "CF-Connecting-IP: 203.0.113.9" \
  -H "X-Forwarded-For: 203.0.113.9" -H "x-bss-client-ip: 203.0.113.9"; echo

# Your real address, to compare.
curl -s https://api.ipify.org; echo
```

- **Pass:** in both answers `recorded` is `203.0.113.9 via <your real address>` and
  `cf_connecting_ip` is your real address (IPv4 or IPv6). Being refused outright by
  Cloudflare in request 2 is a pass too.
- **`cf_connecting_ip` is `null`:** the gateway does not pass the header on. The log then
  works as it did before 2026-12-25 and the address can still be forged on a direct API call.
- **`recorded` is just `203.0.113.9`:** the address can be forged; treat it as unproven.

In the last two cases send both answers to the developer. The account in the log is true
either way. Then write the date and the outcome in the *Status* line above.

## Answering "who changed X?" in SQL

In the Supabase **SQL Editor** (it runs as the owner, so row-level security does not get
in the way):

```sql
-- Everything that happened to one payment, oldest first.
select at at time zone 'Asia/Kolkata' as at_ist, actor_name, actor_role, source,
       operation, changed
from audit_log
where table_name = 'payments' and record_id = '<payment id>'
order by at, id;

-- Who changed the amount of any payment of a client this month.
select at at time zone 'Asia/Kolkata' as at_ist, actor_name,
       changed -> 'amount' ->> 'old' as old_amount, changed -> 'amount' ->> 'new' as new_amount
from audit_log
where table_name = 'payments' and record_label ilike '%Ravi Kumar%'
  and changed ? 'amount' and at >= date_trunc('month', now())
order by at;

-- A sale and everything under it.
select at at time zone 'Asia/Kolkata' as at_ist, table_name, operation, actor_name, changed
from audit_log where sale_id = '<work order id>' order by at, id;

-- Everything one person did yesterday (IST).
select at at time zone 'Asia/Kolkata' as at_ist, table_name, record_label, operation, changed
from audit_log
where actor_id = '<profile id>'
  and at >= ((now() at time zone 'Asia/Kolkata')::date - 1)::timestamp at time zone 'Asia/Kolkata'
  and at <  ((now() at time zone 'Asia/Kolkata')::date)::timestamp at time zone 'Asia/Kolkata'
order by at;

-- What a deleted row looked like: the deletion log, same transaction.
select d.* from audit_log a join deleted_records d on d.tx = a.txid
where a.table_name = 'payments' and a.record_id = '<payment id>' and a.operation = 'DELETE';
```

## Storage, retention and archiving

**Size.** Measured locally: about **0.7 KB per entry including its indexes** (an insert
~0.5 KB, an update ~0.3 KB before indexes). The initial bulk import of ~1,500 sales
writes ~11 entries per sale ≈ **11 MB, once**. Day to day, a rough budget for this
business (~140 payments a month, ~100 new sales moving through their steps, tickets,
follow-ups, edits and sign-ins) is **4,000–8,000 entries a month ≈ 3–6 MB a month**, so
**~70–140 MB for the 24 months kept**. Supabase Free allows 500 MB of database; check
**Database → Database size** (or `select pg_size_pretty(sum(pg_total_relation_size(inhrelid)))
from pg_inherits where inhparent = 'audit_log'::regclass;`) every few months.

**Partitions.** The log is split by calendar month (UTC) into
`audit_partitions.audit_log_yYYYYmMM` tables, kept out of the API. The daily job
(`/api/cron/daily`) creates them three months ahead (`audit_ensure_partitions()`); if it
ever stops, rows land in `audit_partitions.audit_log_default` and nothing is lost.

Creating a partition locks the whole log for a moment, so the job waits at most 2 seconds
for that lock: if the log is busy (a long import), the month is skipped and tried again
the next day — the job reports it (`partitionsSkipped`, reason `busy`, also in its
`cron.daily` log entry). A month that already has rows in the default partition is
never created by the job (the create would fail on those rows); it is reported with
reason `rows_in_default`, and its rows stay readable through `audit_log`. To give such a
month its own partition, the owner moves the rows by hand in the SQL Editor, in one
transaction (detach the default partition, create the month's partition, copy that
month's rows into it, remove them from the detached default, attach it again) — a
deliberate schema operation, never something the app or the job does.

**Retention.** Keep **24 months** in the database. **Nothing is ever deleted
automatically.** To remove an old month (only months older than 24 months are accepted):

1. **Export it.** In the SQL Editor run
   `select * from audit_month_export('2025-01-01');`
   and use **Download → CSV** on the result (or with `psql`:
   `\copy (select * from audit_month_export('2025-01-01')) to 'audit-2025-01.csv' csv header`).
   Keep the file somewhere safe (two places). Note its row count.
2. **Drop it.** `select audit_drop_month('2025-01-01', 'DROP AUDIT 2025-01');`
   It refuses any other phrase and any month younger than 24 months, returns the number
   of rows removed (compare with the export), and records an `audit.month_dropped` event.

If the database ever gets close to its limit, the same two steps can be used with a
shorter keep period: `audit_drop_month('2026-01-01', 'DROP AUDIT 2026-01', 12)`.

## Notes for developers

- **A new table** must be classified in its migration, or
  `tests/integration/audit-log.test.ts` fails:
  `select audit_attach('my_table', array['updated_at'], 'why');` or
  `select audit_exempt('my_table', 'why');`. Mirror it in `supabase/schema.sql`.
- **Service-role writes** have no `auth.uid()`. A server action that changes a business
  row on someone's behalf must do it inside a SECURITY DEFINER function that first calls
  `audit_set_actor(p_actor)` in the same transaction (see `team_update_profile`); events
  that are not row changes go through `logAuditEvent()` (`src/server/audit-events.ts`).
  A signed-in session can never set or mute the actor.
- The app forwards the visitor's IP and browser to PostgREST as `x-bss-client-ip` /
  `x-bss-client-ua` (`src/lib/supabase/server.ts`).
- Bulk import cost (1,500 sales, each with a payment, an incentive and an instalment, in
  one transaction, local Docker): **~2.6 s without the log, ~4.2 s with it (×1.6)**.
  `AUDIT_BENCH_ROWS=1500 npx vitest run -c vitest.integration.config.ts tests/integration/audit-log.test.ts -t overhead`
  re-measures it.
