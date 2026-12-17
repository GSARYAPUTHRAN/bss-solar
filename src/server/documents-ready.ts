import {
  becameDocumentsReady,
  documentsReadyEvent,
  type DocumentsFacts,
} from "@/lib/domain/documents-handover";
import { paymentSummary, withLedger } from "@/lib/domain/payment";
import type { LoadedContract } from "@/server/data/contract";
import { notify } from "@/server/notifications";
import type { PlanType } from "@/lib/types";

/** The sale a "documents ready" notice is about. */
export interface DocumentsSale {
  projectId: string;
  /** Everyone on the sale (the actor is dropped when delivering). */
  coordinatorIds: readonly string[];
  clientName: string;
  planType: PlanType;
}

/**
 * Tell the office and everyone on the sale that the invoices and certificates
 * are due, when the change just written has made them so: the plant is
 * commissioned (a custom plan handed over), live and fully paid with the
 * documents not handed over (on a day, or before the app tracked handovers) —
 * and was not all of that before. Whatever did it:
 * the commissioning, a payment or write-off, a ledger entry corrected or
 * deleted, the contract terms changed, the project reinstated. Once per
 * project (the event's dedupe key), so a repeat is never sent.
 */
export function announceDocumentsReady(
  actorId: string,
  sale: DocumentsSale,
  before: DocumentsFacts,
  after: DocumentsFacts,
): void {
  if (!becameDocumentsReady(before, after)) return;
  notify(documentsReadyEvent({ actorId, ...sale }));
}

/**
 * The same for a change to a sale's money — a ledger entry recorded, corrected
 * or deleted, or the contract terms edited: before it, the balance the loaded
 * ledger and terms give; after it, `balanceAfter`, the balance the written
 * change leaves. Nothing while the sale has no project.
 */
export function announceSettledContract(
  actorId: string,
  { workOrder, ledger }: Extract<LoadedContract, { ok: true }>,
  balanceAfter: number,
): void {
  const project = workOrder.project;
  if (!project) return;
  const facts = (balanceDue: number): DocumentsFacts => ({
    isCompleted: Boolean(project.is_completed),
    cancellation: project.cancellation ?? null,
    balanceDue,
    handedOverOn: project.documents_handed_over_on ?? null,
    handedOverBeforeTracking: project.documents_handed_over_before_tracking ?? false,
  });
  announceDocumentsReady(
    actorId,
    {
      projectId: project.id,
      coordinatorIds: workOrder.coordinators.map((member) => member.id),
      clientName: workOrder.client_name,
      planType: workOrder.plan_type,
    },
    facts(paymentSummary(withLedger(workOrder, ledger)).balanceDue),
    facts(balanceAfter),
  );
}
