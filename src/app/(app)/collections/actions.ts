"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import {
  collectionsCsvRows,
  parseCollectionFilters,
  parseFollowup,
  type Followup,
} from "@/lib/domain/collections";
import { todayISO } from "@/lib/format";
import { fail, ok, type ActionResult } from "@/lib/result";
import { loadCollectionDesk, loggedOn } from "@/server/collections";
import { collectionsRepository } from "@/server/data/collections.repository";
import { str } from "@/server/form";

/**
 * The collection desk's actions. Office only (requireAdmin); RLS on
 * collection_followups (is_admin()) refuses anyone else again.
 */

export type FollowupFormState = ActionResult<{ message: string }> | null;

/** Log a follow-up on a sale: the outcome, a note, a promised day, the next follow-up day. */
export async function logFollowup(
  _prev: FollowupFormState,
  formData: FormData,
): Promise<FollowupFormState> {
  await requireAdmin();
  const parsed = parseFollowup(
    {
      workOrderId: str(formData.get("work_order_id")),
      outcome: str(formData.get("outcome")),
      note: str(formData.get("note")),
      promisedOn: str(formData.get("promised_on")),
      nextFollowupOn: str(formData.get("next_followup_on")),
    },
    todayISO(),
  );
  if (!parsed.ok) return parsed;
  const { error } = await collectionsRepository.create(parsed.data);
  if (error) return fail(error);
  revalidatePath("/collections");
  revalidatePath("/");
  return ok({ message: "Follow-up saved." });
}

/** One sale's follow-ups, newest first (read when its history is opened). */
export async function followupHistory(workOrderId: string): Promise<ActionResult<Followup[]>> {
  await requireAdmin();
  if (typeof workOrderId !== "string" || !/^[0-9a-f-]{36}$/i.test(workOrderId)) {
    return fail("This sale could not be found.");
  }
  try {
    return ok(await collectionsRepository.history(workOrderId));
  } catch (error) {
    console.error("[collections] history failed:", error);
    return fail("Could not read the follow-ups — please try again.");
  }
}

/**
 * The filtered list as CSV rows (built on the server under the same filters as
 * the page; the browser only saves them). No phone numbers.
 */
export async function exportCollections(
  query: Record<string, string>,
): Promise<ActionResult<string[][]>> {
  await requireAdmin();
  const params = typeof query === "object" && query !== null ? query : {};
  const filters = parseCollectionFilters(
    Object.fromEntries(
      Object.entries(params).filter(([, v]) => typeof v === "string"),
    ) as Record<string, string>,
  );
  try {
    const desk = await loadCollectionDesk(filters, todayISO());
    return ok(collectionsCsvRows(desk.matching, loggedOn));
  } catch (error) {
    console.error("[collections] export failed:", error);
    return fail("Could not build the CSV — please try again.");
  }
}
