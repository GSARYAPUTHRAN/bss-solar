"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A list's filters. On a phone six of them stacked push the first row off the
 * screen, so they fold behind one button that says how many are on; from `sm`
 * up they sit in the toolbar's row as they always did, and the button is gone.
 */
export function FilterFold({ active, children }: { active: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="w-full sm:hidden"
        aria-expanded={open}
        aria-controls={id}
        aria-label={active > 0 ? `Filters, ${active} on` : "Filters"}
        onClick={() => setOpen((was) => !was)}
      >
        <SlidersHorizontal data-icon="inline-start" />
        Filters
        {active > 0 && <Badge>{active}</Badge>}
        <ChevronDown
          className={cn("ml-auto transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </Button>
      <div id={id} className={cn("flex-col gap-3 sm:contents", open ? "flex" : "hidden")}>
        {children}
      </div>
    </>
  );
}
