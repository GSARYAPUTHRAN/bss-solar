"use client";

import { useRef, useState } from "react";
import { newRequestId } from "@/lib/domain/request-id";

/** What a money form's action hook reports about each send (see `useRequestId`). */
export interface SendTracker {
  /** A send has gone out. */
  sent(): void;
  /** The server answered it — recorded or refused. */
  answered(): void;
}

/**
 * The request id of a money dialog (`@/lib/domain/request-id`), held by the
 * dialog rather than the form inside it, so it outlives a close: a dialog
 * closed while a send was still unanswered (a stalled request on a weak
 * signal) keeps its id, and sending again after reopening is answered with the
 * entry the first send recorded — never a second one. Once the server has
 * answered, a close starts the next opening with a fresh id; a save does too.
 */
export function useRequestId() {
  const [requestId, setRequestId] = useState(newRequestId);
  const unanswered = useRef(false);

  const track: SendTracker = {
    sent: () => {
      unanswered.current = true;
    },
    answered: () => {
      unanswered.current = false;
    },
  };

  return {
    requestId,
    track,
    /** The dialog closed: keep the id only while a send is unanswered. */
    closed: () => {
      if (!unanswered.current) setRequestId(newRequestId());
    },
    /** The entry was recorded: the next opening is a new entry. */
    saved: () => {
      unanswered.current = false;
      setRequestId(newRequestId());
    },
  };
}
