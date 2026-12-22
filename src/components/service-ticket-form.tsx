"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ResultForm } from "@/components/result-form";
import { SubmitButton } from "@/components/submit-button";
import { Section, FormActions } from "@/components/layout";
import { FormSelect } from "@/components/form-select";
import { EngineerPicker } from "@/components/tickets/engineer-picker";
import { updateTicket } from "@/app/(app)/tickets/actions";
import { formatCurrency } from "@/lib/format";
import { TICKET_STATUS_LABELS, TICKET_TYPE_LABELS } from "@/lib/constants";
import { sheetPrefill } from "@/lib/domain/service-sheet";
import type { TicketAssignee } from "@/lib/domain/role";
import type {
  MpptReading,
  ServiceTicket,
  SpvStringReading,
  TicketStatus,
  TicketType,
} from "@/lib/types";

/** Short values sit two to a row on a phone, so the sheet is half as long there. */
const GRID = "grid grid-cols-2 items-end gap-4 lg:grid-cols-3";

/**
 * A labelled input. `inputMode` only picks the phone's keyboard: a reading is
 * still text, so "49.5 V" already on a sheet can be kept.
 */
function Text({
  name,
  label,
  type = "text",
  defaultValue,
  className,
  ...input
}: {
  name: string;
  label: string;
  defaultValue?: string | number | null;
} & Omit<ComponentProps<"input">, "name" | "defaultValue">) {
  return (
    <div className={className ?? "min-w-0 space-y-1.5"}>
      <Label htmlFor={name} className="text-xs">
        {label}
      </Label>
      <Input
        id={name}
        name={name}
        type={type}
        step={type === "number" ? "0.01" : undefined}
        defaultValue={defaultValue ?? ""}
        {...input}
      />
    </div>
  );
}

function defaultSpvStrings(t: ServiceTicket): SpvStringReading[] {
  const existing = t.spv_string_readings ?? [];
  return Array.from({ length: 5 }, (_, i) => {
    const found = existing.find((s) => s.string === i + 1);
    return found ?? { string: i + 1, voltage: "", ampere: "" };
  });
}

function defaultMppt(t: ServiceTicket): MpptReading[] {
  const existing = t.mppt_readings ?? [];
  return Array.from({ length: 2 }, (_, i) => {
    const found = existing.find((m) => m.mppt === i + 1);
    return (
      found ?? {
        mppt: i + 1,
        in_volt: "",
        out_volt: "",
        in_ampere: "",
        out_ampere: "",
      }
    );
  });
}

const MPPT_FIELDS = [
  { key: "in_volt", label: "In volt" },
  { key: "out_volt", label: "Out volt" },
  { key: "in_ampere", label: "In ampere" },
  { key: "out_ampere", label: "Out ampere" },
] as const satisfies readonly { key: keyof MpptReading; label: string }[];

/** A charge as typed: empty rather than 0, so a phone does not type after a zero. */
function chargeText(value: number | string | null | undefined): string {
  return Number(value ?? 0) === 0 ? "" : String(value);
}

/**
 * The desk's service sheet. The System make (the inverter), SPV make (the
 * panels) and capacity start from the site's record when the sheet has none,
 * and say so — the engineer corrects them from what is on the roof.
 *
 * Supervisors fill it on a phone at the site: a number keyboard for figures,
 * and a refusal or a lost connection keeps everything typed (`ResultForm`).
 */
export function ServiceTicketForm({
  ticket,
  engineers,
  canAddEngineer = false,
}: {
  ticket: ServiceTicket;
  /** Who a ticket may be assigned to: service engineers and supervisors. */
  engineers: TicketAssignee[];
  /** The viewer may add an engineer to the team when there is none (the office). */
  canAddEngineer?: boolean;
}) {
  const [spv, setSpv] = useState<SpvStringReading[]>(defaultSpvStrings(ticket));
  const [mppt, setMppt] = useState<MpptReading[]>(defaultMppt(ticket));
  const [charges, setCharges] = useState({
    service_charge: chargeText(ticket.service_charge),
    cost_of_spares: chargeText(ticket.cost_of_spares),
    amc_charge: chargeText(ticket.amc_charge),
  });

  const total = Object.values(charges).reduce((sum, value) => sum + (Number(value) || 0), 0);
  const makes = sheetPrefill(ticket, ticket.site);

  const updateSpv = (i: number, key: keyof SpvStringReading, val: string) => {
    setSpv((prev) =>
      prev.map((s, idx) => (idx === i ? { ...s, [key]: val } : s)),
    );
  };
  const updateMppt = (i: number, key: keyof MpptReading, val: string) => {
    setMppt((prev) =>
      prev.map((m, idx) => (idx === i ? { ...m, [key]: val } : m)),
    );
  };
  const charge = (name: keyof typeof charges, label: string) => (
    <Text
      name={name}
      label={label}
      type="number"
      inputMode="decimal"
      placeholder="0"
      value={charges[name]}
      onChange={(e) => setCharges((prev) => ({ ...prev, [name]: e.target.value }))}
    />
  );

  return (
    <ResultForm action={updateTicket} className="space-y-5">
      <input type="hidden" name="id" value={ticket.id} />
      <input
        type="hidden"
        name="spv_string_readings"
        value={JSON.stringify(spv)}
      />
      <input type="hidden" name="mppt_readings" value={JSON.stringify(mppt)} />

      <Section
        title="Visit"
        contentClassName="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="space-y-1.5">
          <Label htmlFor="ticket_type" className="text-xs">
            Ticket type
          </Label>
          <FormSelect
            id="ticket_type"
            name="ticket_type"
            defaultValue={ticket.ticket_type}
            options={(Object.keys(TICKET_TYPE_LABELS) as TicketType[]).map(
              (t) => ({ value: t, label: TICKET_TYPE_LABELS[t] }),
            )}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ticket_status" className="text-xs">
            Status
          </Label>
          <FormSelect
            id="ticket_status"
            name="status"
            defaultValue={ticket.status}
            options={(Object.keys(TICKET_STATUS_LABELS) as TicketStatus[]).map(
              (s) => ({ value: s, label: TICKET_STATUS_LABELS[s] }),
            )}
          />
        </div>
        <Text
          name="scheduled_date"
          label="Visit date"
          type="date"
          defaultValue={ticket.scheduled_date}
        />
        <Text
          name="service_date"
          label="Service date"
          type="date"
          defaultValue={ticket.service_date}
        />
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="assigned_to" className="text-xs">
            Service engineer
          </Label>
          <EngineerPicker
            engineers={engineers}
            defaultValue={ticket.assigned_to}
            current={ticket.assignee}
            canAddEngineer={canAddEngineer}
          />
          <p className="text-xs text-muted-foreground">
            Required while the ticket is open. Changing the engineer on an open
            ticket notifies both.
          </p>
        </div>
      </Section>

      {makes.prefilled.length > 0 && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          The make and capacity are filled in from the plant&apos;s record — this sheet had
          none. Correct them if the engineer found otherwise.
        </p>
      )}

      <Section title="System details" contentClassName={GRID}>
        <Text name="sys_capacity" label="Capacity" defaultValue={makes.sys_capacity} />
        <Text
          name="sys_loading_capacity"
          label="Loading capacity"
          defaultValue={ticket.sys_loading_capacity}
        />
        <Text name="sys_make" label="Make" defaultValue={makes.sys_make} />
        <Text name="sys_model" label="Model" defaultValue={ticket.sys_model} />
        <Text
          name="sys_serial_no"
          label="Serial no."
          defaultValue={ticket.sys_serial_no}
          className="col-span-2 min-w-0 space-y-1.5 lg:col-span-1"
        />
      </Section>

      <Section title="Battery details" contentClassName={GRID}>
        <Text
          name="bat_capacity_ah"
          label="Capacity / AH"
          defaultValue={ticket.bat_capacity_ah}
        />
        <Text name="bat_make" label="Make" defaultValue={ticket.bat_make} />
        <Text name="bat_model" label="Model" defaultValue={ticket.bat_model} />
        <Text
          name="bat_qty"
          label="Quantity"
          type="number"
          inputMode="numeric"
          defaultValue={ticket.bat_qty}
        />
        <Text
          name="bat_bank_nos"
          label="No. of battery banks"
          type="number"
          inputMode="numeric"
          defaultValue={ticket.bat_bank_nos}
        />
      </Section>

      <Section title="SPV (solar panel) details" contentClassName={GRID}>
        <Text
          name="spv_module_capacity"
          label="Module capacity"
          defaultValue={ticket.spv_module_capacity}
        />
        <Text name="spv_make" label="Make" defaultValue={makes.spv_make} />
        <Text name="spv_voc" label="VOC" inputMode="decimal" defaultValue={ticket.spv_voc} />
        <Text
          name="spv_total_nos"
          label="Total nos"
          type="number"
          inputMode="numeric"
          defaultValue={ticket.spv_total_nos}
        />
        <Text
          name="spv_total_watts"
          label="Total watts"
          type="number"
          inputMode="decimal"
          defaultValue={ticket.spv_total_watts}
        />
        <Text
          name="spv_no_of_strings"
          label="No. of strings"
          type="number"
          inputMode="numeric"
          defaultValue={ticket.spv_no_of_strings}
        />
      </Section>

      <Section title="Readings after service" contentClassName="space-y-5">
        <div>
          <p className="mb-2 text-sm font-medium">SPV string readings</p>
          <div className="space-y-2">
            <div className="flex gap-2 text-xs font-medium" aria-hidden>
              <span className="w-16 shrink-0" />
              <span className="flex-1">Voltage (V)</span>
              <span className="flex-1">Ampere (A)</span>
            </div>
            {spv.map((s, i) => (
              <div key={s.string} className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-xs text-muted-foreground">
                  String {s.string}
                </span>
                <Input
                  aria-label={`String ${s.string} voltage (V)`}
                  inputMode="decimal"
                  value={s.voltage}
                  onChange={(e) => updateSpv(i, "voltage", e.target.value)}
                />
                <Input
                  aria-label={`String ${s.string} ampere (A)`}
                  inputMode="decimal"
                  value={s.ampere}
                  onChange={(e) => updateSpv(i, "ampere", e.target.value)}
                />
              </div>
            ))}
          </div>
        </div>

        {mppt.map((m, i) => (
          <fieldset key={m.mppt} className="min-w-0">
            <legend className="mb-2 text-sm font-medium">MPPT {m.mppt} readings</legend>
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              {MPPT_FIELDS.map(({ key, label }) => (
                <div key={key} className="min-w-0 space-y-1.5">
                  <Label htmlFor={`mppt-${m.mppt}-${key}`} className="text-xs">
                    <span className="sr-only">MPPT {m.mppt} </span>
                    {label}
                  </Label>
                  <Input
                    id={`mppt-${m.mppt}-${key}`}
                    inputMode="decimal"
                    value={m[key]}
                    onChange={(e) => updateMppt(i, key, e.target.value)}
                  />
                </div>
              ))}
            </div>
          </fieldset>
        ))}

        <div className="grid grid-cols-2 items-end gap-4 sm:grid-cols-3">
          <Text
            name="battery_voltage"
            label="Battery voltage"
            inputMode="decimal"
            defaultValue={ticket.battery_voltage}
          />
          <Text
            name="charging_current"
            label="Charging current"
            inputMode="decimal"
            defaultValue={ticket.charging_current}
          />
          <Text
            name="battery_water_level"
            label="Battery water level"
            defaultValue={ticket.battery_water_level}
          />
        </div>
      </Section>

      <Section title="Complaint and findings" contentClassName="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="nature_of_complaint" className="text-xs">
            Complaint
          </Label>
          <Textarea
            id="nature_of_complaint"
            name="nature_of_complaint"
            rows={2}
            defaultValue={ticket.nature_of_complaint ?? ""}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="defects_found" className="text-xs">
            Defects found
          </Label>
          <Textarea
            id="defects_found"
            name="defects_found"
            rows={2}
            defaultValue={ticket.defects_found ?? ""}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="action_taken" className="text-xs">
            Action taken
          </Label>
          <Textarea
            id="action_taken"
            name="action_taken"
            rows={2}
            defaultValue={ticket.action_taken ?? ""}
          />
        </div>
      </Section>

      <Section
        title="Charges"
        contentClassName="grid grid-cols-2 items-end gap-4 lg:grid-cols-4"
      >
        {charge("service_charge", "Service charge")}
        {charge("cost_of_spares", "Cost of spares")}
        {charge("amc_charge", "AMC charge")}
        <div className="space-y-1.5">
          <p className="text-xs font-medium">Total</p>
          <div
            role="status"
            aria-label="Total charges"
            className="flex h-11 items-center rounded-md border md:h-8 bg-primary/5 px-3 text-sm font-semibold text-primary"
          >
            {formatCurrency(total)}
          </div>
        </div>
      </Section>

      <FormActions>
        <Button variant="outline" asChild>
          <Link href={`/tickets/${ticket.id}`}>Cancel</Link>
        </Button>
        <SubmitButton loadingText="Saving…">Save service sheet</SubmitButton>
      </FormActions>
    </ResultForm>
  );
}
