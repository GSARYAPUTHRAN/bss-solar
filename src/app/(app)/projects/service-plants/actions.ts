"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireDeleter, requireTicketManager } from "@/lib/auth";
import { servicePlantsRepository } from "@/server/data";
import {
  PLANT_ALREADY_DELETED,
  PLANT_HAS_TICKETS,
  PLANT_NOT_FOUND,
} from "@/server/data/service-plants.repository";
import { plantFromForm } from "@/server/service-plants";
import { normaliseConsumerNumber } from "@/lib/domain/duplicate-sales";
import { SERVICE_PLANTS_PATH, servicePlantPath } from "@/lib/domain/service-plant";
import { withFlash } from "@/lib/flash";
import { text } from "@/server/form";

/**
 * Service-only plants: recorded and changed by the service desk (the office
 * and supervisors), deleted by DELETE_ROLES — RLS and the table's guard say the
 * same, and every delete is logged by the database.
 */

/** The plant form's answer when refused; a plant saved redirects to its page instead. */
export type PlantFormState = null | { ok: false; error: string };

/** Record a plant from the "Record a plant" page. */
export async function createServicePlant(
  _prev: PlantFormState,
  formData: FormData,
): Promise<PlantFormState> {
  await requireTicketManager();
  const plant = await plantFromForm(formData);
  if (!plant.ok) return { ok: false, error: plant.error };

  const { id, error } = await servicePlantsRepository.create(plant.data);
  if (error || !id) return { ok: false, error: error ?? "The plant could not be recorded." };

  revalidatePath(SERVICE_PLANTS_PATH);
  redirect(withFlash(servicePlantPath(id), "Plant recorded."));
}

/**
 * Change a plant's details. Its own consumer number is no clash, and it keeps
 * it even if a sale took that number since (as the database allows).
 */
export async function updateServicePlant(
  _prev: PlantFormState,
  formData: FormData,
): Promise<PlantFormState> {
  await requireTicketManager();
  const id = text(formData.get("id"));
  const current = await servicePlantsRepository.byId(id);
  if (!current) return { ok: false, error: PLANT_NOT_FOUND };

  const plant = await plantFromForm(formData, {
    exceptId: id,
    keepKey: normaliseConsumerNumber(current.consumer_number),
  });
  if (!plant.ok) return { ok: false, error: plant.error };

  const { error } = await servicePlantsRepository.update(id, plant.data);
  if (error) return { ok: false, error };

  revalidatePath(SERVICE_PLANTS_PATH);
  revalidatePath(servicePlantPath(id));
  // The plant's client shows on its tickets.
  revalidatePath("/tickets");
  redirect(withFlash(servicePlantPath(id), "Plant details saved."));
}

/**
 * Delete a plant recorded by mistake (DELETE_ROLES). One with tickets keeps
 * its history: move its tickets to another site first — the database refuses
 * it too.
 */
export async function deleteServicePlant(formData: FormData) {
  await requireDeleter();
  const id = text(formData.get("id"));
  const plant = await servicePlantsRepository.byId(id);
  if (!plant) redirect(withFlash(SERVICE_PLANTS_PATH, PLANT_ALREADY_DELETED, "error"));
  if (plant.tickets_total > 0) {
    redirect(`${servicePlantPath(id)}?error=${encodeURIComponent(PLANT_HAS_TICKETS)}`);
  }

  const { error } = await servicePlantsRepository.remove(id);
  if (error === PLANT_ALREADY_DELETED) {
    redirect(withFlash(SERVICE_PLANTS_PATH, error, "error"));
  }
  if (error) redirect(`${servicePlantPath(id)}?error=${encodeURIComponent(error)}`);

  revalidatePath(SERVICE_PLANTS_PATH);
  redirect(withFlash(SERVICE_PLANTS_PATH, `Plant of ${plant.client_name} deleted.`));
}
