"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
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
 *
 * The prompt is a disclosure button that stays put (`aria-expanded`,
 * `aria-controls`): opening moves focus to the first brand, and Cancel or a
 * save hands it back to the prompt, so a keyboard or screen-reader user is
 * never dropped at the top of the page.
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
  const formId = `${id}-form`;
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const firstBrand = useRef<HTMLInputElement>(null);
  // Set when the form is opened, so focus moves into it only then.
  const focusFirst = useRef(false);
  useEffect(() => {
    if (open && focusFirst.current) {
      focusFirst.current = false;
      firstBrand.current?.focus();
    }
  }, [open]);

  function close() {
    setOpen(false);
    toggle.current?.focus();
  }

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
        close();
      }
      return result;
    },
    null,
  );

  const prompt = missingBrandsPrompt(missing);
  if (!prompt) return null;

  const promptButton = (
    <Button
      ref={toggle}
      type="button"
      variant="outline"
      className="h-11 w-full justify-start md:h-8 md:w-auto"
      onClick={() => {
        if (open) return close();
        focusFirst.current = true;
        setOpen(true);
      }}
      aria-expanded={open}
      aria-controls={open ? formId : undefined}
    >
      <Plus className="mr-2 h-4 w-4" aria-hidden />
      {prompt}
    </Button>
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  }

  // One tree whether open or not: the prompt stays mounted, so focus handed
  // back to it on Cancel lands.
  return (
    <div className="space-y-3">
      {promptButton}
      {open && (
        <form
          id={formId}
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
          {missing.map((kind, index) => {
            const inputId = `${id}-${kind}`;
            const listId = `${inputId}-suggestions`;
            return (
              <FormField key={kind} label={EQUIPMENT_BRAND_LABELS[kind]} htmlFor={inputId}>
                <Input
                  ref={index === 0 ? firstBrand : undefined}
                  id={inputId}
                  name={FIELD_NAME[kind]}
                  list={listId}
                  placeholder={PLACEHOLDER[kind]}
                  maxLength={BRAND_MAX_LENGTH}
                  autoComplete="off"
                  className="h-11 md:h-10"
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
              className="h-11 md:h-8"
              onClick={close}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button type="submit" className="h-11 md:h-8" disabled={pending}>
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
      )}
    </div>
  );
}
