"use client";

import { useEffect, useState } from "react";
import { History, Loader2 } from "lucide-react";
import { loadPickedSite } from "@/app/(app)/tickets/actions";
import { TicketStatusBadge } from "@/components/status-badges";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { formatDate } from "@/lib/format";
import type { SiteOption } from "@/lib/types";
import type { PickedSite } from "@/lib/domain/ticket-site";
import { SiteCard } from "./site-card";

type Loaded = { key: string; result: Awaited<ReturnType<typeof loadPickedSite>> };

/**
 * The picked site in full, under the ticket form's picker: the client, how to
 * reach and find them, the plant (system, panels, inverter, battery), who put
 * it in and when — and the tickets it already has, so a repeat complaint is
 * seen before a second ticket is raised. Read from the server when a site is
 * picked (the picker's own list carries only what it shows and searches).
 */
export function PickedSiteCard({ site, today }: { site: SiteOption | null; today: string }) {
  const key = site ? `${site.kind}:${site.id}` : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!site || !key) return;
    let live = true;
    loadPickedSite(site.kind, site.id).then(
      (result) => live && setLoaded({ key, result }),
      () =>
        live &&
        setLoaded({
          key,
          result: { ok: false, error: "Could not load the site's details — the ticket can still be raised." },
        }),
    );
    return () => {
      live = false;
    };
  }, [site, key]);

  if (!key) return null;
  const current = loaded?.key === key ? loaded.result : null;
  if (!current) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Reading the site&apos;s details…
      </p>
    );
  }
  if (!current.ok) {
    return <p className="text-sm text-muted-foreground">{current.error}</p>;
  }
  return <PickedSiteDetails picked={current.data} today={today} />;
}

function PickedSiteDetails({ picked, today }: { picked: PickedSite; today: string }) {
  return (
    <div className="space-y-3" data-testid="picked-site">
      <SiteCard site={picked.site} today={today} />
      <section aria-labelledby="picked-site-tickets" className="rounded-lg border p-4">
        <h3 id="picked-site-tickets" className="mb-2 flex items-center gap-2 text-sm font-semibold">
          <History className="h-4 w-4" aria-hidden /> Earlier service tickets
        </h3>
        {picked.tickets.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {picked.tickets.map((t) => (
              <li key={t.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2">
                <div className="min-w-0">
                  <p className="font-medium">
                    {t.ticket_no ?? "Ticket"} · {TICKET_TYPE_LABELS[t.ticket_type]}
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {formatDate(t.service_date ?? t.scheduled_date ?? t.created_at)}
                    </span>
                  </p>
                  {t.nature_of_complaint && (
                    <p className="break-words text-muted-foreground">{t.nature_of_complaint}</p>
                  )}
                </div>
                <TicketStatusBadge status={t.status} approval={t.approval} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
