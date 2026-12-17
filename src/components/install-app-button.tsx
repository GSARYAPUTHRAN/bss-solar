"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SERVICE_WORKER_URL } from "@/components/notifications/push-client";
import { installHelp, installPlatform, isRunningAsApp, type InstallHelp } from "@/lib/install-app";
import { cn } from "@/lib/utils";

/** Chromium's install offer (not in the DOM typings). */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * "prompt": the browser offered a one-click install; "manual": it did not (or
 * not yet), so the button explains the steps; "installed": hide the button.
 */
export type InstallState = "prompt" | "manual" | "installed";

export interface InstallPromptStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): InstallState;
  /** Show the browser's install prompt. Resolves with the outcome. */
  prompt(): Promise<"accepted" | "dismissed" | "unavailable">;
}

/**
 * Keeps the browser's install offer. Chromium fires `beforeinstallprompt` once
 * the page qualifies; keeping the event lets the button show the real prompt
 * later. Android's own mini-banner is held back (preventDefault) only while a
 * button is on screen to replace it — once signed in, Chrome's own UI stays.
 */
export function createInstallPromptStore(win: Window): InstallPromptStore {
  let offer: BeforeInstallPromptEvent | null = null;
  let installed = false;
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());

  win.addEventListener("beforeinstallprompt", (event) => {
    if (listeners.size > 0) event.preventDefault();
    offer = event as BeforeInstallPromptEvent;
    changed();
  });
  win.addEventListener("appinstalled", () => {
    offer = null;
    installed = true;
    changed();
  });

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      if (installed || isRunningAsApp(win)) return "installed";
      return offer ? "prompt" : "manual";
    },
    async prompt() {
      const current = offer;
      if (!current) return "unavailable";
      // An offer can be shown only once; the browser makes a new one if needed.
      offer = null;
      changed();
      await current.prompt();
      const { outcome } = await current.userChoice;
      return outcome;
    },
  };
}

/**
 * Created when this module loads, so an offer that arrives before the button
 * has rendered is not missed.
 */
const sharedStore: InstallPromptStore | null =
  typeof window === "undefined" ? null : createInstallPromptStore(window);

const SERVER_STATE = (): InstallState => "manual";
const NO_SUBSCRIPTION = () => () => {};

/**
 * Small icon on the sign-in screen that installs BSS Ops as an app: one click
 * where the browser can prompt (Chrome, Edge, Android), otherwise the steps for
 * this browser (iPhone and Mac Safari, Firefox). Hidden inside the installed
 * app. It also registers the service worker, which Chrome needs before it will
 * offer the prompt, and which shows an offline page when there is no signal.
 */
export function InstallAppButton({
  store = sharedStore,
  className,
}: {
  store?: InstallPromptStore | null;
  className?: string;
}) {
  const state = useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store?.getSnapshot ?? SERVER_STATE,
    SERVER_STATE,
  );
  const [help, setHelp] = useState<InstallHelp | null>(null);
  const iconRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register(SERVICE_WORKER_URL, { scope: "/", updateViaCache: "none" })
      .catch(() => {
        // Without it the button still explains the steps; nothing to show.
      });
  }, []);

  if (state === "installed") return null;

  async function onClick() {
    if (state === "prompt" && store) {
      const outcome = await store.prompt();
      if (outcome === "accepted") toast.success("Installing BSS Ops…");
      if (outcome !== "unavailable") return;
    }
    const platform = installPlatform(navigator.userAgent, navigator.maxTouchPoints);
    setHelp(installHelp(platform, window.location.host));
  }

  return (
    <>
      <Button
        ref={iconRef}
        variant="ghost"
        size="icon"
        aria-label="Install the BSS Ops app"
        title="Install the app"
        onClick={onClick}
        // Also hidden by CSS inside the installed app, before any script runs.
        className={cn("size-10 md:size-8 [@media(display-mode:standalone)]:hidden", className)}
      >
        <Download className="h-5 w-5" />
      </Button>

      <Dialog open={help !== null} onOpenChange={(open) => !open && setHelp(null)}>
        <DialogContent
          className="sm:max-w-md"
          // Back to the icon: the dialog was opened from a click handler, so
          // Radix has no trigger element to return focus to.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            iconRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Install BSS Ops</DialogTitle>
            <DialogDescription>
              Get BSS Ops on your phone or computer, with your other apps. It opens in its own
              window, without the browser around it.
            </DialogDescription>
          </DialogHeader>
          {help && (
            <>
              <ol className="list-decimal space-y-2 pl-5 text-sm">
                {help.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              {help.note && <p className="text-sm text-muted-foreground">{help.note}</p>}
            </>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button className="h-10 md:h-8">Got it</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
