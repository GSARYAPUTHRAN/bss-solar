"use client";

import { useRef, type ReactElement, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsDesktop } from "@/components/work-orders/use-desktop";

/**
 * A picker's button and what it opens: a bottom sheet on phones, a popover from
 * `md` up. The page arrives with the phone layout and only then learns the
 * screen's width, so the button is the same element in both: were each layout
 * to bring its own, a click made while the page was still starting up would
 * land on the one being replaced, and be lost.
 */
export function PickerPanel({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  popoverClassName,
  sheetClassName,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button, as an element that takes a ref. */
  trigger: ReactElement;
  /** The sheet's heading and line of help (the popover has neither). */
  title: ReactNode;
  description: ReactNode;
  popoverClassName?: string;
  sheetClassName?: string;
  children: ReactNode;
}) {
  const desktop = useIsDesktop();
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Popover open={open && desktop} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild ref={triggerRef} aria-expanded={open}>
          {trigger}
        </PopoverTrigger>
        {desktop && (
          <PopoverContent align="start" className={popoverClassName}>
            {children}
          </PopoverContent>
        )}
      </Popover>
      {!desktop && (
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetContent
            side="bottom"
            className={sheetClassName}
            // The button is not the sheet's own, so focus is handed back here.
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              triggerRef.current?.focus();
            }}
          >
            <SheetHeader>
              <SheetTitle>{title}</SheetTitle>
              <SheetDescription>{description}</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-4">{children}</div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}
