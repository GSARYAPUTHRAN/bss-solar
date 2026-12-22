"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  type FormEvent,
  type ReactNode,
} from "react";
import { unstable_rethrow } from "next/navigation";
import { FormError } from "@/components/layout";
import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import { useNoAnswer } from "@/components/use-no-answer";
import { refuse, type FormRefusal } from "@/lib/result";

/** Shown while a send has gone unanswered too long; it is still on its way. */
const WAITING_MESSAGE =
  "No answer from the server yet. Check your connection and keep this page open: what you typed is still here.";

/**
 * A page's form whose action redirects when it saves and answers with a message
 * when it does not. A refusal — or a request that never got through on a weak
 * signal — keeps everything the person typed and picked, and brings the message
 * into view with the focus on it. While one send is on its way another tap or
 * Enter is dropped, and it stays so once the save has gone through and the next
 * page is loading.
 *
 * It is sent from the submit event: React resets a form after sending it
 * through the `action` prop. That prop is here for a tap made before the page
 * has finished starting up on a slow phone — React holds it and sends it then —
 * and the reset that follows is stopped, before any field's own listener for it.
 *
 * The fields are `children`, so a page can draw them on the server.
 */
export function ResultForm({
  action,
  error: carried,
  unreachable = SERVER_UNREACHABLE_MESSAGE,
  className,
  children,
}: {
  action: (formData: FormData) => Promise<FormRefusal | void>;
  /** A message the page arrived with (`?error=`), until the form has its own. */
  error?: string;
  /** What to say when no answer came: the save may or may not have gone in. */
  unreachable?: string;
  className?: string;
  children: ReactNode;
}) {
  const sending = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  const [refusal, dispatch, pending] = useActionState(
    async (_: FormRefusal | null, formData: FormData): Promise<FormRefusal | null> => {
      let answer: FormRefusal | void;
      try {
        answer = await action(formData);
      } catch (error) {
        // A redirect (saved, or signed out) is the router's; the form stays shut.
        unstable_rethrow(error);
        answer = refuse(unreachable);
      }
      sending.current = false;
      return answer ?? null;
    },
    null,
  );

  // On a weak signal a request can hang for minutes: say so meanwhile.
  const noAnswer = useNoAnswer(pending);

  useEffect(() => {
    const form = formRef.current;
    const keep = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    form?.addEventListener("reset", keep, true);
    return () => form?.removeEventListener("reset", keep, true);
  }, []);

  useEffect(() => {
    if (!refusal) return;
    const message = errorRef.current;
    message?.scrollIntoView({ block: "center" });
    message?.focus({ preventScroll: true });
  }, [refusal]);

  function send(formData: FormData) {
    if (sending.current) return;
    sending.current = true;
    startTransition(() => dispatch(formData));
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send(new FormData(event.currentTarget));
  }

  const message = noAnswer ? WAITING_MESSAGE : (refusal?.error ?? carried);

  return (
    <form
      ref={formRef}
      action={send}
      onSubmit={onSubmit}
      aria-busy={pending || undefined}
      className={className}
    >
      {message && (
        <div ref={errorRef} tabIndex={-1} className="outline-none">
          <FormError message={message} />
        </div>
      )}
      {children}
    </form>
  );
}
