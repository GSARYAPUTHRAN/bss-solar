import Link from "next/link";
import { History, Layers, User } from "lucide-react";
import {
  OPERATIONS,
  SOURCES,
  actorLabel,
  auditHref,
  columnName,
  describeEntry,
  formatInstant,
  formatValue,
  relativeTime,
  tableName,
  type AuditEntry,
  type NameLookup,
} from "@/lib/domain/audit";
import { cn } from "@/lib/utils";

const KIND_STYLE: Record<AuditEntry["operation"], string> = {
  INSERT: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
  UPDATE: "bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300",
  DELETE: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  EVENT: "bg-muted text-muted-foreground",
};

const ACTION =
  "inline-flex min-h-11 items-center gap-1 rounded-md border px-3 text-sm font-medium text-primary hover:bg-muted md:min-h-9";

/**
 * One entry as a card (never a wide table: it is read on a phone as often as
 * not): when, the change in words, who and through what, then the actions
 * that follow it — this record's history, the whole sale, everything this
 * person did — and a native expander for the technical detail. All values are
 * rendered as text (React escapes them); the JSON is a <pre>, never HTML.
 */
export function AuditEntryCard({
  entry,
  names,
  now,
}: {
  entry: AuditEntry;
  names: NameLookup;
  now: number;
}) {
  const kind = OPERATIONS.find((o) => o.value === entry.operation)?.label ?? entry.operation;
  const changed = entry.changed ?? {};
  const fields = Object.entries(changed);

  return (
    <article
      className="space-y-2 rounded-xl border bg-card p-3 text-sm"
      data-testid="audit-entry"
      data-table={entry.tableName}
      data-operation={entry.operation}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <time dateTime={entry.at} className="font-medium tabular-nums">
          {formatInstant(entry.at)}
        </time>
        <span className="text-xs text-muted-foreground">{relativeTime(entry.at, now)}</span>
        <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium", KIND_STYLE[entry.operation])}>{kind}</span>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{tableName(entry.tableName)}</span>
      </header>

      <p className="break-words" data-testid="audit-sentence">
        {describeEntry(entry, names)}
      </p>

      <p className="text-xs text-muted-foreground">
        {actorLabel(entry)}
        {entry.actorRole ? ` · ${entry.actorRole.replaceAll("_", " ")}` : ""} · through {SOURCES[entry.source] ?? entry.source}
      </p>

      <div className="flex flex-wrap gap-2">
        {entry.recordId && entry.tableName !== "system" && (
          <Link
            href={auditHref({ table: entry.tableName, record: entry.recordId })}
            prefetch={false}
            className={ACTION}
          >
            <History className="h-4 w-4" aria-hidden /> History of this {tableName(entry.tableName).toLowerCase()}
          </Link>
        )}
        {entry.saleId && (
          <Link href={auditHref({ sale: entry.saleId })} prefetch={false} className={ACTION}>
            <Layers className="h-4 w-4" aria-hidden /> Whole sale
          </Link>
        )}
        {entry.actorId && (
          <Link href={auditHref({ actor: entry.actorId, preset: "30d" })} prefetch={false} className={ACTION}>
            <User className="h-4 w-4" aria-hidden /> All by {entry.actorName ?? "this person"}
          </Link>
        )}
      </div>

      <details className="rounded-md border bg-muted/30 px-3 py-2">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium md:min-h-9">
          Technical details
        </summary>
        <div className="space-y-2 pt-1 text-xs">
          {entry.operation === "UPDATE" && (
            <ul className="space-y-1">
              {fields.map(([column, value]) => {
                const v = value as { old?: unknown; new?: unknown };
                return (
                  <li key={column} className="break-words">
                    <span className="font-medium">{columnName(column)}</span>:{" "}
                    <span className="text-red-700 dark:text-red-300">{formatValue(column, v.old, names)}</span>
                    {" → "}
                    <span className="text-emerald-700 dark:text-emerald-300">{formatValue(column, v.new, names)}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {entry.changed && (
            <pre className="max-h-64 overflow-auto rounded bg-background p-2 text-[11px] whitespace-pre-wrap break-all">
              {JSON.stringify(entry.changed, null, 2)}
            </pre>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted-foreground">Entry</dt>
            <dd className="tabular-nums">#{entry.id}</dd>
            <dt className="text-muted-foreground">Time (UTC)</dt>
            <dd className="break-all tabular-nums">{entry.at}</dd>
            <dt className="text-muted-foreground">Transaction</dt>
            <dd className="tabular-nums">
              {entry.txid}
              {entry.operation === "DELETE" ? " (the deletion log keeps the row's snapshot under the same transaction)" : ""}
            </dd>
            {entry.recordId && (
              <>
                <dt className="text-muted-foreground">Record id</dt>
                <dd className="break-all">{entry.recordId}</dd>
              </>
            )}
            <dt className="text-muted-foreground">IP address</dt>
            <dd className="break-all">{entry.ip ?? "not recorded"}</dd>
            <dt className="text-muted-foreground">Browser</dt>
            <dd className="break-words">{entry.userAgent ?? "not recorded"}</dd>
          </dl>
        </div>
      </details>
    </article>
  );
}
