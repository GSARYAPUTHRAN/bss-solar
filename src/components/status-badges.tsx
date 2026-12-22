import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/common/status-badge";
import { CANCELLATION } from "@/lib/domain/cancellation";
import {
  FEASIBILITY_STATE,
  FINANCING,
  TICKET_STATUS,
  TONES,
  WORK_ORDER_STATUS,
} from "@/lib/domain/status";
import { REQUEST_STATE } from "@/lib/domain/ticket-approval";
import { paymentSummary, type PaymentSource } from "@/lib/domain/payment";
import { PLAN_TYPE, stageLabel } from "@/lib/domain/plan";
import type { FeasibilityStatus } from "@/lib/domain/kseb";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  FinancingType,
  PlanType,
  ProjectCancellation,
  ProjectStage,
  TicketApproval,
  TicketStatus,
  WorkOrderStatus,
} from "@/lib/types";

export function WorkOrderStatusBadge({ status }: { status: WorkOrderStatus }) {
  return <StatusBadge registry={WORK_ORDER_STATUS} value={status} />;
}

/** Self-financed vs bank loan (with the bank, when known). */
export function FinancingBadge({
  financing,
  bank,
  className,
}: {
  financing: FinancingType | null | undefined;
  bank?: string | null;
  className?: string;
}) {
  const meta = FINANCING[financing ?? "self"];
  return (
    <Badge className={cn("border-transparent", meta.badgeClass, className)}>
      {financing === "loan" && bank ? `Loan · ${bank}` : meta.label}
    </Badge>
  );
}

/** "1 day", "12 days". */
function dayCount(days: number): string {
  return `${days} day${days === 1 ? "" : "s"}`;
}

/**
 * Feasibility deadline state (see lib/domain/kseb.ts): the days left while the
 * project is live, how long ago it expired once the deadline has passed (KSEB
 * never renews it), and just the state otherwise.
 */
export function FeasibilityBadge({
  status,
  className,
}: {
  status: Pick<FeasibilityStatus, "state" | "daysLeft">;
  className?: string;
}) {
  const meta = FEASIBILITY_STATE[status.state];
  const { daysLeft } = status;
  let label = meta.label;
  if (daysLeft !== null) {
    if (status.state === "on_track") {
      label = `Feasibility valid · ${dayCount(daysLeft)} left`;
    } else if (status.state === "expiring") {
      label = daysLeft === 0 ? "Feasibility expires today" : `Expiring · ${dayCount(daysLeft)} left`;
    } else if (status.state === "expired") {
      label = `Expired ${dayCount(-daysLeft)} ago`;
    }
  }
  return (
    <Badge className={cn("border-transparent", meta.badgeClass, className)}>
      {label}
    </Badge>
  );
}

/**
 * A ticket's status — or, for a coordinator's request that is not a service job,
 * "Awaiting approval" / "Rejected" in its place ("Open" and "Cancelled" would
 * read as work).
 */
export function TicketStatusBadge({
  status,
  approval,
}: {
  status: TicketStatus;
  approval?: TicketApproval | null;
}) {
  if (approval === "pending" || approval === "rejected") {
    return <StatusBadge registry={REQUEST_STATE} value={approval} />;
  }
  return <StatusBadge registry={TICKET_STATUS} value={status} />;
}

/** The stage's name for the plan — a custom plan's only step reads "Handover". */
export function StageBadge({
  stage,
  plan,
}: {
  stage: ProjectStage;
  plan?: PlanType | null;
}) {
  return (
    <Badge variant="outline" className="font-normal">
      {stageLabel(stage, plan)}
    </Badge>
  );
}

/** Cancelled or refunded; nothing for a live project. */
export function CancellationBadge({
  cancellation,
}: {
  cancellation: ProjectCancellation | null | undefined;
}) {
  if (!cancellation) return null;
  return <StatusBadge registry={CANCELLATION} value={cancellation} />;
}

/** "Custom plan" — solar is the norm and gets no badge. */
export function PlanBadge({ plan }: { plan: PlanType | null | undefined }) {
  if (plan !== "custom") return null;
  return <StatusBadge registry={PLAN_TYPE} value="custom" />;
}

/**
 * Collection state for a work order / project.
 *
 * A commissioned plant with an outstanding balance is the case the business
 * cares about most, so it reads as an alert rather than a neutral figure. A
 * cancelled or refunded project owes nothing more, whatever its ledger says.
 */
export function PaymentBadge({
  source,
  isCompleted,
  cancellation,
  className,
}: {
  source: PaymentSource;
  isCompleted?: boolean | null;
  cancellation?: ProjectCancellation | null;
  className?: string;
}) {
  const { balanceDue, isSettled, writtenOff, received, totalCost } = paymentSummary(source);

  if (cancellation) {
    return (
      <Badge className={cn("border-transparent", TONES.gray, className)}>
        Nothing due — {cancellation}
      </Badge>
    );
  }

  if (isSettled) {
    // A balance the office gave up is closed, not collected: say which.
    const writtenOffShort = writtenOff > 0 && received < totalCost;
    return (
      <Badge
        className={cn(
          "border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
          className,
        )}
      >
        {writtenOffShort ? "Settled — written off" : "Paid in full"}
      </Badge>
    );
  }

  if (isCompleted) {
    return (
      <Badge
        className={cn(
          "border-transparent bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
          className,
        )}
      >
        Payment pending · {formatCurrency(balanceDue)}
      </Badge>
    );
  }

  return (
    <Badge
      className={cn(
        "border-transparent bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
        className,
      )}
    >
      Balance {formatCurrency(balanceDue)}
    </Badge>
  );
}
