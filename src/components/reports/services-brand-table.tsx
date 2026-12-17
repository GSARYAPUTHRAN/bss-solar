import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { EquipmentKind } from "@/lib/domain/equipment";
import type { BrandComplaintRow } from "@/lib/domain/service-report";
import { cn } from "@/lib/utils";

const KIND_LABELS: Record<EquipmentKind, { column: string; caption: string; empty: string }> = {
  panel: {
    column: "Panel brand",
    caption: "Complaints per panel brand",
    empty: "No panel brands recorded on commissioned plants yet.",
  },
  inverter: {
    column: "Inverter brand",
    caption: "Complaints per inverter brand",
    empty: "No inverter brands recorded on commissioned plants yet.",
  },
};

/** A rate to two decimals ("0.25"), or a dash when there is no plant count. */
export function formatPerPlant(perPlant: number | null): string {
  return perPlant === null ? "—" : perPlant.toFixed(2);
}

/**
 * One kind's "Complaints by brand" table: each brand's commissioned plants,
 * the ad-hoc tickets raised on them in the period, and complaints per plant —
 * already sorted, highest rate first, "Not recorded" last.
 */
export function ServicesBrandTable({
  kind,
  rows,
}: {
  kind: EquipmentKind;
  rows: BrandComplaintRow[];
}) {
  const labels = KIND_LABELS[kind];
  return (
    <Table className="tabular-nums">
      <caption className="sr-only">{labels.caption}</caption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{labels.column}</TableHead>
          <TableHead scope="col" className="text-right" title="Live commissioned plants with the brand">
            Plants
          </TableHead>
          <TableHead scope="col" className="text-right" title="Ad-hoc tickets raised in the period">
            Complaints
          </TableHead>
          <TableHead scope="col" className="text-right" title="Complaints ÷ plants">
            Per plant
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={4} className="text-center text-muted-foreground">
              {labels.empty}
            </TableCell>
          </TableRow>
        ) : (
          rows.map((row) => (
            <TableRow key={row.recorded ? `b:${row.brand}` : "unrecorded"}>
              <TableHead
                scope="row"
                className={cn("font-medium", !row.recorded && "italic text-muted-foreground")}
              >
                {row.brand}
              </TableHead>
              <TableCell className="text-right">
                {row.plants === null ? "—" : row.plants}
              </TableCell>
              <TableCell className="text-right">{row.complaints}</TableCell>
              <TableCell className="text-right font-semibold">
                {formatPerPlant(row.perPlant)}
              </TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}
