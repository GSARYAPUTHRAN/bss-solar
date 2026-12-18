"use client";

import { useEffect, useOptimistic, useRef, useTransition, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRememberView } from "@/components/layout/return-link";
import { PROJECT_LIST_FILTER_KEYS } from "@/lib/domain/project-list";
import { cn } from "@/lib/utils";
import { navigateInPlace } from "@/lib/loading/navigation-events";

/**
 * Sort/paging state that only means something to the list. The search (`?q=`)
 * stays: the board searches the same way.
 */
const LIST_ONLY_PARAMS = ["sort", "dir", "page", "size"];

const PANEL_ID = "projects-view";
const tabId = (view: string) => `projects-view-${view}`;

type View = "board" | "list";

/**
 * Board/List tabs whose active tab lives in the URL (`?view=list`), so that
 * filtering/paginating the server-driven list (which re-renders the RSC) does
 * not reset the user back to the board.
 *
 * A switch is one navigation: the tab moves at once, the old view stays,
 * dimmed, until the new one has arrived. Radix tabs would ask twice for one
 * tap (on the press, then on the focus that follows it): they activate on the
 * press or Enter/Space only (`activationMode="manual"`), and a request for
 * the view already on its way is dropped — so the board is never downloaded
 * twice for one switch.
 *
 * The page's address — tab, filters, search — is remembered as the tracker's
 * view to come back to: a project's Back link returns here, not to the bare
 * board (ReturnLink).
 */
export function ProjectsTabs({
  view,
  viewerId,
  board,
  list,
}: {
  view: string;
  /** The signed-in person, whose view this is. */
  viewerId: string;
  board: ReactNode;
  list: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const current: View = view === "list" ? "list" : "board";
  const [pending, startTransition] = useTransition();
  const [shown, showView] = useOptimistic(current);
  // The view asked for last: the one on its way, or — once nothing is on its
  // way (it arrived, or the navigation was dropped) — the one shown.
  const asked = useRef<View>(current);
  useEffect(() => {
    if (!pending) asked.current = current;
  }, [pending, current]);

  const query = sp.toString();
  useRememberView(pathname, viewerId, query ? `${pathname}?${query}` : pathname);

  function setView(value: string) {
    const next: View = value === "list" ? "list" : "board";
    if (next === asked.current) return;
    asked.current = next;

    const params = new URLSearchParams(query);
    if (next === "board") {
      params.delete("view");
      // Leaving the list clears its list-only params.
      for (const k of [...LIST_ONLY_PARAMS, ...PROJECT_LIST_FILTER_KEYS]) {
        params.delete(k);
      }
    } else {
      params.set("view", next);
    }
    const qs = params.toString();
    startTransition(() => {
      showView(next);
      // In place: the panel below dims under its own spinner; no page bar.
      navigateInPlace(() =>
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }),
      );
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <Tabs value={shown} onValueChange={setView} activationMode="manual">
        <TabsList>
          {(["board", "list"] as const).map((value) => (
            <TabsTrigger key={value} value={value} id={tabId(value)} aria-controls={PANEL_ID}>
              {value === "board" ? "Board" : "List"}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {/* One panel: the view the server sent, kept (dimmed) until the next one arrives. */}
      <div
        role="tabpanel"
        id={PANEL_ID}
        aria-labelledby={tabId(current)}
        aria-busy={pending || undefined}
        className="relative text-sm outline-none"
      >
        {pending && (
          <div className="absolute inset-x-0 top-6 z-10 flex justify-center" aria-hidden>
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}
        <div className={cn("transition-opacity", pending && "pointer-events-none opacity-60")}>
          {current === "list" ? list : board}
        </div>
      </div>
    </div>
  );
}
