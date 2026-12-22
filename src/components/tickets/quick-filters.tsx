"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useOptimistic } from "react";
import { useInPlaceTransition } from "@/components/layout/in-place";
import { Button } from "@/components/ui/button";
import { UNASSIGNED_ENGINEER_FILTER } from "@/lib/domain/ticket-workflow";
import { navigateInPlace } from "@/lib/loading/navigation-events";

/**
 * The desk's two daily questions in one tap: which jobs are mine (`me`, only
 * for someone tickets can be assigned to) and which open tickets have nobody.
 * They set the list's own engineer filter in the address, so the filter row
 * shows the same choice; a second tap clears it. A status picked before is
 * dropped: "Unassigned" is about open work.
 */
export function QuickFilters({ me }: { me?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [, startTransition] = useInPlaceTransition();
  const [query, setQuery] = useOptimistic(sp.toString());
  const shown = new URLSearchParams(query);
  const engineer = shown.get("engineer");

  const filters = [
    ...(me ? [{ value: me, label: "Assigned to me", on: engineer === me }] : []),
    {
      value: UNASSIGNED_ENGINEER_FILTER,
      label: "Unassigned",
      on: engineer === UNASSIGNED_ENGINEER_FILTER && !shown.get("status"),
    },
  ];

  function toggle(value: string, on: boolean) {
    const next = new URLSearchParams(query);
    next.delete("page");
    if (on) {
      next.delete("engineer");
    } else {
      next.set("engineer", value);
      next.delete("status");
    }
    const qs = next.toString();
    startTransition(() => {
      setQuery(qs);
      navigateInPlace(() =>
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }),
      );
    });
  }

  return (
    <div role="group" aria-label="Quick filters" className="flex gap-2">
      {filters.map(({ value, label, on }) => (
        <Button
          key={value}
          type="button"
          variant={on ? "default" : "outline"}
          aria-pressed={on}
          className="h-11 flex-1 sm:flex-none md:h-8"
          onClick={() => toggle(value, on)}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}
