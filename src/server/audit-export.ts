import { createHash } from "node:crypto";
import {
  CSV_HEADER,
  EXPORT_LIMIT,
  csvRow,
  csvText,
  describeFilters,
  exportFileName,
  type AuditFilters,
  type NameLookup,
} from "@/lib/domain/audit";
import { auditRepository } from "@/server/data/audit.repository";

/** The CSV's byte-order mark: Excel then reads ₹, dashes and Malayalam names as UTF-8. */
const BOM = "﻿";

export interface CsvExport {
  fileName: string;
  body: ReadableStream<Uint8Array>;
}

export interface CsvExportDone {
  count: number;
  truncated: boolean;
  sha256: string;
  /** The reader went away (or the read failed) before the end. */
  complete: boolean;
}

/**
 * The CSV of a filter set as a stream pulled one chunk of 1000 entries at a
 * time, so the table is never held in memory. After the last data row come
 * two summary lines: how many entries, whether the file was cut at the
 * limit, and the SHA-256 over the entries' fingerprints (the same figure the
 * evidence report prints). `onDone` runs exactly once when the stream ends,
 * is cancelled or fails — the caller records the export in the audit log.
 */
export function csvExport(
  filters: AuditFilters,
  todayIst: string,
  names: NameLookup,
  onDone: (done: CsvExportDone) => void | Promise<void>,
  limit = EXPORT_LIMIT,
): CsvExport {
  const encoder = new TextEncoder();
  const hash = createHash("sha256");
  const chunks = auditRepository.chunks(filters, todayIst, limit);
  let started = false;
  let count = 0;
  let finished = false;

  const finish = async (complete: boolean, truncated: boolean) => {
    if (finished) return;
    finished = true;
    await onDone({ count, truncated, sha256: hash.copy().digest("hex"), complete });
  };

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!started) {
          started = true;
          controller.enqueue(encoder.encode(BOM + csvText([[...CSV_HEADER]])));
        }
        const next = await chunks.next();
        if (next.done) {
          const { truncated } = next.value;
          const sha256 = hash.copy().digest("hex");
          controller.enqueue(
            encoder.encode(
              csvText([
                [
                  "# Summary",
                  `${count} ${count === 1 ? "entry" : "entries"}`,
                  truncated
                    ? `CUT at ${limit.toLocaleString("en-IN")} entries - narrow the date range and download again for the rest`
                    : "complete",
                  `SHA-256 ${sha256}`,
                ],
              ]),
            ),
          );
          controller.close();
          await finish(true, truncated);
          return;
        }
        const rows: string[][] = [];
        for (const entry of next.value) {
          hash.update(`${count > 0 || rows.length > 0 ? "\n" : ""}${entry.rowHash ?? ""}`);
          rows.push(csvRow(entry, names));
        }
        count += next.value.length;
        controller.enqueue(encoder.encode(csvText(rows)));
      } catch (error) {
        await finish(false, false);
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return?.({ count, truncated: false });
      await finish(false, false);
    },
  });

  return { fileName: exportFileName("csv", todayIst), body };
}

/** The fingerprint of a listing: SHA-256 over its entries' hashes, newest first. */
export function listingHash(rowHashes: readonly string[]): string {
  return createHash("sha256").update(rowHashes.join("\n")).digest("hex");
}

/** The filters as words, for the audit event that records an export. */
export function filterWords(filters: AuditFilters, names: NameLookup): string[] {
  return describeFilters(filters, names);
}
