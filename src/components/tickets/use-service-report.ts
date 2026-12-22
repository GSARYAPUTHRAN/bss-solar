"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { ServiceSheetClient } from "@/lib/pdf";
import type { ServiceTicket } from "@/lib/types";

/** Makes the printable service sheet and downloads it; `loading` while it is made. */
export function useServiceReport(ticket: ServiceTicket, client?: ServiceSheetClient | null) {
  const [loading, setLoading] = useState(false);

  async function download() {
    try {
      setLoading(true);
      // Lazy-load jspdf (a large dependency) only when the user asks for a PDF,
      // so it never ships in the initial client bundle.
      const { generateServicePdf } = await import("@/lib/pdf");
      generateServicePdf(ticket, client ?? undefined);
      toast.success("Service report generated");
    } catch (e) {
      toast.error("Could not generate the PDF. Please try again.");
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  return { loading, download };
}
