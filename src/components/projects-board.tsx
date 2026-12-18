"use client";

import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { KanbanSquare, Package, Search } from "lucide-react";
import { NoMatches } from "@/components/data-table/no-matches";
import { EmptyState } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ProjectBoardCard } from "@/components/projects/project-board-card";
import { PROJECT_STAGES, STAGE_LABELS, currentStageOf } from "@/lib/constants";
import { isCustomPlan } from "@/lib/domain/plan";
import {
  BOARD_ALL,
  BOARD_DEFAULT_FILTERS,
  FEASIBILITY_FILTERS,
  FEASIBILITY_FILTER_LABELS,
  PROJECT_STATUS_FILTERS,
  PROJECT_STATUS_FILTER_LABELS,
  boardFilterParams,
  boardFiltersFrom,
  isFeasibilityFilter,
  isProjectStatusFilter,
  laneCards,
  matchesCoordinator,
  matchesFeasibilityFilter,
  matchesProjectStatus,
  type BoardFilters,
  type ProjectBoardRow,
} from "@/lib/domain/project-list";
import { sanitizeSearch } from "@/lib/pagination";
import { PROJECT_SEARCH, matchesSearch, searchHref } from "@/lib/search";
import { cn } from "@/lib/utils";
import type { Coordinator } from "@/server/data";
import type { ProjectStage } from "@/lib/types";

// The shared status filters, then everything. Active is the default, so a
// cancelled or refunded project only appears when asked for.
const STATUS_OPTIONS: { value: string; label: string }[] = [
  ...PROJECT_STATUS_FILTERS.map((value) => ({
    value,
    label: PROJECT_STATUS_FILTER_LABELS[value],
  })),
  { value: BOARD_ALL, label: "All projects" },
];

// Phones get tall triggers (≥ 40px tap target); desktop keeps the compact size.
const TRIGGER = "w-full data-[size=default]:h-10 sm:data-[size=default]:h-8";

const LANE = "w-[85vw] max-w-72 shrink-0 snap-start sm:w-72";

/**
 * Keeps the board's filters in the address bar without asking the server for
 * the board again — so the List tab, a reload, the back gesture and the
 * project page's Back link keep them (Next.js syncs `history.replaceState`
 * with `useSearchParams`). Only the parameters that changed are touched.
 */
function rememberInAddress(changes: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(changes)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

/** One column of the board: the custom plans, or a stage. */
interface Lane {
  key: string;
  label: string;
  /** The stage's number, or the custom plans' marker. */
  marker: number | "custom";
  items: ProjectBoardRow[];
}

/**
 * Kanban of projects by current stage. Filters run on the client over a
 * bounded set of `projects_list` rows; feasibility badges come from the view's
 * SQL-computed clock, so they match the list view's filters exactly.
 *
 * A search (client, phone, consumer no. — the list's spec) looks across every
 * status while it is set: a client ringing about a plant usually has a
 * commissioned one, which the default Active filter would hide. Typing stays
 * quick on a phone: the lanes catch up with the box (`useDeferredValue`), dim
 * while they do, and draw at most `BOARD_LANE_CAP` cards each until
 * "Show all" — the lane's count is always the whole count.
 *
 * A custom plan has no KSEB stages, so its projects live in their own
 * "Custom plans" lane ahead of stage 1 instead of landing in a stage column
 * they never pass through; the lane appears once a project in view needs it.
 *
 * The filters start from the address and are kept there (see
 * {@link BoardFilters}).
 */
export function ProjectsBoard({
  projects,
  coordinators,
  isAdmin,
  viewerId,
  truncated = false,
}: {
  projects: readonly ProjectBoardRow[];
  coordinators: Coordinator[];
  isAdmin: boolean;
  /** The signed-in person, so a shared sale reads "with …". */
  viewerId: string;
  /** The board stopped at its limit: older projects are only in the List tab. */
  truncated?: boolean;
}) {
  const address = useSearchParams();
  const [initial] = useState(() =>
    boardFiltersFrom(
      address,
      isAdmin ? coordinators.map((c) => c.id) : [],
    ),
  );
  const [coordinator, setCoordinator] = useState(initial.coordinator);
  const [status, setStatus] = useState<string>(initial.status);
  const [feasibility, setFeasibility] = useState<string>(initial.feasibility);
  const [query, setQuery] = useState(initial.q);
  // The box shows every key at once; the lanes follow when there is time.
  const shownQuery = useDeferredValue(query);
  const stale = shownQuery !== query;
  const searching = sanitizeSearch(shownQuery) !== "";

  const filtered = useMemo(
    () =>
      projects.filter(
        (p) =>
          (coordinator === BOARD_ALL || matchesCoordinator(p, coordinator)) &&
          // A search looks across every status.
          (searching
            ? matchesSearch(p, shownQuery, PROJECT_SEARCH)
            : !isProjectStatusFilter(status) || matchesProjectStatus(p, status)) &&
          (!isFeasibilityFilter(feasibility) || matchesFeasibilityFilter(p, feasibility)),
      ),
    [projects, coordinator, status, feasibility, shownQuery, searching],
  );

  const lanes = useMemo(() => {
    const byStage = new Map<ProjectStage, ProjectBoardRow[]>();
    PROJECT_STAGES.forEach((s) => byStage.set(s.value, []));
    const custom: ProjectBoardRow[] = [];
    filtered.forEach((p) => {
      if (isCustomPlan(p)) custom.push(p);
      else byStage.get(currentStageOf(p.current_stage))?.push(p);
    });
    const out: Lane[] = [];
    if (custom.length > 0) {
      out.push({ key: "custom", label: "Custom plans", marker: "custom", items: custom });
    }
    PROJECT_STAGES.forEach((stage, idx) =>
      out.push({
        key: stage.value,
        label: STAGE_LABELS[stage.value],
        marker: idx + 1,
        items: byStage.get(stage.value) ?? [],
      }),
    );
    return out;
  }, [filtered]);

  function change(changes: Partial<BoardFilters>) {
    rememberInAddress(boardFilterParams(changes));
  }

  // Narrowed by a filter (the status rests while searching) — not the default view.
  const narrowed =
    feasibility !== BOARD_DEFAULT_FILTERS.feasibility ||
    coordinator !== BOARD_DEFAULT_FILTERS.coordinator ||
    (!searching && status !== BOARD_DEFAULT_FILTERS.status);

  function clearFilters() {
    setStatus(BOARD_DEFAULT_FILTERS.status);
    setFeasibility(BOARD_DEFAULT_FILTERS.feasibility);
    setCoordinator(BOARD_DEFAULT_FILTERS.coordinator);
    setQuery(BOARD_DEFAULT_FILTERS.q);
    change(BOARD_DEFAULT_FILTERS);
  }

  // A lane opened with "Show all" closes again when the filters change: what
  // it holds is another set of projects, perhaps a much longer one.
  const view = [status, feasibility, coordinator, shownQuery].join("\u0000");

  // Only typing in the box marks a search as on its way.
  const typedSearch = sanitizeSearch(query) !== "";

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
            onChange={(e) => {
              setQuery(e.target.value);
              change({ q: e.target.value });
            }}
            className="h-10 pl-8 sm:h-8"
          />
        </div>
        {/* A search looks across every status, so the status filter rests meanwhile. */}
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus(value);
            change({ status: value as BoardFilters["status"] });
          }}
          disabled={typedSearch}
        >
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
        <Select
          value={feasibility}
          onValueChange={(value) => {
            setFeasibility(value);
            change({ feasibility: value as BoardFilters["feasibility"] });
          }}
        >
          <SelectTrigger aria-label="Feasibility" className={`${TRIGGER} sm:w-56`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={BOARD_ALL}>Any feasibility</SelectItem>
            {FEASIBILITY_FILTERS.map((f) => (
              <SelectItem key={f} value={f}>
                {FEASIBILITY_FILTER_LABELS[f]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isAdmin && (
          <Select
            value={coordinator}
            onValueChange={(value) => {
              setCoordinator(value);
              change({ coordinator: value });
            }}
          >
            <SelectTrigger aria-label="Coordinator" className={`${TRIGGER} sm:w-52`}>
              <SelectValue placeholder="Coordinator" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={BOARD_ALL}>All coordinators</SelectItem>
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
          {typedSearch ? (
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

      <div
        aria-busy={stale || undefined}
        className={cn("transition-opacity", stale && "opacity-60")}
      >
        {projects.length === 0 ? (
          <EmptyState
            icon={KanbanSquare}
            title="No projects yet"
            description="A project starts automatically when a work order is approved."
          />
        ) : filtered.length === 0 && (searching || narrowed) ? (
          // Not a board of "Empty" lanes: say nothing matched, and offer the way back.
          <NoMatches
            search={searching ? shownQuery.trim() : ""}
            filtered={narrowed}
            onClear={clearFilters}
          />
        ) : (
          <BoardLanes lanes={lanes} view={view} showCoordinator={isAdmin} viewerId={viewerId} />
        )}
      </div>
    </div>
  );
}

const NO_LANES_OPEN: ReadonlySet<string> = new Set();

/**
 * The lanes, drawn again only when what they hold changes — not on every key
 * typed into the search box. `view` names the filters the lanes were drawn
 * for: a lane opened with "Show all" stays open only while it is the same.
 */
const BoardLanes = memo(function BoardLanes({
  lanes,
  view,
  showCoordinator,
  viewerId,
}: {
  lanes: readonly Lane[];
  view: string;
  showCoordinator: boolean;
  viewerId: string;
}) {
  const [opened, setOpened] = useState<{ view: string; lanes: ReadonlySet<string> }>({
    view,
    lanes: NO_LANES_OPEN,
  });
  const open = opened.view === view ? opened.lanes : NO_LANES_OPEN;

  function showAll(key: string) {
    setOpened((was) => ({
      view,
      lanes: new Set([...(was.view === view ? was.lanes : []), key]),
    }));
  }

  // "Show all" goes away once its lane is open: focus moves on to the first
  // card it brought in, so a keyboard or switch user carries on from there
  // instead of from the top of the page.
  const focusAfterOpen = useRef<{ list: HTMLElement; index: number } | null>(null);
  useEffect(() => {
    const target = focusAfterOpen.current;
    if (!target) return;
    focusAfterOpen.current = null;
    target.list.querySelectorAll<HTMLElement>("a[href]")[target.index]?.focus();
  });

  return (
    // One column per swipe on phones; the scroll stays inside the board.
    <div className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-4 sm:snap-none">
      {lanes.map((lane) => {
        const { shown, hidden } = laneCards(lane.items, open.has(lane.key));
        const count = lane.items.length.toLocaleString("en-IN");
        return (
          <section key={lane.key} aria-label={lane.label} className={LANE}>
            <div className="mb-2 flex items-center justify-between rounded-md bg-muted px-3 py-2">
              <div className="flex items-center gap-2">
                {lane.marker === "custom" ? (
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-500 text-white">
                    <Package className="h-3 w-3" aria-hidden="true" />
                  </span>
                ) : (
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white">
                    {lane.marker}
                  </span>
                )}
                <span className="text-xs font-semibold leading-tight">{lane.label}</span>
              </div>
              <span className="rounded-full bg-background px-2 text-xs font-medium">
                {count}
              </span>
            </div>
            <div className="space-y-2">
              {shown.map((p) => (
                <ProjectBoardCard
                  key={p.id}
                  project={p}
                  showCoordinator={showCoordinator}
                  viewerId={viewerId}
                />
              ))}
              {lane.items.length === 0 && (
                <div className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">
                  Empty
                </div>
              )}
              {hidden > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11 w-full sm:h-10"
                  aria-label={`Show all ${count} in ${lane.label}`}
                  onClick={(event) => {
                    const list = event.currentTarget.parentElement;
                    if (list) focusAfterOpen.current = { list, index: shown.length };
                    showAll(lane.key);
                  }}
                >
                  Show all {count}
                </Button>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
});
