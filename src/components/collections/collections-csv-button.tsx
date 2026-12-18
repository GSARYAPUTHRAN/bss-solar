"use client";

import { useState } from "react";
import { FileSpreadsheet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { exportCollections } from "@/app/(app)/collections/actions";
import { downloadCsv } from "@/components/reports/download-file";
import { Button } from "@/components/ui/button";
import { collectionsFileName } from "@/lib/domain/collections";

/**
 * The filtered list as a CSV: built on the server under the same filters (an
 * office-only action), saved by the browser. No phone numbers in the file.
 */
export function CollectionsCsvButton({
  query,
  today,
}: {
  /** The page's filters, as the URL carries them. */
  query: Record<string, string>;
  today: string;
}) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const result = await exportCollections(query);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      downloadCsv(collectionsFileName(today), result.data);
      toast.success("CSV downloaded");
    } catch {
      toast.error("Could not build the CSV — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button type="button" variant="outline" className="h-11 md:h-8" onClick={download} disabled={busy}>
      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <FileSpreadsheet className="mr-2 h-4 w-4" aria-hidden />}
      Download CSV
    </Button>
  );
}
