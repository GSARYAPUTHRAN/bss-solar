import { addDays, diffDays } from "./dates";
import { round2 } from "./rounding";

/**
 * KSEB charges and the feasibility deadline.
 *
 * Who pays what (as agreed with BSS):
 *   - Feasibility fee — ₹1,000, paid by the customer.
 *   - Registration — ₹1,000 per kW + GST, paid by the customer.
 *
 * KSEB's rule (since 2026-12): a feasibility is valid for 30 days from its date
 * and is never renewed — the plant must be commissioned before that deadline.
 * There are no renewal periods and no renewal cost.
 *
 * The rule is mirrored in SQL (`feasibility_validity_days()`,
 * `feasibility_warning_days()` and the `projects_list` / `dashboard_metrics`
 * feasibility columns, migrations 20261217120100 / 20261217120200) and pinned
 * to this module by tests/integration/feasibility.test.ts. Change both
 * together.
 */
export const KSEB_FEES = {
  feasibilityFee: 1000,
  feasibilityValidityDays: 30,
  registrationFeePerKw: 1000,
  gstRate: 0.18,
} as const;

/**
 * "Expiring" window, in days left before the deadline (the deadline day itself,
 * 0 days left, included). SQL twin: `feasibility_warning_days()`.
 */
export const FEASIBILITY_WARNING_DAYS = 10;

const money = round2;

export interface RegistrationFee {
  kw: number;
  base: number;
  gst: number;
  total: number;
}

/** ₹1,000 per kW + GST. Null when the capacity is unknown. */
export function registrationFee(
  kw: number | string | null | undefined,
): RegistrationFee | null {
  const n = Number(kw);
  if (kw === null || kw === undefined || !Number.isFinite(n) || n <= 0) return null;
  const base = money(n * KSEB_FEES.registrationFeePerKw);
  const gst = money(base * KSEB_FEES.gstRate);
  return { kw: n, base, gst, total: money(base + gst) };
}

export interface CustomerKsebFees {
  feasibility: number;
  registration: RegistrationFee | null;
  /** Null when the registration fee cannot be priced (capacity unknown). */
  total: number | null;
}

/** Everything the customer owes KSEB for one installation. */
export function customerKsebFees(
  kw: number | string | null | undefined,
): CustomerKsebFees {
  const registration = registrationFee(kw);
  return {
    feasibility: KSEB_FEES.feasibilityFee,
    registration,
    total: registration
      ? money(KSEB_FEES.feasibilityFee + registration.total)
      : null,
  };
}

/**
 * The last day a feasibility is valid: its date + 30 days. Throws a RangeError
 * on a malformed date.
 */
export function feasibilityDeadline(feasibilityDate: string): string {
  return addDays(feasibilityDate, KSEB_FEES.feasibilityValidityDays);
}

export type FeasibilityState =
  | "not_set"
  | "on_track"
  | "expiring"
  | "expired"
  | "closed";

export interface FeasibilityStatus {
  state: FeasibilityState;
  /** The deadline (feasibility date + 30 days); null until a date is captured. */
  validUntil: string | null;
  /**
   * Days to the deadline while the project is live — 0 on the deadline day,
   * negative once it has passed. Null when no date is set or the project is
   * commissioned, cancelled or refunded.
   */
  daysLeft: number | null;
}

/**
 * Where a project stands against its feasibility deadline.
 *
 * A live project counts the days from `today` to the deadline. Commissioning
 * (`isCompleted` / `completedAt`) or a cancellation or refund (`isCancelled` /
 * `cancelledOn`) closes it: the deadline no longer matters, so there are no
 * days left. Precedence of states: not_set → closed → expired (past the
 * deadline) → expiring (≤ 10 days left) → on_track.
 */
export function feasibilityStatus(input: {
  feasibilityDate: string | null | undefined;
  completedAt?: string | null;
  isCompleted?: boolean | null;
  /** IST date the project was cancelled / refunded. */
  cancelledOn?: string | null;
  /** Cancelled or refunded; true even when the date was not recorded. */
  isCancelled?: boolean | null;
  today: string;
}): FeasibilityStatus {
  const { feasibilityDate, completedAt, isCompleted, cancelledOn, isCancelled, today } =
    input;
  if (!feasibilityDate) {
    return { state: "not_set", validUntil: null, daysLeft: null };
  }

  const validUntil = feasibilityDeadline(feasibilityDate);
  const closed =
    Boolean(isCompleted) || Boolean(completedAt) || Boolean(isCancelled) || Boolean(cancelledOn);
  const daysLeft = closed ? null : diffDays(today, validUntil);
  const state = classifyFeasibility({ hasDate: true, closed, daysLeft });
  return { state, validUntil, daysLeft };
}

/**
 * The state rule on its own, for callers that already hold the numbers (the
 * list views precompute days-left in SQL). Precedence:
 * not_set → closed → expired (days left < 0) → expiring (≤ 10 days left) →
 * on_track.
 */
export function classifyFeasibility(input: {
  hasDate: boolean;
  closed: boolean;
  daysLeft: number | null;
}): FeasibilityState {
  if (!input.hasDate) return "not_set";
  if (input.closed) return "closed";
  if (input.daysLeft === null) return "on_track";
  if (input.daysLeft < 0) return "expired";
  if (input.daysLeft <= FEASIBILITY_WARNING_DAYS) return "expiring";
  return "on_track";
}
