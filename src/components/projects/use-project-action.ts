"use client";

import { startTransition, useActionState, useRef, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { toast } from "sonner";
import type { ProjectFormState } from "@/app/(app)/projects/actions";
import { useHoldDialog } from "@/components/ui/dialog";
import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import { fail } from "@/lib/result";

/**
 * Run one of the project actions that answer with a result (cancel/refund,
 * reinstate, a coordinator's incentive and its instalments) from a form.
 *
 *   - success: the action's message is toasted, then `onSaved` runs with what
 *     the action answered (a dialog closes; the page may offer a WhatsApp
 *     update);
 *   - refusal: the message comes back as `error`, for the form to show next to
 *     what was typed;
 *   - a request that never completed (offline, dropped mobile data) is shown the
 *     same way instead of the error page; a redirect (session expired) still
 *     goes to the router.
 *
 * `onSubmit` dispatches from the event rather than the form's `action` prop:
 * React resets a form after every action-prop submission, which would wipe what
 * the person typed when the server refuses it.
 */
export type ProjectActionSaved = Extract<NonNullable<ProjectFormState>, { ok: true }>["data"];

export function useProjectAction(
  action: (prev: ProjectFormState, formData: FormData) => Promise<ProjectFormState>,
  onSaved?: (saved: ProjectActionSaved) => void,
) {
  // One send at a time: a second Enter or tap before the first is answered
  // is dropped here, not queued behind it.
  const sending = useRef(false);
  const [state, dispatch, pending] = useActionState(
    async (prev: ProjectFormState, formData: FormData): Promise<ProjectFormState> => {
      let result: ProjectFormState;
      try {
        result = await action(prev, formData);
      } catch (error) {
        unstable_rethrow(error);
        return fail(SERVER_UNREACHABLE_MESSAGE);
      } finally {
        sending.current = false;
      }
      if (result?.ok) {
        toast.success(result.data.message);
        onSaved?.(result.data);
      }
      return result;
    },
    null,
  );

  // While it saves, the dialog around the form stays open.
  useHoldDialog(pending);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  }

  return { error: state && !state.ok ? state.error : undefined, pending, onSubmit };
}
