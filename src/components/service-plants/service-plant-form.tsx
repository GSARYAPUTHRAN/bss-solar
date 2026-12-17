"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Loader2 } from "lucide-react";
import {
  createServicePlant,
  updateServicePlant,
  type PlantFormState,
} from "@/app/(app)/projects/service-plants/actions";
import { FormActions, FormError } from "@/components/layout";
import { Button } from "@/components/ui/button";
import type { BrandOptions } from "@/components/projects/brand-fields";
import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import { SERVICE_PLANTS_PATH, servicePlantPath } from "@/lib/domain/service-plant";
import type { ServicePlant, SiteOption } from "@/lib/types";
import { PlantFields, type PlantFieldDefaults } from "./plant-fields";

/**
 * Record a service-only plant, or change one (`plant`). Submitted from the
 * form's submit event, not its `action` prop, so what was typed stays when the
 * server refuses it (React resets a form after an action-prop submission).
 */
export function ServicePlantForm({
  plant,
  defaults,
  suggestions,
  sites,
  today,
}: {
  plant?: ServicePlant;
  /** For a new plant: what the search said (`plantPrefill`). */
  defaults?: PlantFieldDefaults;
  suggestions: BrandOptions;
  sites: readonly SiteOption[];
  today: string;
}) {
  const action = plant ? updateServicePlant : createServicePlant;
  const [state, dispatch, pending] = useActionState(
    async (prev: PlantFormState, formData: FormData): Promise<PlantFormState> => {
      try {
        return await action(prev, formData);
      } catch (failure) {
        // A redirect (saved, or the session expired) goes to the router.
        unstable_rethrow(failure);
        return { ok: false, error: SERVER_UNREACHABLE_MESSAGE };
      }
    },
    null,
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  }

  const cancelHref = plant ? servicePlantPath(plant.id) : SERVICE_PLANTS_PATH;

  return (
    <form onSubmit={onSubmit} className="space-y-5" aria-busy={pending}>
      <FormError message={state?.error} />
      {plant && <input type="hidden" name="id" value={plant.id} />}

      <PlantFields
        defaults={plant ?? defaults}
        suggestions={suggestions}
        sites={sites}
        exceptId={plant?.id ?? null}
        today={today}
      />

      <FormActions>
        <Button variant="outline" className="h-10 md:h-8" asChild>
          <Link href={cancelHref}>Cancel</Link>
        </Button>
        <Button type="submit" className="h-10 md:h-8" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" />
              Saving…
            </>
          ) : plant ? (
            "Save plant"
          ) : (
            "Record plant"
          )}
        </Button>
      </FormActions>
    </form>
  );
}
