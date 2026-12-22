import { isActiveTicket } from "@/lib/domain/ticket-workflow";
import { isApprovedTicket } from "@/lib/domain/ticket-approval";
import type { TicketApproval, TicketStatus } from "@/lib/types";

/**
 * Who holds a ticket. "Unassigned" is flagged only while the ticket still
 * needs work — open work that nobody holds needs the office's attention. A
 * request waiting for approval, or rejected, is nobody's to hold yet.
 */
export function AssigneeLabel({
  name,
  status,
  approval,
}: {
  name: string | null | undefined;
  status: TicketStatus;
  approval?: TicketApproval | null;
}) {
  if (name) return <>{name}</>;
  if (!isApprovedTicket({ approval })) {
    return (
      <span className="text-muted-foreground">
        {approval === "rejected" ? "No engineer" : "No engineer yet"}
      </span>
    );
  }
  return (
    <span
      className={
        isActiveTicket(status)
          ? "font-medium text-amber-700 dark:text-amber-300"
          : "text-muted-foreground"
      }
    >
      Unassigned
    </span>
  );
}
