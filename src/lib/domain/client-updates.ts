import { COMPANY, STAGE_ORDER } from "@/lib/constants";
import { formatDate } from "@/lib/format";
import type {
  MilestoneStatus,
  PlanType,
  ProjectCancellation,
  ProjectStage,
} from "@/lib/types";
import { readWhatsappNumber, whatsappHref } from "./contact-links";
import { HANDOVER_STAGE, stageLabel } from "./plan";

/**
 * WhatsApp updates for the customer, sent the free way: "click to chat" links
 * (`whatsappHref`) open the staff member's WhatsApp with the message already
 * typed, and they press Send. Sending on our own would need Meta's paid
 * WhatsApp Business API.
 *
 * The messages are written here, from what the project records — the client's
 * name, the plant, the steps done, the dates on record — and nothing else: a
 * message never claims what has not happened (no dates guessed, no promises of
 * a day). Each one is offered only while it is true of the project; a
 * cancelled or refunded project has nothing to announce.
 */

/**
 * Which update: the work started, a step done (`done.<stage>`), the plant
 * commissioned (a custom plan handed over), or the invoices and certificates
 * handed over. It travels in the URL (`?wa=`) after the office does one of
 * these, so the page can offer the matching message.
 */
export type ClientUpdateKey =
  | "started"
  | "commissioned"
  | "documents"
  | `done.${ProjectStage}`;

/** A message ready to send: what the menu calls it, and the words. */
export interface ClientUpdate {
  key: ClientUpdateKey;
  label: string;
  text: string;
}

/** What the messages are written from (the project and its work order). */
export interface ClientUpdateFacts {
  clientName: string;
  plan: PlanType;
  /** The plan label: a solar plant's capacity ("3kW"), or what a custom plan sold. */
  capacity: string | null;
  /** When the project started (the approval). */
  startedAt: string | null;
  isCompleted: boolean;
  /** When it was commissioned (handed over); null when not recorded. */
  completedAt: string | null;
  cancellation: ProjectCancellation | null;
  documentsHandedOverOn: string | null;
  milestones: readonly {
    stage: ProjectStage;
    sort_order: number;
    status: MilestoneStatus;
    completed_at: string | null;
  }[];
}

/** The search parameter that carries the update to offer after an action. */
export const CLIENT_UPDATE_PARAM = "wa";

const DONE_PREFIX = "done.";

export function isClientUpdateKey(value: unknown): value is ClientUpdateKey {
  if (value === "started" || value === "commissioned" || value === "documents") return true;
  return (
    typeof value === "string" &&
    value.startsWith(DONE_PREFIX) &&
    (STAGE_ORDER as string[]).includes(value.slice(DONE_PREFIX.length))
  );
}

/**
 * `path` with the update to offer (`?wa=<key>`), after any flash parameters
 * already on it — the flash toast strips its own and leaves this one.
 */
export function withClientUpdate(path: string, key: ClientUpdateKey): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}${CLIENT_UPDATE_PARAM}=${encodeURIComponent(key)}`;
}

/**
 * The update a milestone change gives the customer: the plant commissioned
 * (handed over) when it completed the project, else the step done when it was
 * newly completed. Nothing for any other change (a note, a step reopened or
 * started), nor for the last step completed out of order (it is not the
 * commissioning until the rest is done).
 */
export function milestoneClientUpdate(change: {
  stage: ProjectStage;
  newlyCompleted: boolean;
  commissioned: boolean;
}): ClientUpdateKey | null {
  if (change.commissioned) return "commissioned";
  if (!change.newlyCompleted || change.stage === HANDOVER_STAGE) return null;
  return `${DONE_PREFIX}${change.stage}`;
}

/** Why the customer cannot be sent a WhatsApp update, for each reason there is. */
export const WHATSAPP_UNAVAILABLE = {
  missing: "No client phone number on file.",
  country_code:
    "Check the country code in the client's phone number — an Indian mobile needs +91 before its 10 digits.",
  unreadable:
    "Could not read a mobile number from the client's phone, so WhatsApp cannot be opened.",
} as const;

/**
 * Why the customer cannot be sent a WhatsApp update, or null when they can: no
 * number on file, a "+" before a mobile with no country code (it is not
 * guessed), or no mobile number to be read (a landline cannot take WhatsApp).
 */
export function whatsappUnavailableReason(phone: string | null | undefined): string | null {
  const { problem } = readWhatsappNumber(phone);
  return problem ? WHATSAPP_UNAVAILABLE[problem] : null;
}

/** One message as a one-tap link to the customer's WhatsApp chat. */
export interface ClientUpdateLink {
  key: ClientUpdateKey;
  label: string;
  href: string;
}

/**
 * The messages as links to the customer's chat, or — when there is something
 * to send but no number WhatsApp can reach — why not (the button is shown
 * disabled with it). Nothing to send: no links and no reason.
 */
export function clientUpdateLinks(
  phone: string | null | undefined,
  updates: readonly ClientUpdate[],
): { links: ClientUpdateLink[]; unavailable: string | null } {
  if (updates.length === 0) return { links: [], unavailable: null };
  const unavailable = whatsappUnavailableReason(phone);
  if (unavailable) return { links: [], unavailable };
  return {
    links: updates.map(({ key, label, text }) => ({
      key,
      label,
      href: whatsappHref(phone, text) ?? "",
    })),
    unavailable: null,
  };
}

// ---------------------------------------------------------------------------
// The messages
// ---------------------------------------------------------------------------

/** "your 3kW solar plant", "your order (Inverter + panel)". */
function subject(facts: ClientUpdateFacts): string {
  const capacity = facts.capacity?.trim();
  if (facts.plan === "custom") return capacity ? `your order (${capacity})` : "your order";
  return capacity ? `your ${capacity} solar plant` : "your solar plant";
}

function capitalise(sentence: string): string {
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** The greeting, the body and the sign-off, as WhatsApp shows them. */
function letter(facts: ClientUpdateFacts, ...lines: string[]): string {
  const name = facts.clientName.trim();
  return [`Dear ${name || "customer"},`, "", ...lines, "", `— ${COMPANY.name}`].join("\n");
}

function isLive(facts: ClientUpdateFacts): boolean {
  return facts.cancellation === null;
}

function inOrder(facts: ClientUpdateFacts) {
  return [...facts.milestones].sort((a, b) => a.sort_order - b.sort_order);
}

/** The work has started: from approval until the project is completed. */
export function startedUpdate(facts: ClientUpdateFacts): ClientUpdate | null {
  if (!isLive(facts) || facts.isCompleted) return null;
  return {
    key: "started",
    label: "Work started",
    text: letter(
      facts,
      `Work on ${subject(facts)} has started. We will keep you updated.`,
    ),
  };
}

/**
 * A step is done, and what comes next — the project's current step (the first
 * one still open). Only while the project is live and not completed, for a
 * step that is completed; never the last step (completing that is the
 * commissioning, its own message).
 */
export function stageDoneUpdate(
  facts: ClientUpdateFacts,
  stage: ProjectStage,
): ClientUpdate | null {
  if (!isLive(facts) || facts.isCompleted || stage === HANDOVER_STAGE) return null;
  const milestones = inOrder(facts);
  const done = milestones.find((m) => m.stage === stage);
  const next = milestones.find((m) => m.status !== "completed");
  if (done?.status !== "completed" || !next) return null;

  const step = stageLabel(stage, facts.plan);
  return {
    key: `${DONE_PREFIX}${stage}`,
    label: `${step} complete`,
    text: letter(
      facts,
      `An update on ${subject(facts)}: ${step} is complete.`,
      `Next: ${stageLabel(next.stage, facts.plan)}.`,
    ),
  };
}

/** Commissioned (a custom plan: handed over), with the day when it is on record. */
export function completedUpdate(facts: ClientUpdateFacts): ClientUpdate | null {
  if (!isLive(facts) || !facts.isCompleted) return null;
  const custom = facts.plan === "custom";
  const done = custom ? "handed over" : "commissioned";
  const when = facts.completedAt ? ` on ${formatDate(facts.completedAt)}` : "";
  return {
    key: "commissioned",
    label: custom ? "Handed over" : "Plant commissioned",
    text: letter(
      facts,
      `${capitalise(subject(facts))} was ${done}${when}. Thank you for choosing us.`,
    ),
  };
}

/** Every invoice and certificate handed over, on the day recorded. */
export function documentsUpdate(facts: ClientUpdateFacts): ClientUpdate | null {
  if (!isLive(facts) || !facts.documentsHandedOverOn) return null;
  return {
    key: "documents",
    label: "Documents handed over",
    text: letter(
      facts,
      `All the invoices and certificates for ${subject(facts)} were handed over on ${formatDate(
        facts.documentsHandedOverOn,
      )}. Please keep them safe.`,
    ),
  };
}

/** The step completed last: by when it was completed, then the furthest along. */
function latestDone(facts: ClientUpdateFacts) {
  const time = (at: string | null) => (at ? Date.parse(at) : Number.NEGATIVE_INFINITY);
  return [...facts.milestones]
    .filter((m) => m.status === "completed")
    .sort((a, b) => time(b.completed_at) - time(a.completed_at) || b.sort_order - a.sort_order)[0];
}

/**
 * The messages that fit the project as it stands, most relevant first:
 *   - documents handed over: that, then the commissioning;
 *   - commissioned (handed over): the commissioning;
 *   - in progress: the step completed last (with what is next) and "work
 *     started" — the newer of the two first (steps already done when the
 *     project started, such as the feasibility steps, come after the start);
 *   - cancelled or refunded: none.
 */
export function clientUpdates(facts: ClientUpdateFacts): ClientUpdate[] {
  if (!isLive(facts)) return [];
  if (facts.isCompleted) {
    return [documentsUpdate(facts), completedUpdate(facts)].filter(
      (update): update is ClientUpdate => update !== null,
    );
  }

  const started = startedUpdate(facts);
  const last = latestDone(facts);
  const step = last ? stageDoneUpdate(facts, last.stage) : null;
  if (!step) return started ? [started] : [];

  const startedAt = facts.startedAt ? Date.parse(facts.startedAt) : Number.NEGATIVE_INFINITY;
  const stepFirst = last?.completed_at != null && Date.parse(last.completed_at) > startedAt;
  const ordered = stepFirst ? [step, started] : [started, step];
  return ordered.filter((update): update is ClientUpdate => update !== null);
}

/** The message `key` names, when it is true of the project now; else null. */
export function clientUpdate(facts: ClientUpdateFacts, key: ClientUpdateKey): ClientUpdate | null {
  switch (key) {
    case "started":
      return startedUpdate(facts);
    case "commissioned":
      return completedUpdate(facts);
    case "documents":
      return documentsUpdate(facts);
    default:
      return stageDoneUpdate(facts, key.slice(DONE_PREFIX.length) as ProjectStage);
  }
}
