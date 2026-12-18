"use client";

import {
  createContext,
  useContext,
  useMemo,
  useTransition,
  type ReactNode,
  type TransitionStartFunction,
} from "react";
import { cn } from "@/lib/utils";

/** A transition's pending flag and its start, as useTransition gives them. */
type InPlace = readonly [pending: boolean, start: TransitionStartFunction];

const InPlaceContext = createContext<InPlace | null>(null);

/**
 * One transition shared by a control that updates the page in place (a month
 * picker) and the part of the page it updates. The control starts the change
 * with `useInPlaceTransition()`; each `InPlaceBody` inside the scope dims
 * while it is on its way — the old figures stay readable, the page-level bar
 * stays out of it, and nothing outside the scope is covered.
 */
export function InPlaceScope({ children }: { children: ReactNode }) {
  const [pending, start] = useTransition();
  const value = useMemo<InPlace>(() => [pending, start], [pending, start]);
  return <InPlaceContext value={value}>{children}</InPlaceContext>;
}

/** The scope's transition, or the control's own outside any scope. */
export function useInPlaceTransition(): InPlace {
  const own = useTransition();
  return useContext(InPlaceContext) ?? own;
}

/**
 * What a change in the scope replaces: dimmed, marked busy and inert until it
 * has — the old figures stay readable, but nothing in them can be used: a
 * download tapped meanwhile would export the previous month while the picker
 * already shows the new one.
 */
export function InPlaceBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const pending = useContext(InPlaceContext)?.[0] ?? false;
  return (
    <div
      aria-busy={pending || undefined}
      inert={pending || undefined}
      data-in-place-body=""
      className={cn(
        "transition-opacity",
        pending && "pointer-events-none opacity-60",
        className,
      )}
    >
      {children}
    </div>
  );
}
