"use client";

import { useState, useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import { Loader2, Pencil, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useLoading } from "@/lib/loading/loading-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FormError } from "@/components/layout";
import { RolesField } from "@/components/roles-field";
import { updateUserRoles } from "@/app/(app)/team/actions";
import { ROLE_LABELS, canonicalRoles, holdsRole } from "@/lib/domain/role";
import { parseHeldRoles, sameRoles } from "@/lib/domain/team";
import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import type { UserRole } from "@/lib/types";

/**
 * The roles a member holds, one badge each in rank order. With more than one,
 * the role they are working in now is filled in. `reason` says, on hover, why
 * the viewer may not change them (`roleChangeAuthority`).
 */
export function RoleBadges({
  roles,
  role,
  reason,
}: {
  roles: readonly UserRole[];
  /** The role they work in now. */
  role?: UserRole;
  reason?: string;
}) {
  // The Super Admin seat is the top of the hierarchy and is immutable from the
  // app — nobody, including the Super Admin, can change it here.
  if (holdsRole(roles, "superadmin")) {
    return (
      <Badge
        variant="outline"
        className="gap-1.5 border-amber-300 font-medium text-amber-800 dark:border-amber-500/40 dark:text-amber-300"
        title="Set directly on the database — not editable here"
      >
        <ShieldCheck className="h-3.5 w-3.5" />
        {ROLE_LABELS.superadmin}
      </Badge>
    );
  }
  const held = canonicalRoles(roles);
  const several = held.length > 1;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {held.map((r) => {
        const working = several && r === role;
        return (
          <Badge
            key={r}
            variant={working ? "secondary" : "outline"}
            className="font-medium"
            title={working ? `Working as ${ROLE_LABELS[r]} now` : reason}
          >
            {ROLE_LABELS[r]}
          </Badge>
        );
      })}
    </span>
  );
}

/**
 * The roles a member holds, with a button that changes them: a dialog with the
 * roles checkbox group (field roles together, or Admin alone) that saves
 * through `updateUserRoles`. Shown only where the viewer may change this
 * member's roles at all; the server asks again.
 */
export function RolesEditor({
  userId,
  name,
  roles,
  role,
}: {
  userId: string;
  name: string;
  roles: readonly UserRole[];
  role: UserRole;
}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<UserRole[]>(() => canonicalRoles(roles));
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const { trackPromise } = useLoading();

  // Render the immutable seat as a locked badge rather than a control that
  // would only be rejected on submit.
  if (holdsRole(roles, "superadmin")) return <RoleBadges roles={roles} />;

  function onOpenChange(next: boolean) {
    // Every opening starts from the roles as the page last showed them.
    if (next) {
      setChosen(canonicalRoles(roles));
      setError(undefined);
    }
    setOpen(next);
  }

  function save() {
    const parsed = parseHeldRoles(chosen);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if (sameRoles(parsed.data, roles)) {
      setOpen(false);
      return;
    }
    setError(undefined);
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof updateUserRoles>>;
      try {
        result = await trackPromise(updateUserRoles(userId, parsed.data));
      } catch (caught) {
        // A redirect (session expired) still goes to the router.
        unstable_rethrow(caught);
        setError(SERVER_UNREACHABLE_MESSAGE);
        return;
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(`Roles updated for ${name}.`);
      setOpen(false);
    });
  }

  return (
    <div className="flex items-center gap-1">
      <RoleBadges roles={roles} role={role} />
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-10 shrink-0 md:size-8"
            aria-label={`Change roles of ${name}`}
          >
            <Pencil />
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{`Roles of ${name}`}</DialogTitle>
            <DialogDescription>
              Changes take effect straight away. If the role they are working in is taken
              away, they move to the first role left.
            </DialogDescription>
          </DialogHeader>
          <FormError message={error} />
          <RolesField value={chosen} onChange={setChosen} disabled={pending} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className="h-10 md:h-8">
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="button"
              className="h-10 md:h-8"
              disabled={pending || chosen.length === 0}
              onClick={save}
            >
              {pending ? (
                <>
                  <Loader2 className="animate-spin" data-icon="inline-start" />
                  Saving…
                </>
              ) : (
                "Save roles"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
