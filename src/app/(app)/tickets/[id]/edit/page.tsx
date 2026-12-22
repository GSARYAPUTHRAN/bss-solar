import { notFound, redirect } from "next/navigation";
import { requireTicketManager } from "@/lib/auth";
import { profilesRepository, ticketsRepository } from "@/server/data";
import { requestLockedReason } from "@/lib/domain/ticket-approval";
import { withFlash } from "@/lib/flash";
import { Page, PageHeader } from "@/components/layout";
import { ServiceTicketForm } from "@/components/service-ticket-form";
import { isOfficeRole } from "@/lib/domain/role";

export default async function EditTicketPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // The service desk: the office and supervisors.
  const profile = await requireTicketManager();
  const { id } = await params;

  const [ticket, engineers] = await Promise.all([
    ticketsRepository.byId(id),
    profilesRepository.ticketAssignees(),
  ]);
  if (!ticket) notFound();
  // A request that is waiting or was rejected has nothing to work on yet.
  const locked = requestLockedReason(ticket);
  if (locked) redirect(withFlash(`/tickets/${ticket.id}`, locked, "error"));

  return (
    <Page size="wide">
      <PageHeader
        title={`Service sheet — ${ticket.ticket_no ?? ""}`}
        description="Readings, findings and charges from the visit."
        backHref={`/tickets/${ticket.id}`}
      />

      <ServiceTicketForm
        ticket={ticket}
        engineers={engineers}
        canAddEngineer={isOfficeRole(profile.role)}
      />
    </Page>
  );
}
