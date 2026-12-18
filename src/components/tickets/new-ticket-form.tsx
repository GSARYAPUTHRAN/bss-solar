"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Loader2 } from "lucide-react";
import { submitTicket, type TicketFormState } from "@/app/(app)/tickets/actions";
import { FormActions, FormError, FormField, FormGrid } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormSelect } from "@/components/form-select";
import type { BrandOptions } from "@/components/projects/brand-fields";
import { PlantFields } from "@/components/service-plants/plant-fields";
import { EngineerPicker } from "@/components/tickets/engineer-picker";
import { SitePicker } from "@/components/tickets/site-picker";
import { PickedSiteCard } from "@/components/tickets/picked-site-card";
import { SERVER_UNREACHABLE_MESSAGE, TICKET_TYPE_LABELS } from "@/lib/constants";
import { plantPrefill } from "@/lib/domain/service-plant";
import type { ServiceEngineer } from "@/server/data/profiles.repository";
import type { SiteOption, TicketType } from "@/lib/types";

const TICKET_TYPE_OPTIONS = (Object.keys(TICKET_TYPE_LABELS) as TicketType[]).map((t) => ({
  value: t,
  label: TICKET_TYPE_LABELS[t],
}));

/** A BSS project's visit defaults to its routine check; a plant BSS did not install, to an ad-hoc one. */
function defaultTypeFor(plant: boolean): TicketType {
  return plant ? "adhoc" : "routine_6m";
}

/**
 * The service desk's new ticket: the site (picked — a BSS project or a
 * service-only plant — or recorded here as a plant BSS did not install), the
 * kind of visit, the engineer who will go, a date and the complaint.
 *
 * Submitted through `submitTicket` from the form's submit event, not its
 * `action` prop: React resets a form after an action-prop submission, which
 * would wipe a new plant's details when the server refuses something. If the
 * plant was recorded but the ticket was not, the plant comes back picked, so
 * trying again cannot record it twice.
 *
 * "Record it" starts the plant's fields from what was being searched for in
 * the picker (else `initialQuery`), so a number typed there is not typed
 * twice. Going back to the list only hides the fields — disabled, so nothing
 * of them posts — and recording again shows what was typed; a new search
 * starts them afresh.
 */
export function NewTicketForm({
  sites,
  truncated,
  initialSite,
  initialQuery,
  engineers,
  canAddEngineer,
  suggestions,
  today,
  error: initialError,
}: {
  sites: readonly SiteOption[];
  truncated: boolean;
  initialSite: SiteOption | null;
  initialQuery: string;
  engineers: ServiceEngineer[];
  /** The office: it may add an engineer, and approves the sales the list fills with. */
  canAddEngineer: boolean;
  suggestions: BrandOptions;
  today: string;
  /** A refusal carried in the URL (`?error=`). */
  error?: string;
}) {
  const [recorded, setRecorded] = useState<SiteOption[]>([]);
  const [site, setSite] = useState<SiteOption | null>(initialSite);
  const [recording, setRecording] = useState(false);
  /** What the plant's fields were started from; null until "record it" is first chosen. */
  const [plantSeed, setPlantSeed] = useState<string | null>(null);
  const [type, setType] = useState<TicketType>(
    defaultTypeFor(initialSite?.kind === "service_plant"),
  );
  const [typeChosen, setTypeChosen] = useState(false);

  const [state, dispatch, pending] = useActionState(
    async (prev: TicketFormState, formData: FormData): Promise<TicketFormState> => {
      let result: TicketFormState;
      try {
        result = await submitTicket(prev, formData);
      } catch (failure) {
        // A redirect (the ticket raised, or the session expired) goes to the router.
        unstable_rethrow(failure);
        return { ok: false, error: SERVER_UNREACHABLE_MESSAGE };
      }
      const plant = result?.recordedPlant;
      if (plant) {
        setRecorded((list) => [...list, plant]);
        setRecording(false);
        setPlantSeed(null);
        setSite(plant);
      }
      return result;
    },
    null,
  );

  function follow(plant: boolean) {
    if (!typeChosen) setType(defaultTypeFor(plant));
  }

  function pick(next: SiteOption) {
    setRecording(false);
    setSite(next);
    follow(next.kind === "service_plant");
  }

  function record(query: string) {
    setRecording(true);
    setSite(null);
    follow(true);
    setPlantSeed((seed) =>
      seed === null ? query || initialQuery : query && query !== seed ? query : seed,
    );
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  }

  const allSites = recorded.length > 0 ? [...recorded, ...sites] : sites;
  const error = state?.error ?? initialError;

  return (
    <form onSubmit={onSubmit} className="space-y-5" aria-busy={pending}>
      <FormError message={error} />

      <FormField
        label="Project / Site"
        htmlFor="site"
        required
        hint={
          allSites.length === 0
            ? canAddEngineer
              ? "No clients or plants yet. Approve a work order, or record a plant BSS did not install."
              : "No clients or plants yet. BSS clients appear here once the office approves their sale; a plant BSS did not install, record here."
            : "Search a client's name, phone or consumer number."
        }
      >
        <SitePicker
          id="site"
          sites={allSites}
          value={site}
          onChange={pick}
          truncated={truncated}
          initialQuery={initialQuery}
          onRecordPlant={record}
          recording={recording}
          required
          requiredMessage="Choose the client or plant this ticket is for — or record a plant BSS did not install."
        />
      </FormField>

      {!recording && <PickedSiteCard site={site} today={today} />}

      {recording && <input type="hidden" name="new_plant" value="1" />}
      {plantSeed !== null && (
        <fieldset
          key={plantSeed}
          hidden={!recording}
          disabled={!recording}
          className="min-w-0 space-y-4 rounded-lg border p-4"
        >
          <legend className="px-1 text-sm font-semibold">Plant not installed by BSS</legend>
          <p className="text-sm text-muted-foreground">
            It is recorded with the ticket and listed under Projects → Service-only plants, so the
            next call finds it.{" "}
            <button
              type="button"
              onClick={() => setRecording(false)}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Pick a client on the list instead
            </button>
          </p>
          <PlantFields
            defaults={plantPrefill(plantSeed)}
            suggestions={suggestions}
            sites={allSites}
            onPickSite={pick}
            today={today}
          />
        </fieldset>
      )}

      <FormGrid>
        <FormField label="Ticket type" htmlFor="ticket_type">
          <FormSelect
            id="ticket_type"
            name="ticket_type"
            value={type}
            onValueChange={(next) => {
              setType(next as TicketType);
              setTypeChosen(true);
            }}
            options={TICKET_TYPE_OPTIONS}
          />
        </FormField>
        <FormField
          label="Scheduled date"
          htmlFor="scheduled_date"
          hint="Setting a visit date marks the ticket Scheduled."
        >
          <Input id="scheduled_date" name="scheduled_date" type="date" />
        </FormField>
      </FormGrid>

      <FormField
        label="Service engineer"
        htmlFor="assigned_to"
        required
        hint={
          engineers.length > 0 ? "They are notified and the ticket appears on their phone." : undefined
        }
      >
        <EngineerPicker engineers={engineers} required canAddEngineer={canAddEngineer} />
      </FormField>

      <FormField label="Nature of complaint / reason" htmlFor="nature_of_complaint">
        <Textarea
          id="nature_of_complaint"
          name="nature_of_complaint"
          rows={3}
          placeholder="Describe the issue or routine check scope…"
        />
      </FormField>

      <FormActions>
        <Button variant="outline" asChild>
          <Link href="/tickets">Cancel</Link>
        </Button>
        <Button type="submit" disabled={pending || engineers.length === 0}>
          {pending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" />
              Creating…
            </>
          ) : (
            "Create Ticket"
          )}
        </Button>
      </FormActions>
    </form>
  );
}
