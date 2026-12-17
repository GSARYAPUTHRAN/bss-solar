"use server";

import { revalidatePath } from "next/cache";
import { RedirectType, redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { homeForRole } from "@/config/navigation";
import { withFlash } from "@/lib/flash";
import { holdsRole, isUserRole } from "@/lib/domain/role";
import { safeReturnPath, switchedMessage } from "@/lib/domain/role-switch";
import { profilesRepository } from "@/server/data";

/**
 * Work in another role the signed-in person holds. Posted by the header's
 * role switcher (`role`) and by the /switch confirm page (`role` and `next`,
 * the page that asked for the role).
 *
 * The database decides (`switch_role()`): only the person themself, only a
 * role they hold. The active role belongs to the account, so the whole layout
 * is revalidated — menu, header, every page — and the person lands on `next`
 * when the confirm page sent one, otherwise on the new role's home: the page
 * they were on may not exist in the new role. The redirect replaces the entry,
 * so Back does not return to a page of the old role.
 */
export async function switchRole(formData: FormData): Promise<void> {
  const me = await requireProfile();
  const role = String(formData.get("role") ?? "");
  const next = safeReturnPath(formData.get("next"));

  if (!isUserRole(role) || !holdsRole(me.roles, role)) {
    redirect(
      withFlash(homeForRole(me.role), "You do not hold that role.", "error"),
      RedirectType.replace,
    );
  }

  if (role !== me.role) {
    const { error, notHeld } = await profilesRepository.switchRole(role);
    if (error) {
      // The office may have changed this person's roles a moment ago: show
      // them as they are now, wherever that leaves them.
      revalidatePath("/", "layout");
      redirect(
        withFlash(
          homeForRole(me.role),
          notHeld
            ? "You no longer hold that role — the office has changed your roles."
            : `Could not switch role: ${error}`,
          "error",
        ),
        RedirectType.replace,
      );
    }
  }

  revalidatePath("/", "layout");
  redirect(withFlash(next ?? homeForRole(role), switchedMessage(role)), RedirectType.replace);
}
