"use client";

import { useMemo, useState } from "react";
import { Package, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ProjectBoardCard } from "@/components/projects/project-board-card";
import { PROJECT_STAGES, STAGE_LABELS } from "@/lib/constants";
import { isCustomPlan } from "@/lib/domain/plan";
import {
  FEASIBILITY_FILTERS,
  FEASIBILITY_FILTER_LABELS,
  PROJECT_STATUS_FILTERS,
  PROJECT_STATUS_FILTER_LABELS,
  isFeasibilityFilter,
  isProjectStatusFilter,
  matchesCoordinator,
  matchesFeasibilityFilter,
  matchesProjectStatus,
} from "@/lib/domain/project-list";
import { sanitizeSearch } from "@/lib/pagination";
import Link from "next/link";
import { PROJECT_SEARCH, matchesSearch, searchHref } from "@/lib/search";
import type { Coordinator } from "@/server/data";
import type { ProjectListRow, ProjectStage } from "@/lib/types";

const ALL = "all";

// The shared status filters, then everything. Active is the default, so a
// cancelled or refunded project only appears when asked for.
const STATUS_OPTIONS: { value: string; label: string }[] = [
  ...PROJECT_STATUS_FILTERS.map((value) => ({
    value,
    label: PROJECT_STATUS_FILTER_LABELS[value],
  })),
  { value: ALL, label: "All projects" },
];

// Phones get tall triggers (≥ 40px tap target); desktop keeps the compact size.
const TRIGGER = "w-full data-[size=default]:h-10 sm:data-[size=default]:h-8";

const LANE = "w-[85vw] max-w-72 shrink-0 snap-start sm:w-72";

/**
 * Keeps the board's search in the address bar (`?q=`) without asking the
 * server for the board again — so the List tab, a reload or the back button
 * keep it (Next.js syncs `history.replaceState` with `useSearchParams`).
 */
function rememberSearch(q: string) {
  const url = new URL(window.location.href);
  if (q.trim()) url.searchParams.set("q", q.trim());
  else url.searchParams.delete("q");
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

/**
 * Kanban of projects by current stage. Filters run on the client over a
 * bounded set of `projects_list` rows; feasibility badges come from the view's
 * SQL-computed clock, so they match the list view's filters exactly.
 *
 * A search (client, phone, consumer no. — the list's spec) looks across every
 * status while it is set: a client ringing about a plant usually has a
 * commissioned one, which the default Active filter would hide.
 *
 * A custom plan has no KSEB stages, so its projects live in their own
 * "Custom plans" lane ahead of stage 1 instead of landing in a stage column
 * they never pass through; the lane appears once a project in view needs it.
 */
export function ProjectsBoard({
  projects,
  coordinators,
  isAdmin,
  viewerId,
  initialQuery = "",
  truncated = false,
}: {
  projects: ProjectListRow[];
  coordinators: Coordinator[];
  isAdmin: boolean;
  /** The signed-in person, so a shared sale reads "with …". */
  viewerId: string;
  /** The search the page was opened with (`?q=`). */
  initialQuery?: string;
  /** The board stopped at its limit: older projects are only in the List tab. */
  truncated?: boolean;
}) {
  const [coordinator, setCoordinator] = useState(ALL);
  const [status, setStatus] = useState<string>("active");
  const [feasibility, setFeasibility] = useState(ALL);
  const [query, setQuery] = useState(initialQuery);
  const searching = sanitizeSearch(query) !== "";

  const filtered = useMemo(
    () =>
      projects.filter(
        (p) =>
          (coordinator === ALL || matchesCoordinator(p, coordinator)) &&
          // A search looks across every status.
          (searching
            ? matchesSearch(p, query, PROJECT_SEARCH)
            : !isProjectStatusFilter(status) || matchesProjectStatus(p, status)) &&
          (!isFeasibilityFilter(feasibility) || matchesFeasibilityFilter(p, feasibility)),
      ),
    [projects, coordinator, status, feasibility, query, searching],
  );

  function search(value: string) {
    setQuery(value);
    rememberSearch(value);
  }

  const { byStage, customPlans } = useMemo(() => {
    const map = new Map<ProjectStage, ProjectListRow[]>();
    PROJECT_STAGES.forEach((s) => map.set(s.value, []));
    const custom: ProjectListRow[] = [];
    filtered.forEach((p) => {
      if (isCustomPlan(p)) custom.push(p);
      else map.get(p.current_stage)?.push(p);
    });
    return { byStage: map, customPlans: custom };
  }, [filtered]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            aria-label="Search projects"
            placeholder={PROJECT_SEARCH.placeholder}
            value={query}
            onChange={(e) => search(e.target.value)}
            className="h-10 pl-8 sm:h-8"
          />
        </div>
        {/* A search looks across every status, so the status filter rests meanwhile. */}
        <Select value={status} onValueChange={setStatus} disabled={searching}>
          <SelectTrigger aria-label="Project status" className={`${TRIGGER} sm:w-60`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={feasibility} onValueChange={setFeasibility}>
          <SelectTrigger aria-label="Feasibility" className={`${TRIGGER} sm:w-56`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Any feasibility</SelectItem>
            {FEASIBILITY_FILTERS.map((f) => (
              <SelectItem key={f} value={f}>
                {FEASIBILITY_FILTER_LABELS[f]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isAdmin && (
          <Select value={coordinator} onValueChange={setCoordinator}>
            <SelectTrigger aria-label="Coordinator" className={`${TRIGGER} sm:w-52`}>
              <SelectValue placeholder="Coordinator" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All coordinators</SelectItem>
              {coordinators.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.full_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <p className="text-sm text-muted-foreground sm:ml-auto" aria-live="polite">
          {searching
            ? `${filtered.length} ${filtered.length === 1 ? "match" : "matches"} across all statuses`
            : `${filtered.length} ${filtered.length === 1 ? "project" : "projects"}`}
        </p>
      </div>

      {truncated && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          The board shows the newest {projects.length.toLocaleString("en-IN")} projects.{" "}
          {searching ? (
            <>
              <Link
                href={searchHref("/projects?view=list", query)}
                className="font-medium text-foreground underline underline-offset-4"
              >
                Search every project in the list
              </Link>{" "}
              to find an older one.
            </>
          ) : (
            "Search the List tab for an older one."
          )}
        </p>
      )}

      {/* One column per swipe on phones; the scroll stays inside the board. */}
      <div className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4 sm:snap-none">
        {customPlans.length > 0 && (
          <section aria-label="Custom plans" className={LANE}>
            <div className="mb-2 flex items-center justify-between rounded-md bg-muted px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-500 text-white">
                  <Package className="h-3 w-3" aria-hidden="true" />
                </span>
                <span className="text-xs font-semibold leading-tight">Custom plans</span>
              </div>
              <span className="rounded-full bg-background px-2 text-xs font-medium">
                {customPlans.length}
              </span>
            </div>
            <div className="space-y-2">
              {customPlans.map((p) => (
                <ProjectBoardCard
                  key={p.id}
                  project={p}
                  showCoordinator={isAdmin}
                  viewerId={viewerId}
                />
              ))}
            </div>
          </section>
        )}
        {PROJECT_STAGES.map((stage, idx) => {
          const items = byStage.get(stage.value) ?? [];
          return (
            <section key={stage.value} aria-label={STAGE_LABELS[stage.value]} className={LANE}>
              <div className="mb-2 flex items-center justify-between rounded-md bg-muted px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white">
                    {idx + 1}
                  </span>
                  <span className="text-xs font-semibold leading-tight">
                    {STAGE_LABELS[stage.value]}
                  </span>
                </div>
                <span className="rounded-full bg-background px-2 text-xs font-medium">
                  {items.length}
                </span>
              </div>
              <div className="space-y-2">
                {items.map((p) => (
                  <ProjectBoardCard
                    key={p.id}
                    project={p}
                    showCoordinator={isAdmin}
                    viewerId={viewerId}
                  />
                ))}
                {items.length === 0 && (
                  <div className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">
                    Empty
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
