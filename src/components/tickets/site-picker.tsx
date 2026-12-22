"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, ChevronsUpDown, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useIsDesktop } from "@/components/work-orders/use-desktop";
import {
  openTicketsLabel,
  siteDetails,
  siteLabel,
  sitesMatching,
} from "@/lib/domain/service-plant";
import { SITE_SEARCH, searchHref } from "@/lib/search";
import { cn } from "@/lib/utils";
import type { SiteOption } from "@/lib/types";

/** The most rows the list draws at once; typing narrows it. */
export const SITE_RENDER_LIMIT = 50;

/**
 * Pick the site a ticket is for — a BSS project or a service-only plant — by
 * searching its client's name, phone or consumer number (typed any which way:
 * lib/search.ts). A bottom sheet on phones (44px rows), a popover from `md` up;
 * the search, arrows, Enter and Escape work from the keyboard.
 *
 * It posts the pick as `project_id` or `service_plant_id` (the other empty), so
 * the actions read it as before. Once a site is picked it says what else is
 * known of it, and warns when it already has an open ticket — with a link to
 * it — so one complaint is not raised twice. The same for a coordinator's
 * request still waiting for approval.
 *
 * `onRecordPlant` (the service desk) ends the list with "Plant not installed by
 * BSS — record it": the form then shows the plant's own fields (`recording`),
 * and nothing is posted from here; it is handed what was being searched for,
 * so a number typed here need not be typed again. `truncated` says the list
 * stopped at the most a phone is given (ticketsRepository.siteOptions).
 * `initialQuery` (?q=) starts the search with what was searched for elsewhere.
 *
 * Controlled with `value` + `onChange`, or left to itself with `defaultValue`.
 */
export function SitePicker({
  id,
  sites,
  value,
  defaultValue = null,
  onChange,
  truncated = false,
  initialQuery = "",
  onRecordPlant,
  recording = false,
  required = false,
  requiredMessage = "Choose the client this ticket is for.",
  placeholder = "Choose a client or plant",
  searchLabel = "Search clients and plants",
  noun = "client or plant",
  className,
}: {
  /** The trigger's id: the form field's label points at it. */
  id: string;
  sites: readonly SiteOption[];
  value?: SiteOption | null;
  defaultValue?: SiteOption | null;
  onChange?: (site: SiteOption) => void;
  truncated?: boolean;
  initialQuery?: string;
  onRecordPlant?: (query: string) => void;
  recording?: boolean;
  required?: boolean;
  requiredMessage?: string;
  placeholder?: string;
  searchLabel?: string;
  /** What the list holds, for its empty message: "client or plant", "client". */
  noun?: string;
  className?: string;
}) {
  const desktop = useIsDesktop();
  const [open, setOpen] = useState(false);
  const [own, setOwn] = useState<SiteOption | null>(defaultValue);
  const [query, setQuery] = useState(initialQuery);
  const [missing, setMissing] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const detailsId = useId();
  const listId = useId();

  const selected = recording ? null : value !== undefined ? value : own;

  function pick(site: SiteOption) {
    if (value === undefined) setOwn(site);
    setMissing(false);
    setOpen(false);
    onChange?.(site);
  }

  function record() {
    setMissing(false);
    setOpen(false);
    onRecordPlant?.(query.trim());
  }

  const shownLabel = recording
    ? "New plant — its details are below"
    : selected
      ? siteLabel(selected)
      : placeholder;

  const trigger = (
    <Button
      ref={triggerRef}
      type="button"
      id={id}
      variant="outline"
      role="combobox"
      aria-expanded={open}
      aria-controls={listId}
      aria-invalid={missing || undefined}
      aria-describedby={selected || missing ? detailsId : undefined}
      className={cn(
        "h-auto min-h-10 w-full justify-between gap-2 px-3 py-2 text-left font-normal whitespace-normal md:min-h-8 md:py-1",
        !selected && !recording && "text-muted-foreground",
        className,
      )}
    >
      <span className="min-w-0 flex-1 break-words">{shownLabel}</span>
      <ChevronsUpDown className="opacity-50" aria-hidden />
    </Button>
  );

  const list = (
    <SiteList
      sites={sites}
      query={query}
      onQuery={setQuery}
      selectedId={selected?.id ?? null}
      listId={listId}
      searchLabel={searchLabel}
      noun={noun}
      truncated={truncated}
      onPick={pick}
      onRecordPlant={onRecordPlant ? record : undefined}
    />
  );

  const opened = desktop ? (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-80 p-2">
        {list}
      </PopoverContent>
    </Popover>
  ) : (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <SheetContent side="bottom" className="max-h-[90dvh] rounded-t-xl">
        <SheetHeader>
          <SheetTitle>Choose the {noun}</SheetTitle>
          <SheetDescription>Search by name, phone or consumer number.</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-4">{list}</div>
      </SheetContent>
    </Sheet>
  );

  const searched = initialQuery.trim();
  const searchedMatches = useMemo(
    () => (searched ? sitesMatching(sites, searched).length : 0),
    [sites, searched],
  );

  return (
    <div className="space-y-2">
      {opened}
      <input type="hidden" name="project_id" value={selected?.kind === "project" ? selected.id : ""} />
      <input
        type="hidden"
        name="service_plant_id"
        value={selected?.kind === "service_plant" ? selected.id : ""}
      />
      {required && !recording && (
        // A hidden input is never checked by the browser: this stand-in is, so
        // the form will not submit without a site — and says so here.
        <input
          tabIndex={-1}
          aria-hidden
          className="sr-only"
          required
          value={selected?.id ?? ""}
          onChange={() => {}}
          onInvalid={(event) => {
            event.preventDefault();
            setMissing(true);
            triggerRef.current?.focus();
          }}
        />
      )}

      {missing && !selected && !recording && (
        <p id={detailsId} role="alert" className="text-sm text-destructive">
          {requiredMessage}
        </p>
      )}

      {selected && <PickedSite site={selected} detailsId={detailsId} />}

      {!selected && !recording && searched && (
        <SearchedHint
          q={searched}
          matches={searchedMatches}
          noun={noun}
          listed={truncated ? sites.length : null}
          onOpen={() => setOpen(true)}
          onRecordPlant={onRecordPlant ? record : undefined}
        />
      )}
    </div>
  );
}

/** What the picked site is, its open tickets, and a request still waiting for approval. */
function PickedSite({ site, detailsId }: { site: SiteOption; detailsId: string }) {
  const details = siteDetails(site);
  const open = openTicketsLabel(site);
  return (
    <div id={detailsId} className="space-y-1.5">
      {details.length > 0 && (
        <p className="break-words text-xs text-muted-foreground">{details.join(" · ")}</p>
      )}
      {open && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            {site.client_name} already has {open}. Check it before raising another for the same
            fault.{" "}
            {site.open_ticket_no && (
              <Link
                href={searchHref("/tickets", site.open_ticket_no)}
                className="font-medium underline underline-offset-4"
              >
                View {site.open_ticket_no}
              </Link>
            )}
          </span>
        </p>
      )}
      {site.pending_ticket_id && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            {site.client_name} already has a request waiting for approval. Check it before raising
            another for the same fault.{" "}
            <Link
              href={`/tickets/${site.pending_ticket_id}`}
              className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 md:min-h-0"
            >
              View {site.pending_ticket_no ?? "the request"}
            </Link>
          </span>
        </p>
      )}
    </div>
  );
}

/**
 * Under an empty picker that arrived with a search (?q=): how many match, or
 * none. `listed` is how many sites a list that stopped short holds — then
 * "none" only speaks for those.
 */
function SearchedHint({
  q,
  matches,
  noun,
  listed,
  onOpen,
  onRecordPlant,
}: {
  q: string;
  matches: number;
  noun: string;
  listed: number | null;
  onOpen: () => void;
  onRecordPlant?: () => void;
}): ReactNode {
  if (matches > 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {matches === 1 ? "1 match" : `${matches} match`} “{q}”.{" "}
        <button
          type="button"
          onClick={onOpen}
          className="inline-flex min-h-10 items-center font-medium text-primary underline-offset-4 hover:underline md:min-h-0"
        >
          Choose one
        </button>
      </p>
    );
  }
  return (
    <div className="space-y-1 text-sm text-muted-foreground">
      <p>
        {listed === null
          ? `No ${noun} on the list matches “${q}”.`
          : `None of the first ${listed.toLocaleString("en-IN")} listed matches “${q}” — the list stops there, so check the client's plant or project before recording a new plant.`}
      </p>
      {onRecordPlant && (
        <Button
          type="button"
          variant="outline"
          className="h-10 md:h-8"
          onClick={onRecordPlant}
        >
          <Plus data-icon="inline-start" /> Plant not installed by BSS — record it
        </Button>
      )}
    </div>
  );
}

/** The search box and the sites to pick from (44px rows, one tap each). */
function SiteList({
  sites,
  query,
  onQuery,
  selectedId,
  listId,
  searchLabel,
  noun,
  truncated,
  onPick,
  onRecordPlant,
}: {
  sites: readonly SiteOption[];
  query: string;
  onQuery: (q: string) => void;
  selectedId: string | null;
  listId: string;
  searchLabel: string;
  noun: string;
  truncated: boolean;
  onPick: (site: SiteOption) => void;
  onRecordPlant?: () => void;
}) {
  const optionPrefix = useId();
  const matches = useMemo(() => sitesMatching(sites, query), [sites, query]);
  const shown = matches.slice(0, SITE_RENDER_LIMIT);
  const [active, setActive] = useState(0);
  const current = Math.min(active, Math.max(shown.length - 1, 0));

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(Math.min(current + 1, shown.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(Math.max(current - 1, 0));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(Math.max(shown.length - 1, 0));
    } else if (event.key === "Enter") {
      // Never submit the form from the search box.
      event.preventDefault();
      if (shown[current]) onPick(shown[current]);
    }
  }

  const typed = query.trim();
  return (
    <div className="space-y-2">
      <Input
        type="search"
        aria-label={searchLabel}
        aria-controls={listId}
        aria-activedescendant={shown[current] ? `${optionPrefix}-${current}` : undefined}
        placeholder={SITE_SEARCH.placeholder}
        autoComplete="off"
        value={query}
        onChange={(event) => {
          onQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        className="h-11 md:h-9"
      />
      {shown.length === 0 ? (
        <p className="px-1 py-4 text-center text-sm text-muted-foreground">
          {sites.length === 0
            ? `No ${noun} to choose from yet.`
            : `No ${noun} matches “${typed}”.`}
        </p>
      ) : (
        <ul
          role="listbox"
          id={listId}
          aria-label={searchLabel.replace(/^Search /, "")}
          className="max-h-[50dvh] overflow-y-auto"
        >
          {shown.map((site, index) => {
            const details = siteDetails(site);
            const open = openTicketsLabel(site);
            const optionId = `${optionPrefix}-${index}`;
            return (
              <li
                key={`${site.kind}:${site.id}`}
                id={optionId}
                role="option"
                aria-selected={site.id === selectedId}
                aria-label={siteLabel(site)}
                aria-describedby={`${optionId}-details`}
                data-active={index === current || undefined}
                onMouseEnter={() => setActive(index)}
                onClick={() => onPick(site)}
                className={cn(
                  "flex min-h-11 cursor-pointer flex-col justify-center gap-0.5 rounded-md px-3 py-1.5 text-sm",
                  "hover:bg-muted data-[active=true]:bg-muted",
                  site.id === selectedId && "font-medium",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 break-words">{siteLabel(site)}</span>
                  {site.kind === "service_plant" && (
                    <Badge variant="outline" className="shrink-0 font-normal">
                      Service-only
                    </Badge>
                  )}
                </span>
                <span id={`${optionId}-details`} className="space-y-0.5">
                  {details.length > 0 && (
                    <span className="block break-words text-xs text-muted-foreground">
                      {details.filter((d) => d !== "Service-only plant").join(" · ")}
                    </span>
                  )}
                  {open && (
                    <span className="block text-xs text-amber-700 dark:text-amber-300">{open}</span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {matches.length > shown.length && (
        <p className="px-1 text-xs text-muted-foreground">
          Showing the first {shown.length} of {matches.length} — type more of the name or number
          to narrow it.
        </p>
      )}
      {truncated && (
        <p className="px-1 text-xs text-muted-foreground">
          Only the first {sites.length.toLocaleString("en-IN")} by name are listed. For one not
          here, raise the ticket from their plant&apos;s page under Service-only plants, or ask
          the office to raise it from their project.
        </p>
      )}
      {onRecordPlant && (
        <button
          type="button"
          onClick={onRecordPlant}
          className="flex min-h-11 w-full items-center gap-2 rounded-md border border-dashed px-3 text-left text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden />
          Plant not installed by BSS — record it
        </button>
      )}
    </div>
  );
}
