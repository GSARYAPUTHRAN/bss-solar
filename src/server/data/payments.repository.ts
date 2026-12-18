import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { Payment, PaymentMethod, PaymentPurpose } from "@/lib/types";

/** Explicit columns + the recorder's name (no SELECT *). */
const SELECT = `id, work_order_id, amount, paid_on, method, purpose, paid_by_office,
  reference, notes, recorded_by, created_at, updated_at,
  recorder:profiles!payments_recorded_by_fkey(id, full_name)`;

/**
 * The editable body of a ledger entry. `amount` is always positive: a refund is
 * money going out and a write-off closes a balance, but neither is stored as a
 * negative number — the purpose says which way it counts.
 */
export interface PaymentInput {
  amount: number;
  paid_on: string;
  method: PaymentMethod;
  purpose: PaymentPurpose;
  /** `kseb_fees` only: the BSS office paid KSEB on the customer's behalf. */
  paid_by_office: boolean;
  reference: string | null;
  /** The reason, for a write-off (the database refuses one without). */
  notes: string | null;
}

/** An entry as found by the request id it was recorded with (`byRequestId`). */
export type RecordedEntry = PaymentInput & { id: string; work_order_id: string };

/** A second insert with the same request id: its twin landed first. */
const ALREADY_RECORDED = "This entry was already recorded — refresh the page to see it.";

/**
 * The payments ledger. RLS decides who sees and changes what (migrations
 * 20261010120200, 20261125120000): the office records and corrects, deleters
 * (`can_delete()`) delete, a coordinator reads the entries on their own work
 * orders. A write
 * filtered out by RLS affects zero rows WITHOUT raising, so every write checks
 * the affected rows and reports instead of claiming a false success.
 */
/**
 * A work order's ledger in collection order (oldest first).
 *
 * Throws on a failed read rather than returning `[]`: the overpayment cap is
 * computed from this ledger, and an empty ledger would let a payment through.
 * Wrapped in React `cache()` so one request (e.g. the project page, which shows
 * both the ledger and the KSEB-fees-collected figure) reads it once.
 */
const listForWorkOrder = cache(async (workOrderId: string): Promise<Payment[]> => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("payments")
    .select(SELECT)
    .eq("work_order_id", workOrderId)
    .order("paid_on", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw new Error(`Could not read the payment ledger: ${error.message}`);
  return (data as unknown as Payment[]) ?? [];
});

export const paymentsRepository = {
  listForWorkOrder,

  async byId(id: string): Promise<Payment | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("payments")
      .select(SELECT)
      .eq("id", id)
      .maybeSingle();
    return (data as unknown as Payment) ?? null;
  },

  /**
   * The entry recorded with `requestId` (see `@/lib/domain/request-id`), or null
   * when there is none — or when it cannot be read: the unique index on
   * `request_id` still refuses a second row, so a failed look-up never lets a
   * repeat through.
   */
  async byRequestId(requestId: string): Promise<RecordedEntry | null> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("payments")
      .select("id, work_order_id, amount, paid_on, method, purpose, paid_by_office, reference, notes")
      .eq("request_id", requestId)
      .maybeSingle();
    if (error || !data) return null;
    return { ...data, amount: Number(data.amount) };
  },

  /**
   * Record an entry. `requestId` is the submission's; null for a form without
   * one, which is sent exactly as before. The database refuses a second row
   * with the same id (unique index), so a repeat is never stored twice.
   */
  async create(
    workOrderId: string,
    input: PaymentInput,
    recordedBy: string,
    requestId: string | null,
  ): Promise<{ id: string | null; error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("payments")
      .insert({
        ...input,
        work_order_id: workOrderId,
        recorded_by: recordedBy,
        ...(requestId ? { request_id: requestId } : {}),
      })
      .select("id")
      .maybeSingle();
    if (error) {
      return { id: null, error: error.code === "23505" ? ALREADY_RECORDED : error.message };
    }
    if (!data) return { id: null, error: "Payment was not recorded — office staff only." };
    return { id: data.id, error: null };
  },

  async update(id: string, input: PaymentInput): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("payments")
      .update(input)
      .eq("id", id)
      .select("id");
    if (error) return { error: error.message };
    if (!data || data.length === 0) {
      return { error: "Payment not found, or you cannot edit it." };
    }
    return { error: null };
  },

  async remove(id: string): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("payments")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) return { error: error.message };
    if (!data || data.length === 0) {
      return { error: "Nothing was deleted — it may already be gone, or your role cannot delete it." };
    }
    return { error: null };
  },
};
