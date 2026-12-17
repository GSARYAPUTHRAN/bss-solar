"use client";

import { startTransition, useActionState, useId, useState, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { recordSiteBrands, type SiteBrandsState } from "@/app/(app)/tickets/actions";
import { FormError, FormField } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import {
  BRAND_MAX_LENGTH,
  EQUIPMENT_BRAND_LABELS,
  type EquipmentKind,
} from "@/lib/domain/equipment";
import { missingBrandsPrompt } from "@/lib/domain/ticket-site";
import { fail } from "@/lib/result";

const FIELD_NAME: Record<EquipmentKind, string> = {
  panel: "panel_brand",
  inverter: "inverter_brand",
};

const PLACEHOLDER: Record<EquipmentKind, string> = {
  panel: "The make on the panel label",
  inverter: "The make on the inverter",
};

/**
 * "Brands not recorded — add them" on a ticket's site card: the desk, or the
 * engineer at the plant reading the labels, fills the brands the site has no
 * record of. Only the missing ones are asked for; one on record is never
 * changed here. The suggestions keep one brand in one spelling (the database
 * matches a typed brand to the spelling on record too).
 *
 * Dispatched from the submit event, not the form's `action` prop, so what was
 * typed stays when the server refuses it.
 */
export function SiteBrandsForm({
  ticketId,
  missing,
  suggestions,
}: {
  ticketId: string;
  missing: readonly EquipmentKind[];
  /** Known spellings of each kind; empty when the viewer cannot read them. */
  suggestions: Record<EquipmentKind, readonly string[]>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [state, dispatch, pending] = useActionState(
    async (prev: SiteBrandsState, formData: FormData): Promise<SiteBrandsState> => {
      let result: SiteBrandsState;
      try {
        result = await recordSiteBrands(prev, formData);
      } catch (error) {
        unstable_rethrow(error);
        return fail(SERVER_UNREACHABLE_MESSAGE);
      }
      if (result?.ok) {
        toast.success(result.data.message);
        setOpen(false);
      }
      return result;
    },
    null,
  );

  const prompt = missingBrandsPrompt(missing);
  if (!prompt) return null;

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        className="h-10 w-full justify-start md:h-8 md:w-auto"
        onClick={() => setOpen(true)}
        aria-expanded={false}
      >
        <Plus className="mr-2 h-4 w-4" aria-hidden />
        {prompt}
      </Button>
    );
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  }

  return (
    <form
      onSubmit={onSubmit}
      className="space-y-3 rounded-md border bg-muted/30 p-3"
      aria-busy={pending}
      aria-label="Record the plant's brands"
    >
      <p className="text-sm text-muted-foreground">
        Read them off the panel label and the inverter. A brand once recorded is kept — the
        office corrects one if it is wrong.
      </p>
      <FormError message={state && !state.ok ? state.error : undefined} />
      <input type="hidden" name="ticket_id" value={ticketId} />
      {missing.map((kind) => {
        const inputId = `${id}-${kind}`;
        const listId = `${inputId}-suggestions`;
        return (
          <FormField key={kind} label={EQUIPMENT_BRAND_LABELS[kind]} htmlFor={inputId}>
            <Input
              id={inputId}
              name={FIELD_NAME[kind]}
              list={listId}
              placeholder={PLACEHOLDER[kind]}
              maxLength={BRAND_MAX_LENGTH}
              autoComplete="off"
              className="h-10"
            />
            <datalist id={listId}>
              {suggestions[kind].map((brand) => (
                <option key={brand} value={brand} />
              ))}
            </datalist>
          </FormField>
        );
      })}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-10 md:h-8"
          onClick={() => setOpen(false)}
          disabled={pending}
        >
          Cancel
        </Button>
        <Button type="submit" className="h-10 md:h-8" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
              Saving…
            </>
          ) : (
            "Save brands"
          )}
        </Button>
      </div>
    </form>
  );
}
