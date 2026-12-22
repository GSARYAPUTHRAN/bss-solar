import { Suspense } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Ban,
  ClipboardList,
  Clock,
  KanbanSquare,
  CheckCircle2,
  Wallet,
  Wrench,
  IndianRupee,
  ShieldCheck,
  ArrowRight,
  CalendarClock,
  CalendarX,
  FileCheck2,
  HandCoins,
} from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import {
  metricsRepository,
  profilesRepository,
  projectsRepository,
  workOrdersRepository,
} from "@/server/data";
import { Page, PageHeader, StatCard } from "@/components/layout";
import { SectionError } from "@/components/layout/section-error";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkOrdersTable } from "@/components/work-orders-table";
import { ProjectsTable } from "@/components/projects-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SHOW_ALL_REQUESTS } from "@/components/tickets/waiting-requests";
import { formatCurrency } from "@/lib/format";
import { DASHBOARD_RECENT } from "@/lib/constants";
import type { DashboardMetrics } from "@/server/data";
import { collectionsRepository } from "@/server/data/collections.repository";
import { FEASIBILITY_WARNING_DAYS } from "@/lib/domain/kseb";

/** Icon tints for the KPI tiles (light + dark variants). */
const ACCENT = {
  amber: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
  indigo: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300",
  emerald: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300",
  red: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300",
  gray: "bg-gray-100 text-gray-700 dark:bg-gray-500/15 dark:text-gray-300",
} as const;

type RecentReads = [
  Awaited<ReturnType<typeof workOrdersRepository.recent>>,
  Awaited<ReturnType<typeof projectsRepository.recent>>,
  Awaited<ReturnType<typeof profilesRepository.coordinators>>,
];

export default async function DashboardPage() {
  const profile = await requireAdmin();

  // Every read starts now, once the office is known; each section waits only
  // for its own. KPIs come from a single aggregate query; the tables show a
  // bounded, most-recent slice (full data lives on the dedicated list pages).
  const metrics = metricsRepository.dashboard();
  // The collection desk's tile: one small query of its own, streamed apart.
  const followupsDue = collectionsRepository.dueCounts();
  const recent: Promise<RecentReads> = Promise.all([
    workOrdersRepository.recent(DASHBOARD_RECENT),
    projectsRepository.recent(DASHBOARD_RECENT),
    profilesRepository.coordinators(),
  ]);

  return (
    <Page>
      <PageHeader
        title={`Welcome, ${profile.full_name.split(" ")[0]}`}
        description="Office overview across all coordinators."
      />

      <SectionError what="The figures">
        <Suspense fallback={<KpiSkeleton />}>
          <DashboardKpis metrics={metrics} />
        </Suspense>
      </SectionError>

      <SectionError what="The collection desk">
        <Suspense fallback={<Skeleton className="h-[88px] rounded-xl sm:max-w-md" />}>
          <CollectionsTile metrics={metrics} due={followupsDue} />
        </Suspense>
      </SectionError>

      <SectionError what="The latest work orders and projects">
        <Suspense fallback={<RecentSkeleton />}>
          <RecentTables recent={recent} metrics={metrics} viewerId={profile.id} />
        </Suspense>
      </SectionError>
    </Page>
  );
}

/** Every project is in exactly one of active, commissioned, cancelled, refunded. */
function projectCounts(metrics: DashboardMetrics) {
  const closed = metrics.cancelledProjects + metrics.refundedProjects;
  return { closed, total: metrics.activeProjects + metrics.commissioned + closed };
}

async function DashboardKpis({ metrics: reading }: { metrics: Promise<DashboardMetrics> }) {
  const metrics = await reading;
  const closedProjects = projectCounts(metrics).closed;

  return (
    <>
      <KpiGroup title="Pipeline">
        <StatCard
          label="Total Work Orders"
          value={metrics.totalWorkOrders}
          icon={ClipboardList}
          href="/work-orders"
        />
        <StatCard
          label="Pending Approvals"
          value={metrics.pendingApprovals}
          icon={Clock}
          accent={ACCENT.amber}
          href="/work-orders?status=pending"
        />
        <StatCard
          label="Active Projects"
          value={metrics.activeProjects}
          icon={KanbanSquare}
          accent={ACCENT.indigo}
          hint="Excludes cancelled and refunded"
          href="/projects?view=list&status=active"
        />
        <StatCard
          label="Commissioned"
          value={metrics.commissioned}
          icon={CheckCircle2}
          accent={ACCENT.emerald}
          href="/projects?view=list&status=completed"
        />
        <StatCard
          label="Open Tickets"
          value={metrics.openTickets}
          icon={Wrench}
          accent={ACCENT.blue}
          // The list filters by one status; this counts all three still to do.
          hint="Open, scheduled and in progress"
          href="/tickets"
        />
        <StatCard
          label="Approved Pipeline"
          value={formatCurrency(metrics.approvedPipeline)}
          icon={IndianRupee}
          accent={ACCENT.emerald}
          hint="Excludes cancelled and refunded projects"
          href="/work-orders?status=approved"
        />
        {/* Out of every count above; the list holds them for the record. */}
        <StatCard
          label="Cancelled / Refunded"
          value={closedProjects}
          icon={Ban}
          accent={ACCENT.gray}
          hint={`${metrics.cancelledProjects} cancelled · ${metrics.refundedProjects} refunded — out of the pipeline`}
          href="/projects?view=list&status=closed"
        />
      </KpiGroup>

      <KpiGroup title="Needs attention">
        {/* A coordinator's request: no engineer is sent until it is approved. */}
        <StatCard
          label="Service requests to approve"
          value={metrics.ticketRequestsPending}
          icon={ShieldCheck}
          accent={ACCENT.amber}
          hint="Raised by coordinators"
          // Not the list's status filter: that view leaves out Approve and Reject.
          href={`/tickets?${SHOW_ALL_REQUESTS}=all`}
        />
        {/* Commissioned and handed over, but the money is not fully in. */}
        <StatCard
          label="Commissioned · Unpaid"
          value={metrics.commissionedUnpaid}
          icon={AlertTriangle}
          accent={ACCENT.red}
          hint="Commissioned plants with a balance"
          href="/projects?view=list&status=payment_pending"
        />
        <StatCard
          label="Outstanding Collections"
          value={formatCurrency(metrics.outstandingAmount)}
          icon={Wallet}
          accent={ACCENT.red}
          hint="Balance due on commissioned plants"
          href="/collections"
        />
        {/* KSEB never renews a feasibility: commission before the deadline. */}
        <StatCard
          label="Feasibility Expiring"
          value={metrics.feasibilityExpiring}
          icon={CalendarClock}
          accent={ACCENT.amber}
          hint={`Deadline within ${FEASIBILITY_WARNING_DAYS} days`}
          href="/projects?view=list&feasibility=expiring"
        />
        {/* Live projects past the deadline: the office needs a fresh feasibility. */}
        <StatCard
          label="Feasibility Expired"
          value={metrics.feasibilityExpired}
          icon={CalendarX}
          accent={ACCENT.red}
          hint="Past the 30-day deadline, not commissioned"
          href="/projects?view=list&feasibility=expired"
        />
        {/* Commissioned and fully paid: every invoice and certificate is due. */}
        <StatCard
          label="Documents to hand over"
          value={metrics.documentsPending}
          icon={FileCheck2}
          accent={ACCENT.amber}
          hint="Commissioned and fully paid, invoices and certificates not yet given"
          href="/projects?view=list&documents=pending"
        />
        <StatCard
          label="Incentives Pending"
          value={formatCurrency(metrics.incentivePending)}
          icon={HandCoins}
          accent={ACCENT.indigo}
          hint="Agreed incentives less the instalments paid"
          href="/projects?view=list&incentive=pending"
        />
      </KpiGroup>
    </>
  );
}

/**
 * The collection desk at a glance: the balance due on commissioned plants (the
 * Outstanding Collections figure) and the follow-ups due today or overdue.
 */
async function CollectionsTile({
  metrics: reading,
  due: counting,
}: {
  metrics: Promise<DashboardMetrics>;
  due: Promise<{ dueToday: number; overdue: number }>;
}) {
  const [metrics, due] = await Promise.all([reading, counting]);
  const followups = `${due.dueToday} follow-up${due.dueToday === 1 ? "" : "s"} due today${
    due.overdue > 0 ? ` · ${due.overdue} overdue` : ""
  }`;
  return (
    <section aria-labelledby="kpi-collections" className="space-y-3">
      <h2
        id="kpi-collections"
        className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
      >
        Collections
      </h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          label="Collection desk · due now"
          value={formatCurrency(metrics.outstandingAmount)}
          icon={Wallet}
          accent={ACCENT.red}
          hint={followups}
          href={due.dueToday + due.overdue > 0 ? "/collections?followup=due" : "/collections"}
        />
      </div>
    </section>
  );
}

async function RecentTables({
  recent,
  metrics: reading,
  viewerId,
}: {
  recent: Promise<RecentReads>;
  metrics: Promise<DashboardMetrics>;
  viewerId: string;
}) {
  const [[recentWorkOrders, recentProjects, coordinators], metrics] = await Promise.all([
    recent,
    reading,
  ]);
  const totalProjects = projectCounts(metrics).total;

  return (
    <Tabs defaultValue="work-orders">
      <TabsList>
        <TabsTrigger value="work-orders">Recent Work Orders</TabsTrigger>
        <TabsTrigger value="projects">Recent Projects</TabsTrigger>
      </TabsList>
      <TabsContent value="work-orders" className="mt-4 space-y-2">
        <WorkOrdersTable
          workOrders={recentWorkOrders}
          coordinators={coordinators}
          isAdmin
          viewerId={viewerId}
          noun="latest work orders"
          // Only the latest few are here: Enter searches every work order.
          searchAllHref="/work-orders"
        />
        <ViewAllLink
          href="/work-orders"
          label={`View all ${metrics.totalWorkOrders} work orders`}
        />
      </TabsContent>
      <TabsContent value="projects" className="mt-4 space-y-2">
        {/* The table pages through the latest few; it must not read as the total. */}
        <ProjectsTable
          projects={recentProjects}
          coordinators={coordinators}
          isAdmin
          viewerId={viewerId}
          noun="latest projects"
          searchAllHref="/projects?view=list"
        />
        <ViewAllLink href="/projects" label={`View all ${totalProjects} projects`} />
      </TabsContent>
    </Tabs>
  );
}

/** The tiles in outline while the figures are read: two groups, as drawn. */
function KpiSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-6">
      <span className="sr-only">Loading the figures…</span>
      {[7, 7].map((count, group) => (
        <div key={group} aria-hidden className="space-y-3">
          <Skeleton className="h-3 w-32" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: count }, (_, i) => (
              <Skeleton key={i} className="h-[88px] rounded-xl" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The recent tables in outline: the tabs, then rows. */
function RecentSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-4">
      <span className="sr-only">Loading the latest work orders and projects…</span>
      <Skeleton aria-hidden className="h-9 w-80 max-w-full rounded-lg" />
      <div aria-hidden className="space-y-2 rounded-xl border bg-card p-4">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    </div>
  );
}

function KpiGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const id = `kpi-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2
        id={id}
        className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
      >
        {title}
      </h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </section>
  );
}

function ViewAllLink({ href, label }: { href: string; label: string }) {
  return (
    <div className="flex justify-end">
      <Link
        href={href}
        className="inline-flex min-h-11 items-center gap-1 text-sm md:min-h-0 font-medium text-primary hover:underline"
      >
        {label}
        <ArrowRight className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}
