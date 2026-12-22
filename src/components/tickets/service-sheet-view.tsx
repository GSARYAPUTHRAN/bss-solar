import { Field, FieldGrid, Section } from "@/components/layout";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCurrency } from "@/lib/format";
import type { ServiceTicket } from "@/lib/types";

/**
 * The read-only service sheet: equipment, post-service readings, resolution
 * and charges. Shared by the office and engineer ticket pages so both always
 * show the same record; editing happens only in ServiceTicketForm (office).
 * Parts with nothing in them are left out and named in one line.
 */
export function ServiceSheetView({
  ticket,
  hideComplaint = false,
}: {
  ticket: ServiceTicket;
  /** When the page already shows the complaint more prominently. */
  hideComplaint?: boolean;
}) {
  const { equipment, readings, findings, charges, empty } = filledParts(ticket);
  const complaint = hideComplaint ? null : ticket.nature_of_complaint;

  return (
    <div className="space-y-4">
      {(complaint || findings) && (
        <Section title={findings ? "Complaint and findings" : "Complaint"} contentClassName="space-y-4">
          {!hideComplaint && <Field label="Complaint" value={complaint} />}
          {findings && (
            <>
              <Field label="Defects found" value={ticket.defects_found} />
              <Field label="Action taken" value={ticket.action_taken} />
            </>
          )}
        </Section>
      )}

      {equipment.size > 0 && (
        <div className="grid gap-4 md:grid-cols-3">
          {equipment.has("System") && (
            <Section title="System" contentClassName="space-y-3">
              <Field label="Capacity" value={ticket.sys_capacity} />
              <Field label="Loading capacity" value={ticket.sys_loading_capacity} />
              <Field label="Make" value={ticket.sys_make} />
              <Field label="Model" value={ticket.sys_model} />
              <Field label="Serial no." value={ticket.sys_serial_no} />
            </Section>
          )}

          {equipment.has("Battery") && (
            <Section title="Battery" contentClassName="space-y-3">
              <Field label="Capacity / AH" value={ticket.bat_capacity_ah} />
              <Field label="Make" value={ticket.bat_make} />
              <Field label="Model" value={ticket.bat_model} />
              <Field label="Quantity" value={ticket.bat_qty} />
              <Field label="Battery banks" value={ticket.bat_bank_nos} />
            </Section>
          )}

          {equipment.has("SPV") && (
            <Section title="SPV" contentClassName="space-y-3">
              <Field label="Module capacity" value={ticket.spv_module_capacity} />
              <Field label="Make" value={ticket.spv_make} />
              <Field label="VOC" value={ticket.spv_voc} />
              <Field label="Total nos" value={ticket.spv_total_nos} />
              <Field label="Total watts" value={ticket.spv_total_watts} />
              <Field label="No. of strings" value={ticket.spv_no_of_strings} />
            </Section>
          )}
        </div>
      )}

      {readings && <ReadingsSection ticket={ticket} />}

      {charges && (
        <Section title="Charges">
          <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            <Field
              label="Service charge"
              value={formatCurrency(ticket.service_charge)}
            />
            <Field
              label="Cost of spares"
              value={formatCurrency(ticket.cost_of_spares)}
            />
            <Field label="AMC charge" value={formatCurrency(ticket.amc_charge)} />
            <div className="space-y-0.5">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Total
              </p>
              <p className="text-lg font-bold text-primary">
                {formatCurrency(ticket.total)}
              </p>
            </div>
          </div>
        </Section>
      )}

      {empty.length > 0 && (
        <p className="px-1 text-sm text-muted-foreground">
          Not filled in on the service sheet yet: {empty.join(", ")}.
        </p>
      )}
    </div>
  );
}

const filled = (...values: unknown[]) =>
  values.some((v) => v !== null && v !== undefined && String(v).trim() !== "");

/**
 * Which parts of the sheet hold anything. A new ticket's sheet is all blanks:
 * drawn in full it is several phone screens of dashes above the earlier visits,
 * so the blank parts are named in one line instead.
 */
function filledParts(t: ServiceTicket) {
  const parts = {
    System: filled(t.sys_capacity, t.sys_loading_capacity, t.sys_make, t.sys_model, t.sys_serial_no),
    Battery: filled(t.bat_capacity_ah, t.bat_make, t.bat_model, t.bat_qty, t.bat_bank_nos),
    SPV: filled(
      t.spv_module_capacity,
      t.spv_make,
      t.spv_voc,
      t.spv_total_nos,
      t.spv_total_watts,
      t.spv_no_of_strings,
    ),
    Readings:
      (t.spv_string_readings ?? []).some((s) => filled(s.voltage, s.ampere)) ||
      (t.mppt_readings ?? []).some((m) =>
        filled(m.in_volt, m.out_volt, m.in_ampere, m.out_ampere),
      ) ||
      filled(t.battery_voltage, t.charging_current, t.battery_water_level),
    Findings: filled(t.defects_found, t.action_taken),
    Charges: [t.service_charge, t.cost_of_spares, t.amc_charge, t.total].some((v) => Number(v) !== 0),
  };
  return {
    equipment: new Set((["System", "Battery", "SPV"] as const).filter((name) => parts[name])),
    readings: parts.Readings,
    findings: parts.Findings,
    charges: parts.Charges,
    empty: Object.entries(parts).flatMap(([name, has]) => (has ? [] : [name.toLowerCase()]))
      .map((name) => (name === "spv" ? "SPV" : name)),
  };
}

function ReadingsSection({ ticket }: { ticket: ServiceTicket }) {
  const strings = ticket.spv_string_readings ?? [];
  const mppts = ticket.mppt_readings ?? [];

  return (
    <Section title="Readings after service" contentClassName="space-y-5">
      {strings.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium">SPV string readings</p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>String</TableHead>
                <TableHead>Voltage</TableHead>
                <TableHead>Ampere</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {strings.map((s) => (
                <TableRow key={s.string}>
                  <TableCell>String {s.string}</TableCell>
                  <TableCell>{s.voltage || "—"}</TableCell>
                  <TableCell>{s.ampere || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {mppts.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium">MPPT readings</p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>MPPT</TableHead>
                <TableHead>In volt</TableHead>
                <TableHead>Out volt</TableHead>
                <TableHead>In ampere</TableHead>
                <TableHead>Out ampere</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {mppts.map((m) => (
                <TableRow key={m.mppt}>
                  <TableCell>MPPT {m.mppt}</TableCell>
                  <TableCell>{m.in_volt || "—"}</TableCell>
                  <TableCell>{m.out_volt || "—"}</TableCell>
                  <TableCell>{m.in_ampere || "—"}</TableCell>
                  <TableCell>{m.out_ampere || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <FieldGrid cols={3}>
        <Field label="Battery voltage" value={ticket.battery_voltage} />
        <Field label="Charging current" value={ticket.charging_current} />
        <Field label="Battery water level" value={ticket.battery_water_level} />
      </FieldGrid>
    </Section>
  );
}
