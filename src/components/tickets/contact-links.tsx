import { MapPin, MessageCircle, Phone } from "lucide-react";
import { mapsSearchHref, telHref, whatsappHref } from "@/lib/domain/contact-links";
import { isMapLink } from "@/lib/domain/service-plant";
import { siteMapLink } from "@/lib/domain/ticket-site";
import { cn } from "@/lib/utils";

// Field staff tap these on a phone, so each link is a full-height (≥40px) row
// target rather than a bare inline anchor.
const LINK_CLASS =
  "inline-flex min-h-10 items-center gap-2 rounded-md py-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** A phone number that dials on tap; plain text when it is not dialable. */
export function PhoneLink({
  phone,
  className,
}: {
  phone: string | null | undefined;
  className?: string;
}) {
  if (!phone) return <span className="text-sm text-muted-foreground">—</span>;
  const href = telHref(phone);
  if (!href) return <span className={cn("text-sm", className)}>{phone}</span>;
  return (
    <a href={href} className={cn(LINK_CLASS, className)} aria-label={`Call ${phone}`}>
      <Phone className="h-4 w-4 shrink-0" aria-hidden />
      <span className="tabular-nums">{phone}</span>
    </a>
  );
}

/** An address that opens in Google Maps (the Maps app on a phone). */
export function AddressLink({
  address,
  className,
}: {
  address: string | null | undefined;
  className?: string;
}) {
  const href = mapsSearchHref(address);
  if (!address || !href) {
    return <span className="text-sm text-muted-foreground">—</span>;
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(LINK_CLASS, "items-start text-left", className)}
      aria-label={`Open ${address} in Google Maps`}
    >
      <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span className="whitespace-pre-line break-words">{address}</span>
    </a>
  );
}

/**
 * A chat with the client on WhatsApp (the app on a phone), with nothing typed:
 * an engineer sends "on my way" or asks for a photo of the inverter's screen.
 * Nothing when the phone field holds no number WhatsApp can reach.
 */
export function WhatsAppChatLink({
  phone,
  className,
}: {
  phone: string | null | undefined;
  className?: string;
}) {
  const href = whatsappHref(phone, "");
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(LINK_CLASS, className)}
      aria-label={`WhatsApp ${phone}`}
    >
      <MessageCircle className="h-4 w-4 shrink-0" aria-hidden />
      WhatsApp
    </a>
  );
}

/**
 * Where the site is, one tap from Maps: the pin saved for it when there is one
 * ("Open location", the address written above it), else the address opened as
 * a Maps search. One link either way.
 */
export function SiteAddressLink({
  address,
  locationUrl,
  className,
}: {
  address: string | null | undefined;
  locationUrl: string | null | undefined;
  className?: string;
}) {
  const link = siteMapLink({ address: address ?? null, location_url: locationUrl ?? null });
  if (!link) return <span className="text-sm text-muted-foreground">—</span>;
  if (!link.pinned) return <AddressLink address={address} className={className} />;
  return (
    <span className={cn("flex flex-col items-start", className)}>
      {address?.trim() && (
        <span className="whitespace-pre-line break-words text-sm">{address}</span>
      )}
      <a
        href={link.href}
        target="_blank"
        rel="noopener noreferrer"
        className={LINK_CLASS}
        aria-label="Open location in Google Maps"
      >
        <MapPin className="h-4 w-4 shrink-0" aria-hidden />
        Open location
      </a>
    </span>
  );
}

/**
 * The site's saved map pin as "Open location" (a dash when none is saved) —
 * the sale's and the project's pages, next to the address.
 */
export function LocationLink({
  locationUrl,
  className,
}: {
  locationUrl: string | null | undefined;
  className?: string;
}) {
  if (!isMapLink(locationUrl)) return <span className="text-sm text-muted-foreground">—</span>;
  return (
    <a
      href={locationUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(LINK_CLASS, className)}
      aria-label="Open location in Google Maps"
    >
      <MapPin className="h-4 w-4 shrink-0" aria-hidden />
      Open location
    </a>
  );
}
