"use client";

import { useRef } from "react";
import { ChevronDown, Repeat } from "lucide-react";
import { switchRole } from "@/app/(app)/switch/actions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ROLE_LABELS, canonicalRoles } from "@/lib/domain/role";
import type { UserRole } from "@/lib/types";

/** What fits beside the bell on a phone. */
const SHORT_LABELS: Record<UserRole, string> = {
  coordinator: "Coordinator",
  service_engineer: "Engineer",
  supervisor: "Supervisor",
  admin: "Admin",
  superadmin: "Super Admin",
};

/**
 * "Working as <Role>" in the header, for someone who holds more than one role:
 * it says which role they are working in — on a phone too — and switches to
 * another they hold. Nobody else sees it (an office role is held alone).
 *
 * Picking a role posts the switch (`switchRole`) through a form that stays
 * mounted outside the menu, so closing the menu cannot cancel it; the server
 * then sends them to the new role's home with "Now working as …". Picking the
 * role shown posts too: after a switch on another device this header can be
 * stale (the layout does not re-render on a navigation), and the server
 * switches back to it — or, when it is the role worked in, just re-renders.
 */
export function RoleSwitcher({ role, roles }: { role: UserRole; roles: readonly UserRole[] }) {
  const form = useRef<HTMLFormElement>(null);
  const chosen = useRef<HTMLInputElement>(null);
  const held = canonicalRoles(roles);
  if (held.length < 2) return null;

  const label = ROLE_LABELS[role];

  function choose(next: string) {
    if (!form.current || !chosen.current) return;
    chosen.current.value = next;
    form.current.requestSubmit();
  }

  return (
    <>
      <form ref={form} action={switchRole} className="hidden" aria-hidden>
        <input ref={chosen} type="hidden" name="role" defaultValue="" />
      </form>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            className="h-11 min-w-0 shrink gap-1.5 px-2.5 md:h-9"
            aria-label={`Working as ${label}. Switch role`}
          >
            {/* Left out below 400px: a 360px phone has no room for it beside the bell. */}
            <Repeat className="size-4 text-muted-foreground max-[400px]:hidden" aria-hidden />
            <span className="hidden text-muted-foreground lg:inline">Working as</span>
            <span className="truncate font-medium sm:hidden">{SHORT_LABELS[role]}</span>
            <span className="hidden font-medium sm:inline">{label}</span>
            <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel>Switch role</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={role} onValueChange={choose}>
            {held.map((r) => (
              <DropdownMenuRadioItem key={r} value={r} className="min-h-10">
                {ROLE_LABELS[r]}
                {r === role && (
                  <span className="text-xs text-muted-foreground">· working as</span>
                )}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <p className="px-1.5 py-1 text-xs text-muted-foreground">
            Your menu and home page change with the role, on every device you are signed in on.
          </p>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
