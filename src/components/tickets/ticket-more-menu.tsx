"use client";

import Link from "next/link";
import { ArrowRightLeft, ExternalLink, FileDown, Loader2, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ServiceTicket } from "@/lib/types";
import { useServiceReport } from "./use-service-report";

const ITEM = "min-h-11 gap-2 px-3";

/**
 * On a phone, what the desk needs from a ticket less often than its sheet, one
 * tap away instead of three rows of buttons above the ticket. A PC shows them
 * as buttons in the page header.
 */
export function TicketMoreMenu({
  ticket,
  projectHref,
  plantHref,
}: {
  ticket: ServiceTicket;
  projectHref: string | null;
  plantHref: string | null;
}) {
  const { loading, download } = useServiceReport(ticket);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" className="h-11 md:hidden" disabled={loading}>
          {loading ? (
            <Loader2 className="animate-spin" data-icon="inline-start" />
          ) : (
            <MoreHorizontal aria-hidden data-icon="inline-start" />
          )}
          More
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60 md:hidden">
        <DropdownMenuItem className={ITEM} onSelect={download}>
          <FileDown aria-hidden /> Download PDF
        </DropdownMenuItem>
        <DropdownMenuItem className={ITEM} asChild>
          <Link href={`/tickets/${ticket.id}/move`}>
            <ArrowRightLeft aria-hidden /> Move to another site
          </Link>
        </DropdownMenuItem>
        {projectHref && (
          <DropdownMenuItem className={ITEM} asChild>
            <Link href={projectHref}>
              <ExternalLink aria-hidden /> Open project
            </Link>
          </DropdownMenuItem>
        )}
        {plantHref && (
          <DropdownMenuItem className={ITEM} asChild>
            <Link href={plantHref}>
              <ExternalLink aria-hidden /> Open plant
            </Link>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
