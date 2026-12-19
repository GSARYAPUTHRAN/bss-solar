import { AlertTriangle } from "lucide-react";
import {
  columnName,
  describeChain,
  tableName,
  type ConflictChain,
  type NameLookup,
} from "@/lib/domain/audit";

/**
 * Fields that more than one person changed, as the chain of who set what and
 * when: "A changed it from X to Y at 10:02, B changed it to Z at 10:40, A
 * changed it back to Y at 11:15". The answer to "I never changed that".
 */
export function AuditConflicts({
  chains,
  names,
}: {
  chains: readonly ConflictChain[];
  names: NameLookup;
}) {
  if (chains.length === 0) return null;
  return (
    <section
      aria-label="Changed by more than one person"
      className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10"
      data-testid="audit-conflicts"
    >
      <h2 className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="h-4 w-4" aria-hidden />
        Changed by more than one person
      </h2>
      <ul className="space-y-3">
        {chains.map((chain) => (
          <li key={`${chain.tableName}:${chain.recordId}:${chain.column}`} className="space-y-1">
            <p className="font-medium">
              {tableName(chain.tableName)}
              {chain.recordLabel ? ` of ${chain.recordLabel}` : ""} — {columnName(chain.column)}
            </p>
            <ol className="list-decimal space-y-0.5 pl-5">
              {describeChain(chain, names).map((line, i) => (
                <li key={i} className="break-words">
                  {line}
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Taken from the entries listed below.</p>
    </section>
  );
}
