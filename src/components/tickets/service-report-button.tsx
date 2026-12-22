"use client";

import { FileDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ServiceSheetClient } from "@/lib/pdf";
import type { ServiceTicket } from "@/lib/types";
import { useServiceReport } from "./use-service-report";

/**
 * Downloads the printable service sheet. `client` overrides the customer block
 * when the ticket's project is not readable by the viewer — a service engineer
 * gets site details from engineer_tickets(), never from the work order.
 */
export function ServiceReportButton({
  ticket,
  client,
  className,
}: {
  ticket: ServiceTicket;
  client?: ServiceSheetClient | null;
  className?: string;
}) {
  const { loading, download } = useServiceReport(ticket, client);

  return (
    <Button onClick={download} disabled={loading} className={className}>
      {loading ? (
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      ) : (
        <FileDown className="mr-2 h-4 w-4" />
      )}
      Download PDF
    </Button>
  );
}
