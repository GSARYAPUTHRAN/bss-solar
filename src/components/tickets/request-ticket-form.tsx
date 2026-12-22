"use client";

import Link from "next/link";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { requestTicket } from "@/app/(app)/tickets/actions";
import { FormActions, FormError, FormField } from "@/components/layout";
import { FormSelect } from "@/components/form-select";
import { useProjectAction } from "@/components/projects/use-project-action";
import { SitePicker } from "@/components/tickets/site-picker";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { REQUEST_ID_FIELD, newRequestId } from "@/lib/domain/request-id";
import type { SiteOption, TicketType } from "@/lib/types";

const TICKET_TYPE_OPTIONS = (Object.keys(TICKET_TYPE_LABELS) as TicketType[]).map((t) => ({
  value: t,
  label: TICKET_TYPE_LABELS[t],
}));

/** Coordinators send these from a phone: 44px there. */
const TAP = "h-11 md:h-9";

/**
 * A coordinator's request for a visit: which client, what kind, and what is
 * wrong. It goes to the supervisor, who approves it before anyone is sent.
 *
 * A refusal or a dropped connection is said above the form and keeps what was
 * typed. The form carries one id however often it is sent (a double tap, a
 * retry after a lost answer), so one complaint is raised once.
 */
export function RequestTicketForm({
  sites,
  truncated,
  initialSite,
  initialQuery,
  backHref,
}: {
  sites: readonly SiteOption[];
  truncated: boolean;
  initialSite: SiteOption | null;
  initialQuery: string;
  backHref: string;
}) {
  // One id for the life of the form, added as it is sent: in the HTML it would
  // be the server's on the first send and this one on the next.
  const [requestId] = useState(newRequestId);
  const { error, pending, onSubmit } = useProjectAction((prev, formData) => {
    formData.set(REQUEST_ID_FIELD, requestId);
    return requestTicket(prev, formData);
  });

  return (
    <form onSubmit={onSubmit} className="space-y-5" aria-busy={pending}>
      <FormError message={error} />

      <FormField
        label="Project / Site"
        htmlFor="site"
        required
        hint={sites.length === 0 ? "None of your clients has a project yet." : undefined}
      >
        <SitePicker
          id="site"
          sites={sites}
          defaultValue={initialSite}
          truncated={truncated}
          initialQuery={initialQuery}
          required
          placeholder="Choose your client"
          searchLabel="Search your clients"
          noun="client"
          className="min-h-11 md:min-h-9"
        />
      </FormField>

      <FormField label="Ticket type" htmlFor="ticket_type">
        <FormSelect
          id="ticket_type"
          name="ticket_type"
          defaultValue="adhoc"
          options={TICKET_TYPE_OPTIONS}
          className="w-full data-[size=default]:h-11 md:data-[size=default]:h-9"
        />
      </FormField>

      <FormField label="What is the complaint?" htmlFor="nature_of_complaint" required>
        <Textarea
          id="nature_of_complaint"
          name="nature_of_complaint"
          rows={4}
          required
          placeholder="For example: the inverter shows a grid fault since Monday."
        />
      </FormField>

      <FormActions>
        <Button variant="outline" className={TAP} asChild>
          <Link href={backHref}>Cancel</Link>
        </Button>
        <Button type="submit" className={TAP} disabled={pending || sites.length === 0}>
          {pending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" />
              Sending…
            </>
          ) : (
            "Send request"
          )}
        </Button>
      </FormActions>
    </form>
  );
}
