import { AlertTriangle, Hourglass, Phone, Wallet } from "lucide-react";
import { IntentLink } from "@/components/intent-link";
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
import { telHref } from "@/lib/domain/contact-links";
import {
  TO_COLLECT_LINKS,
  coordinatorToCollectHref,
  type ToCollect,
} from "@/lib/domain/to-collect";
import { cn } from "@/lib/utils";

/** Numeric cells: right-aligned, digits lined up. */
const NUM = "text-right tabular-nums";
/** Tables run edge to edge in their card; a phone scrolls them inside it. */
const EDGE =
  "[&_td:first-child]:pl-4 [&_th:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:last-child]:pr-4";
/** A link in running text: a 40 px target on a phone. */
const TEXT_LINK =
  "inline-flex min-h-10 items-center font-medium text-primary underline-offset-4 hover:underline sm:min-h-0";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * "Still to collect": what clients owe on their contracts, live as of today
 * (lib/domain/to-collect.ts counts it). Office only, like the whole monthly
 * report. Each tile and coordinator row opens the projects list on exactly
 * the rows it counts.
 */
export function StillToCollectSection({
  toCollect: t,
  monthLabel,
  isCurrentMonth,
}: {
  toCollect: ToCollect;
  /** The selected month ("November 2026"), to say these figures are not as at its end. */
  monthLabel: string;
  isCurrentMonth: boolean;
}) {
  const firstStage = t.inProgressFirstStage.count;
  const notInTotal = [
    t.awaitingApproval.count > 0 && (
      <IntentLink key="awaiting" href={TO_COLLECT_LINKS.awaitingApproval} className={TEXT_LINK}>
        {plural(t.awaitingApproval.count, "sale")} awaiting approval (
        {formatCurrency(t.awaitingApproval.amount)})
      </IntentLink>
    ),
    t.overpaid.count > 0 && (
      <IntentLink key="overpaid" href={TO_COLLECT_LINKS.overpaid} className={TEXT_LINK}>
        {plural(t.overpaid.count, "project")} overpaid by {formatCurrency(t.overpaid.amount)} in all
      </IntentLink>
    ),
  ].filter(Boolean);

  return (
    <section
      aria-labelledby="report-to-collect"
      className="space-y-3"
      data-testid="still-to-collect"
    >
      <div className="space-y-1">
        <h2
          id="report-to-collect"
          className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
          Still to collect · as of {formatDate(t.asOf)}
        </h2>
        <p className="text-sm text-muted-foreground">
          Live figures, the same whichever month is selected
          {isCurrentMonth ? "." : ` (not as at the end of ${monthLabel}).`}
        </p>
      </div>

      {/* Side by side only where amounts in crores with paise fit (xl); min-w-0:
          a long hint truncates inside its tile, never widens the page. */}
      <div className="grid gap-4 xl:grid-cols-3 [&>*]:min-w-0">
        <StatCard
          label="Still to collect"
          value={formatCurrency(t.total.amount)}
          icon={Wallet}
          hint={plural(t.total.count, "live project")}
          href={TO_COLLECT_LINKS.total}
        />
        <StatCard
          label="Commissioned · due now"
          value={formatCurrency(t.commissioned.amount)}
          icon={AlertTriangle}
          accent="bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300"
          // The dashboard's tile of the same name and figure (kept short: a phone).
          hint={`${plural(t.commissioned.count, "plant")} · Outstanding Collections`}
          href={TO_COLLECT_LINKS.commissioned}
        />
        <StatCard
          label="In progress"
          value={formatCurrency(t.inProgress.amount)}
          icon={Hourglass}
          accent="bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
          hint={
            firstStage > 0
              ? `${plural(t.inProgress.count, "project")} · ${firstStage} at the first stage`
              : plural(t.inProgress.count, "project")
          }
          href={TO_COLLECT_LINKS.inProgress}
        />
      </div>

      {notInTotal.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          <span>Not in the total:</span>
          {notInTotal.map((link, i) => (
            <span key={i} className="inline-flex items-center gap-x-2">
              {i > 0 && <span aria-hidden>·</span>}
              {link}
            </span>
          ))}
        </p>
      )}

      <ByStage toCollect={t} />

      {t.total.count === 0 ? (
        <p className="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
          Nothing to collect: every live project is paid up.
        </p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <ByCoordinator toCollect={t} />
          <Largest toCollect={t} />
        </div>
      )}
    </section>
  );
}

/**
 * Every live project in the step it stands at, as of today — where the
 * money is. Its last column adds up to the "Still to collect" tile above.
 */
function ByStage({ toCollect: t }: { toCollect: ToCollect }) {
  const { rows, totals } = t.byStage;
  if (totals.projects === 0) return null;
  return (
    <Section
      title={`Live projects by stage · as of ${formatDate(t.asOf)}`}
      description="Cancelled and refunded projects are left out. A custom plan's Handover counts under Plant Commissioning while open and under Commissioned once handed over."
      contentClassName="px-0"
    >
      <Table aria-label="Live projects by stage" className={EDGE} data-testid="to-collect-by-stage">
        <TableHeader>
          <TableRow>
            <TableHead>Stage</TableHead>
            <TableHead className="text-right">Projects</TableHead>
            <TableHead className="text-right">Contract value</TableHead>
            <TableHead className="text-right">Received</TableHead>
            <TableHead className="text-right">Still to collect</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.key} data-testid={`by-stage-${r.key}`}>
              <TableCell className="whitespace-normal">{r.label}</TableCell>
              <TableCell className={NUM}>{r.projects}</TableCell>
              <TableCell className={NUM}>{formatCurrency(r.contractValue)}</TableCell>
              <TableCell className={NUM}>{formatCurrency(r.received)}</TableCell>
              <TableCell className={cn(NUM, "font-medium")}>{formatCurrency(r.toCollect)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow data-testid="by-stage-total">
            <TableCell>Total</TableCell>
            <TableCell className={NUM}>{totals.projects}</TableCell>
            <TableCell className={NUM}>{formatCurrency(totals.contractValue)}</TableCell>
            <TableCell className={NUM}>{formatCurrency(totals.received)}</TableCell>
            <TableCell className={NUM}>{formatCurrency(totals.toCollect)}</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </Section>
  );
}

function ByCoordinator({ toCollect: t }: { toCollect: ToCollect }) {
  const { rows, totals } = t.coordinators;
  return (
    <Section
      title="Still to collect per coordinator"
      description="A shared sale's balance is split evenly so the rows add up; the list each name opens shows every sale's whole balance."
      contentClassName="px-0"
    >
      <Table aria-label="Still to collect per coordinator" className={EDGE}>
        <TableHeader>
          <TableRow>
            <TableHead>Coordinator</TableHead>
            <TableHead className="text-right">Projects</TableHead>
            <TableHead className="text-right">Due now</TableHead>
            <TableHead className="text-right">In progress</TableHead>
            <TableHead className="text-right">Total</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id ?? "none"}>
              <TableCell className={cn(r.id === null && "italic text-muted-foreground")}>
                {r.id === null ? (
                  r.name
                ) : (
                  <IntentLink href={coordinatorToCollectHref(r.id)} className={TEXT_LINK}>
                    {r.name}
                  </IntentLink>
                )}
              </TableCell>
              <TableCell className={NUM}>
                {r.projects}
                {r.shared > 0 && (
                  <span className="text-xs text-muted-foreground"> ({r.shared} shared)</span>
                )}
              </TableCell>
              <TableCell className={NUM}>{formatCurrency(r.dueNow)}</TableCell>
              <TableCell className={NUM}>{formatCurrency(r.inProgress)}</TableCell>
              <TableCell className={cn(NUM, "font-medium")}>{formatCurrency(r.total)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>Total</TableCell>
            <TableCell className={NUM}>{totals.projects}</TableCell>
            <TableCell className={NUM}>{formatCurrency(totals.dueNow)}</TableCell>
            <TableCell className={NUM}>{formatCurrency(totals.inProgress)}</TableCell>
            <TableCell className={NUM}>{formatCurrency(totals.total)}</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </Section>
  );
}

function Largest({ toCollect: t }: { toCollect: ToCollect }) {
  return (
    <Section
      title="Largest balances on commissioned plants"
      description={
        t.largest.length < t.commissioned.count
          ? `The ${t.largest.length} largest of ${t.commissioned.count} commissioned plants with a balance.`
          : "Every commissioned plant with a balance, largest first."
      }
      contentClassName="px-0"
    >
      {t.largest.length === 0 ? (
        <p className="px-4 text-sm text-muted-foreground">
          No commissioned plant has a balance due.
        </p>
      ) : (
        <Table aria-label="Largest balances on commissioned plants" className={EDGE}>
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead className="text-right">Balance</TableHead>
              <TableHead className="hidden sm:table-cell">Last payment</TableHead>
              <TableHead>
                <span className="sr-only">Call</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {t.largest.map((l) => {
              const tel = telHref(l.clientPhone);
              const lastPayment = l.lastPaymentOn
                ? formatDate(l.lastPaymentOn)
                : "None since the advance";
              return (
                <TableRow key={l.workOrderId}>
                  <TableCell className="whitespace-normal">
                    <IntentLink href={`/projects/${l.projectId}`} className={TEXT_LINK}>
                      {l.clientName}
                    </IntentLink>
                    <div className="text-xs text-muted-foreground">
                      {l.coordinatorNames.join(" + ") || "No coordinator"}
                      <span className="sm:hidden"> · Last payment: {lastPayment}</span>
                    </div>
                  </TableCell>
                  <TableCell className={cn(NUM, "font-medium")}>
                    {formatCurrency(l.balanceDue)}
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground sm:table-cell">
                    {lastPayment}
                  </TableCell>
                  <TableCell className="w-12">
                    {tel && (
                      <a
                        href={tel}
                        aria-label={`Call ${l.clientName}`}
                        className="inline-flex size-11 md:size-10 items-center justify-center rounded-md text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <Phone className="h-4 w-4" aria-hidden />
                      </a>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <div className="px-4 pt-3">
        <IntentLink href={TO_COLLECT_LINKS.commissioned} className={TEXT_LINK}>
          See all {plural(t.commissioned.count, "commissioned plant")} with a balance →
        </IntentLink>
      </div>
    </Section>
  );
}
