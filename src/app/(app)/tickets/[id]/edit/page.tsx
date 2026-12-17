import { notFound } from "next/navigation";
import { requireTicketManager } from "@/lib/auth";
import { profilesRepository, ticketsRepository } from "@/server/data";
import { Page, PageHeader, FormError } from "@/components/layout";
import { ServiceTicketForm } from "@/components/service-ticket-form";
import { isOfficeRole } from "@/lib/domain/role";

export default async function EditTicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  // The service desk: the office and supervisors.
  const profile = await requireTicketManager();
  const { id } = await params;
  const { error } = await searchParams;

  const [ticket, engineers] = await Promise.all([
    ticketsRepository.byId(id),
    profilesRepository.serviceEngineers(),
  ]);
  if (!ticket) notFound();

  return (
    <Page size="wide">
      <PageHeader
        title={`Service Sheet — ${ticket.ticket_no ?? ""}`}
        description="Capture the technical field measurements and resolution."
        backHref={`/tickets/${ticket.id}`}
      />

      <FormError message={error} />

      <ServiceTicketForm
        ticket={ticket}
        engineers={engineers}
        canAddEngineer={isOfficeRole(profile.role)}
      />
    </Page>
  );
}
