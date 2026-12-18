"use client";

import { useRouter } from "next/navigation";
import { withClientUpdate, type ClientUpdateKey } from "@/lib/domain/client-updates";
import { navigateInPlace } from "@/lib/loading/navigation-events";

/**
 * For the dialogs whose action answers instead of redirecting (commissioning,
 * the documents handover): once saved, move to `path?wa=<key>` so the page
 * offers the customer the news on WhatsApp — what a redirecting action does
 * with its URL. Nothing happens without a key. The page is the one already on
 * screen, so this updates it in place rather than running the page-level bar.
 */
export function useClientUpdateNudge(path: string) {
  const router = useRouter();
  return (key: ClientUpdateKey | undefined) => {
    if (key) navigateInPlace(() => router.replace(withClientUpdate(path, key)));
  };
}
