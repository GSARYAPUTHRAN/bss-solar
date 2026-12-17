import Link from "next/link";
import { MessageCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ClientUpdateLink } from "@/lib/domain/client-updates";

/**
 * The free WhatsApp updates: links that open the staff member's WhatsApp in a
 * chat with the customer, the message already typed — they check it and press
 * Send. Plain links in a new tab (the CSP allows no form to leave the app).
 */

const NEW_TAB = { target: "_blank", rel: "noopener noreferrer" } as const;

type Size = "default" | "sm";

/** Phone-sized tap targets, desktop-sized buttons. */
const HEIGHT: Record<Size, string> = { default: "h-10 md:h-8", sm: "h-10 md:h-7" };

/** A one-tap link to the customer's chat, styled as a button. */
export function WhatsAppLink({
  href,
  children,
  variant = "outline",
  size = "default",
  "aria-label": ariaLabel,
}: {
  href: string;
  children: React.ReactNode;
  variant?: "default" | "outline";
  size?: Size;
  "aria-label"?: string;
}) {
  return (
    <Button variant={variant} size={size} className={HEIGHT[size]} asChild>
      <a href={href} {...NEW_TAB} aria-label={ariaLabel}>
        <MessageCircle className="mr-2 h-4 w-4" aria-hidden />
        {children}
      </a>
    </Button>
  );
}

/** "WhatsApp client", disabled, with why (no number WhatsApp can reach). */
export function WhatsAppUnavailable({
  reason,
  id,
  size = "default",
}: {
  reason: string;
  id: string;
  size?: Size;
}) {
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="outline"
        size={size}
        className={HEIGHT[size]}
        disabled
        aria-describedby={id}
      >
        <MessageCircle className="mr-2 h-4 w-4" aria-hidden />
        WhatsApp client
      </Button>
      <span id={id} className="max-w-64 text-xs text-muted-foreground">
        {reason}
      </span>
    </span>
  );
}

/**
 * One message for the customer as a button ("WhatsApp client" on the approved
 * work order: the work has started). Disabled with the reason when there is no
 * number WhatsApp can reach; nothing at all when there is nothing to send.
 */
export function WhatsAppClientButton({
  link,
  unavailable,
  reasonId,
  size,
}: {
  link: ClientUpdateLink | null;
  unavailable: string | null;
  /** A page-unique id for the reason's text. */
  reasonId: string;
  size?: Size;
}) {
  if (unavailable) return <WhatsAppUnavailable reason={unavailable} id={reasonId} size={size} />;
  if (!link) return null;
  return (
    <WhatsAppLink href={link.href} size={size} aria-label={`WhatsApp client: ${link.label}`}>
      WhatsApp client
    </WhatsAppLink>
  );
}

/**
 * After the office records news for the customer (the project started, a step
 * done, the plant commissioned, the documents handed over): a reminder to tell
 * them, with the one-tap link for that message. Dismissing it is a link to the
 * same page without `?wa=`.
 */
export function ClientUpdateCallout({
  clientName,
  link,
  dismissHref,
}: {
  clientName: string;
  link: ClientUpdateLink;
  dismissHref: string;
}) {
  return (
    <div
      role="status"
      aria-label="WhatsApp update"
      className="flex flex-col gap-3 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between dark:border-emerald-500/30 dark:bg-emerald-500/10"
    >
      <div className="space-y-0.5">
        <p className="font-medium text-emerald-900 dark:text-emerald-200">
          Let {clientName} know on WhatsApp
        </p>
        <p className="text-emerald-800 dark:text-emerald-300">
          {link.label} — the message is typed for you; check it and press Send.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <WhatsAppLink href={link.href} variant="default">
          Send on WhatsApp
        </WhatsAppLink>
        <Button variant="ghost" className="h-10 md:h-8" asChild>
          <Link href={dismissHref} replace scroll={false}>
            <X className="mr-1 h-4 w-4" aria-hidden />
            Dismiss
          </Link>
        </Button>
      </div>
    </div>
  );
}
