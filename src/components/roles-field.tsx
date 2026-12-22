"use client";

import { useId, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ROLE_LABELS, canonicalRoles } from "@/lib/domain/role";
import { FIELD_ROLES, toggleHeldRole } from "@/lib/domain/team";
import type { UserRole } from "@/lib/types";
import { cn } from "@/lib/utils";

/** One line on what each role does, under its checkbox. */
const ROLE_HINTS: Partial<Record<UserRole, string>> = {
  coordinator: "Logs sales and follows their own clients.",
  service_engineer: "Works the service tickets assigned to them.",
  supervisor: "Runs the service desk: every ticket, assigning and scheduling.",
  admin: "Runs the office and sees everything. Held on its own.",
};

/** Said when nothing is ticked (the server refuses it too). */
export const NO_ROLE_CHOSEN = "Choose at least one role.";

function RoleOption({
  id,
  role,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  role: UserRole;
  checked: boolean;
  disabled?: boolean;
  onChange: (role: UserRole, on: boolean) => void;
}) {
  const box = `${id}-${role}`;
  return (
    <div
      className={cn(
        "flex min-h-11 items-start gap-3 rounded-lg border p-3 transition-colors",
        checked && "border-primary/50 bg-primary/5",
      )}
    >
      <Checkbox
        id={box}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(role, value === true)}
        aria-describedby={`${box}-hint`}
        className="mt-0.5 after:-inset-3"
      />
      <div className="space-y-0.5">
        <Label htmlFor={box} className="leading-snug">
          {ROLE_LABELS[role]}
        </Label>
        <p id={`${box}-hint`} className="text-xs text-muted-foreground">
          {ROLE_HINTS[role]}
        </p>
      </div>
    </div>
  );
}

/**
 * The roles a member holds, as a checkbox group: Coordinator, Service Engineer
 * and Supervisor in any combination, or Admin on its own (ticking one unticks
 * the other kind — `toggleHeldRole`). The Super Admin seat is never offered.
 * The server checks the same rules again (`parseHeldRoles`).
 */
export function RolesField({
  value,
  onChange,
  disabled,
  legend = "Roles",
}: {
  value: readonly UserRole[];
  onChange: (roles: UserRole[]) => void;
  disabled?: boolean;
  legend?: string;
}) {
  const id = useId();
  const roles = canonicalRoles(value);
  const toggle = (role: UserRole, on: boolean) => onChange(toggleHeldRole(roles, role, on));

  return (
    <fieldset className="space-y-2" aria-describedby={`${id}-help`}>
      <legend className="text-sm font-medium">{legend}</legend>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        Tick every role they work in. Admin is held on its own.
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium underline underline-offset-4 md:min-h-0">
          How roles work
        </summary>
        <p className="pb-1">
          Coordinator, Service Engineer and Supervisor can be held together — the member
          then switches between them from the header. Super Admin is not assignable here — it
          is set on the database.
        </p>
      </details>
      <div className="grid gap-2 sm:grid-cols-2">
        {FIELD_ROLES.map((role) => (
          <RoleOption
            key={role}
            id={id}
            role={role}
            checked={roles.includes(role)}
            disabled={disabled}
            onChange={toggle}
          />
        ))}
        <RoleOption
          id={id}
          role="admin"
          checked={roles.includes("admin")}
          disabled={disabled}
          onChange={toggle}
        />
      </div>
      {roles.length === 0 && (
        <p role="alert" className="text-xs text-destructive">
          {NO_ROLE_CHOSEN}
        </p>
      )}
    </fieldset>
  );
}

/**
 * `RolesField` for a plain server form: keeps its own ticks and posts each as
 * a `roles` field.
 */
export function RolesInput({
  name = "roles",
  defaultValue = ["coordinator"],
}: {
  name?: string;
  defaultValue?: readonly UserRole[];
}) {
  const [roles, setRoles] = useState<UserRole[]>(() => canonicalRoles(defaultValue));
  return (
    <>
      <RolesField value={roles} onChange={setRoles} />
      {roles.map((role) => (
        <input key={role} type="hidden" name={name} value={role} />
      ))}
    </>
  );
}
