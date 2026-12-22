import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireTicketManager } from "@/lib/auth";
import { ticketsRepository } from "@/server/data";
import { requestLockedReason } from "@/lib/domain/ticket-approval";
import { withFlash } from "@/lib/flash";
import { moveTicket } from "../../actions";
import {
  Field,
  FieldGrid,
  FormActions,
  FormError,
  FormField,
  Page,
  PageHeader,
  Section,
} from "@/components/layout";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/submit-button";
import { SitePicker } from "@/components/tickets/site-picker";

export const metadata = { title: "Move ticket" };

/**
 * Move a ticket to another site — the service desk, when it was raised on the
 * wrong client or plant, or to bring two records of one plant together. The
 * service sheet, charges and history go with it. Coordinators and engineers
 * never get here (`requireTicketManager`).
 */
export default async function MoveTicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  await requireTicketManager();
  const { id } = await params;
  const { error } = await searchParams;

  const [ticket, { sites, truncated }] = await Promise.all([
    ticketsRepository.summary(id),
    ticketsRepository.siteOptions({ pagesAtOnce: 2 }),
  ]);
  if (!ticket) notFound();
  // A request that is waiting or was rejected has nothing to work on yet.
  const locked = requestLockedReason(ticket);
  if (locked) redirect(withFlash(`/tickets/${ticket.id}`, locked, "error"));

  const current = ticket.service_plant_id ?? ticket.project_id;
  const others = sites.filter((site) => site.id !== current);
  const backHref = `/tickets/${ticket.id}`;

  return (
    <Page size="tight">
      <PageHeader
        title={`Move ${ticket.ticket_no ?? "ticket"} to another site`}
        description="For a ticket raised on the wrong client or plant. Its service sheet, charges and history move with it."
        backHref={backHref}
      />

      <Section>
        <form action={moveTicket} className="space-y-5">
          <FormError message={error} />
          <input type="hidden" name="id" value={ticket.id} />

          <FieldGrid cols={2}>
            <Field label="Now on" value={ticket.client_name ?? "No site"} />
            <Field label="Engineer" value={ticket.assignee_name ?? "Not assigned"} />
          </FieldGrid>

          <FormField label="Move to" htmlFor="site" required>
            <SitePicker
              id="site"
              sites={others}
              truncated={truncated}
              required
              requiredMessage="Choose the client or plant to move the ticket to."
            />
          </FormField>

          <p className="text-sm text-muted-foreground">
            The engineer and the date stay as they are. Nobody is notified of the move.
          </p>

          <FormActions>
            <Button variant="outline" className="h-10 md:h-8" asChild>
              <Link href={backHref}>Cancel</Link>
            </Button>
            <SubmitButton
              loadingText="Moving…"
              className="h-10 md:h-8"
              disabled={others.length === 0}
            >
              Move ticket
            </SubmitButton>
          </FormActions>
        </form>
      </Section>
    </Page>
  );
}
