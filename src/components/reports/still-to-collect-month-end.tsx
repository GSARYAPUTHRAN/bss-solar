import { AlertTriangle, Hourglass, Wallet } from "lucide-react";
import { Section, StatCard } from "@/components/layout";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCurrency, formatDate } from "@/lib/format";
import { MONTH_END_NOTE, type ToCollectAtMonthEnd } from "@/lib/domain/to-collect-month-end";
import { cn } from "@/lib/utils";

const NUM = "text-right tabular-nums";
const EDGE =
  "[&_td:first-child]:pl-4 [&_th:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:last-child]:pr-4";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A past month's "Still to collect — as at <its last day>", rebuilt from the
 * ledger (lib/domain/to-collect-month-end.ts). Shown before the live figures.
 * No drill-down links: the lists open on today's rows, not that day's.
 */
export function MonthEndToCollectSection({ atEnd: t }: { atEnd: ToCollectAtMonthEnd }) {
  const undated = t.commissionedUndated.count;
  return (
    <section
      aria-labelledby="report-to-collect-month-end"
      className="space-y-3"
      data-testid="still-to-collect-month-end"
    >
      <div className="space-y-1">
        <h2
          id="report-to-collect-month-end"
          className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
          Still to collect · as at {formatDate(t.asAt)}
        </h2>
        <p className="text-sm text-muted-foreground">{MONTH_END_NOTE}</p>
      </div>

      <div className="grid gap-4 xl:grid-cols-3 [&>*]:min-w-0">
        <StatCard
          label={`Still to collect · ${formatDate(t.asAt)}`}
          value={formatCurrency(t.total.amount)}
          icon={Wallet}
          hint={plural(t.total.count, "project")}
        />
        <StatCard
          label="Commissioned · due"
          value={formatCurrency(t.commissioned.amount)}
          icon={AlertTriangle}
          accent="bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300"
          hint={
            undated > 0
              ? `${plural(t.commissioned.count, "plant")} · ${undated} with no commissioning day`
              : plural(t.commissioned.count, "plant")
          }
        />
        <StatCard
          label="In progress"
          value={formatCurrency(t.inProgress.amount)}
          icon={Hourglass}
          accent="bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
          hint={plural(t.inProgress.count, "project")}
        />
      </div>

      {t.total.count > 0 && (
        <Section
          title={`Per coordinator · as at ${formatDate(t.asAt)}`}
          description="Who is on each sale is as it is today. A shared sale's balance is split evenly so the rows add up."
          contentClassName="px-0"
        >
          <Table
            aria-label="Still to collect per coordinator at the month end"
            className={EDGE}
            data-testid="month-end-by-coordinator"
          >
            <TableHeader>
              <TableRow>
                <TableHead>Coordinator</TableHead>
                <TableHead className="text-right">Projects</TableHead>
                <TableHead className="text-right">Commissioned</TableHead>
                <TableHead className="text-right">In progress</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.coordinators.rows.map((r) => (
                <TableRow key={r.id ?? "none"}>
                  <TableCell className={cn(r.id === null && "italic text-muted-foreground")}>
                    {r.name}
                  </TableCell>
                  <TableCell className={NUM}>{r.projects}</TableCell>
                  <TableCell className={NUM}>{formatCurrency(r.dueNow)}</TableCell>
                  <TableCell className={NUM}>{formatCurrency(r.inProgress)}</TableCell>
                  <TableCell className={cn(NUM, "font-medium")}>{formatCurrency(r.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell>Total</TableCell>
                <TableCell className={NUM}>{t.coordinators.totals.projects}</TableCell>
                <TableCell className={NUM}>{formatCurrency(t.coordinators.totals.dueNow)}</TableCell>
                <TableCell className={NUM}>
                  {formatCurrency(t.coordinators.totals.inProgress)}
                </TableCell>
                <TableCell className={NUM}>{formatCurrency(t.coordinators.totals.total)}</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </Section>
      )}
    </section>
  );
}
