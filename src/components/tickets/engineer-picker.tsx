"use client";

import Link from "next/link";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ticketAssigneeLabel, type TicketAssignee } from "@/lib/domain/role";

/**
 * Picks who holds a ticket: a service engineer, or a supervisor sent on the
 * job (labelled "(Supervisor)" unless they are an engineer too). Only they are
 * offered — the DB rejects anyone else. `current` keeps a legacy assignee who
 * can no longer hold tickets selectable, so editing the sheet never silently
 * drops them; choosing someone else then requires one who can.
 *
 * With nobody to offer, the office is pointed to the team page to add an
 * engineer (`canAddEngineer`); a supervisor, who cannot open it, is told to
 * ask the office.
 */
export function EngineerPicker({
  id = "assigned_to",
  name = "assigned_to",
  engineers,
  defaultValue,
  current,
  required,
  canAddEngineer = false,
}: {
  id?: string;
  name?: string;
  engineers: TicketAssignee[];
  defaultValue?: string | null;
  current?: Pick<TicketAssignee, "id" | "full_name"> | null;
  required?: boolean;
  /** The viewer may add a member to the team (the office). */
  canAddEngineer?: boolean;
}) {
  const options = engineers.map((e) => ({ value: e.id, label: ticketAssigneeLabel(e) }));
  if (current && !engineers.some((e) => e.id === current.id)) {
    options.unshift({
      value: current.id,
      label: `${current.full_name} (not a service engineer or supervisor)`,
    });
  }

  if (options.length === 0) {
    return (
      <div
        id={id}
        role="status"
        className="flex flex-col gap-3 rounded-md border border-dashed bg-muted/30 p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
      >
        {canAddEngineer ? (
          <>
            <p className="text-muted-foreground">
              No service engineers yet. Add one to the team to assign tickets.
            </p>
            <Button asChild variant="outline" className="h-10">
              <Link href="/team/new">
                <UserPlus className="mr-2 h-4 w-4" /> Add engineer
              </Link>
            </Button>
          </>
        ) : (
          <p className="text-muted-foreground">
            No service engineers yet. Ask the office to add one to the team.
          </p>
        )}
      </div>
    );
  }

  return (
    <Select name={name} defaultValue={defaultValue ?? undefined} required={required}>
      <SelectTrigger id={id} className="h-10 w-full" aria-required={required}>
        <SelectValue placeholder="Select an engineer or supervisor" />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
