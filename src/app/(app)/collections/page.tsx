import { AlertTriangle, CalendarClock, HandCoins, Hourglass, Wallet } from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { Page, PageHeader, Section, StatCard } from "@/components/layout";
import { InPlaceBody, InPlaceScope } from "@/components/layout/in-place";
import { IntentLink } from "@/components/intent-link";
import { CollectionCard } from "@/components/collections/collection-card";
import { CollectionFilters } from "@/components/collections/collection-filters";
import { CollectionsCsvButton } from "@/components/collections/collections-csv-button";
import { CollectionsPager } from "@/components/collections/collections-pager";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  collectionFiltersQuery,
  collectionsHref,
  isFiltered,
  pageOf,
  parseCollectionFilters,
} from "@/lib/domain/collections";
import { formatCurrency } from "@/lib/format";
import { todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import { loadCollectionDesk } from "@/server/collections";

export const metadata = { title: "Collections" };

type SearchParams = Record<string, string | string[] | undefined>;

const NUM = "text-right tabular-nums";
const EDGE =
  "[&_td:first-child]:pl-4 [&_th:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:last-child]:pr-4";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The collection desk: every live sale that still owes money, worked one by
 * one — call, remind on WhatsApp, log what was said and when to try again,
 * record the payment. Office only (requireAdmin here, is_admin() on the
 * follow-ups in the database). The figures are the Reports page's "Still to
 * collect"; the filters run on the server and the list is paged for phones.
 */
export default async function CollectionsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireAdmin();
  const sp = await searchParams;
  const filters = parseCollectionFilters(sp);
  const today = todayISO();
  const desk = await loadCollectionDesk(filters, today);
  const { summary: s, toCollect } = desk;
  const page = pageOf(desk.matching, filters.page);

  const hrefFor: Record<number, string> = {};
  if (page.page > 1) hrefFor[page.page - 1] = collectionsHref({ ...filters, page: page.page - 1 });
  if (page.page < page.pages) hrefFor[page.page + 1] = collectionsHref({ ...filters, page: page.page + 1 });
  const query = Object.fromEntries(new URLSearchParams(collectionFiltersQuery({ ...filters, page: 1 })));

  const coordinators = toCollect.coordinators.rows.map((r) => ({ id: r.id, name: r.name }));

  return (
    <Page>
      <PageHeader
        title="Collections"
        description="Every live sale with a balance: who to call, what was promised, and the payment when it comes in."
      />

      <section aria-label="Summary" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 [&>*]:min-w-0">
        <StatCard
          label="Still to collect"
          value={formatCurrency(s.total.amount)}
          icon={Wallet}
          hint={plural(s.total.count, "sale")}
          href={collectionsHref({})}
        />
        <StatCard
          label="Due now · commissioned"
          value={formatCurrency(s.dueNow.amount)}
          icon={AlertTriangle}
          accent="bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300"
          hint={plural(s.dueNow.count, "plant")}
          href={collectionsHref({ stage: "due_now" })}
        />
        <StatCard
          label="In progress"
          value={formatCurrency(s.inProgress.amount)}
          icon={Hourglass}
          accent="bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
          hint={plural(s.inProgress.count, "project")}
          href={collectionsHref({ stage: "in_progress" })}
        />
        <StatCard
          label="Collected this month"
          value={formatCurrency(s.collectedThisMonth)}
          icon={HandCoins}
          accent="bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
          hint="Advances + contract payments − refunds"
        />
      </section>

      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="collections-attention">
        <IntentLink href={collectionsHref({ followup: "due_today" })} className="inline-flex min-h-11 items-center gap-1 font-medium text-primary hover:underline md:min-h-0">
          <CalendarClock className="h-4 w-4" aria-hidden />
          {plural(s.followupsDueToday, "follow-up")} due today
        </IntentLink>
        <IntentLink href={collectionsHref({ followup: "overdue" })} className="inline-flex min-h-11 items-center font-medium text-primary hover:underline md:min-h-0">
          {s.followupsOverdue} overdue
        </IntentLink>
        <IntentLink href={collectionsHref({ followup: "broken" })} className="inline-flex min-h-11 items-center font-medium text-primary hover:underline md:min-h-0">
          {plural(s.brokenPromises, "promise")} passed unpaid
        </IntentLink>
        <IntentLink href={collectionsHref({ check: true })} className="inline-flex min-h-11 items-center font-medium text-primary hover:underline md:min-h-0">
          {plural(s.checkData, "sale")} to check
        </IntentLink>
      </p>

      <InPlaceScope>
        <div className="space-y-4">
          <CollectionFilters coordinators={coordinators} />
          <InPlaceBody className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground" data-testid="collections-count">
                {plural(page.total, "sale")} · {formatCurrency(page.totalBalance)}
                {isFiltered(filters) ? " match the filters" : ""}
              </p>
              <CollectionsCsvButton query={query} today={today} />
            </div>

            {page.rows.length === 0 ? (
              <div className="rounded-xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
                {isFiltered(filters) ? (
                  <>
                    No sales match these filters.{" "}
                    <IntentLink href={collectionsHref({ sort: filters.sort })} className="font-medium text-primary hover:underline">
                      Clear filters
                    </IntentLink>
                  </>
                ) : (
                  "Nothing to collect: every live sale is paid up."
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-2 [&>*]:min-w-0">
                {page.rows.map((row) => (
                  <CollectionCard key={row.workOrderId} row={row} today={today} />
                ))}
              </div>
            )}

            <CollectionsPager page={page.page} pages={page.pages} hrefFor={hrefFor} />
          </InPlaceBody>
        </div>
      </InPlaceScope>

      {toCollect.coordinators.rows.length > 0 && (
        <Section
          title="Who owes most, by coordinator"
          description="A shared sale's balance is split evenly so the rows add up. Tap a name to list their sales (each at its whole balance)."
          contentClassName="px-0"
        >
          <Table aria-label="Still to collect by coordinator" className={EDGE}>
            <TableHeader>
              <TableRow>
                <TableHead>Coordinator</TableHead>
                <TableHead className="text-right">Sales</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Due now</TableHead>
                <TableHead className="hidden text-right sm:table-cell">In progress</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {toCollect.coordinators.rows.map((r) => (
                <TableRow key={r.id ?? "none"}>
                  <TableCell className="whitespace-normal">
                    <IntentLink
                      href={collectionsHref({ coordinator: r.id ?? "none" })}
                      className={cn(
                        "inline-flex min-h-11 items-center font-medium text-primary hover:underline md:min-h-0",
                        r.id === null && "italic",
                      )}
                    >
                      {r.name}
                    </IntentLink>
                  </TableCell>
                  <TableCell className={NUM}>{r.projects}</TableCell>
                  <TableCell className={cn(NUM, "hidden sm:table-cell")}>{formatCurrency(r.dueNow)}</TableCell>
                  <TableCell className={cn(NUM, "hidden sm:table-cell")}>{formatCurrency(r.inProgress)}</TableCell>
                  <TableCell className={cn(NUM, "font-medium")}>{formatCurrency(r.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell>Total</TableCell>
                <TableCell className={NUM}>{toCollect.coordinators.totals.projects}</TableCell>
                <TableCell className={cn(NUM, "hidden sm:table-cell")}>
                  {formatCurrency(toCollect.coordinators.totals.dueNow)}
                </TableCell>
                <TableCell className={cn(NUM, "hidden sm:table-cell")}>
                  {formatCurrency(toCollect.coordinators.totals.inProgress)}
                </TableCell>
                <TableCell className={NUM}>{formatCurrency(toCollect.coordinators.totals.total)}</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </Section>
      )}
    </Page>
  );
}
