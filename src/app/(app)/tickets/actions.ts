"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  requireAdmin,
  requireTicketManager,
  requireTicketRaiser,
  requireTicketRole,
} from "@/lib/auth";
import { profilesRepository, servicePlantsRepository, ticketsRepository } from "@/server/data";
import {
  TICKET_ALREADY_DELETED,
  type TicketSiteRef,
  type TicketSummary,
} from "@/server/data/tickets.repository";
import { notify } from "@/server/notifications";
import { knownBrands, plantFromForm } from "@/server/service-plants";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import {
  EQUIPMENT_BRAND_LABELS,
  KNOWN_BRANDS,
  parsePlantEquipment,
} from "@/lib/domain/equipment";
import { ticketTotal } from "@/lib/domain/ticket";
import { canHoldTickets, canManageTickets, isServiceEngineerRole } from "@/lib/domain/role";
import { SERVICE_PLANTS_PATH, servicePlantPath } from "@/lib/domain/service-plant";
import {
  BRANDS_NOT_YOURS,
  BRANDS_REQUIRED,
  keptBrand,
  type PickedSite,
} from "@/lib/domain/ticket-site";
import { isIsoDate } from "@/lib/domain/dates";
import { REQUEST_ID_FIELD, parseRequestId } from "@/lib/domain/request-id";
import {
  NO_ENGINEER_YET,
  OWN_REQUEST,
  canDecideRequest,
  parseRejectionReason,
  requestLockedReason,
} from "@/lib/domain/ticket-approval";
import {
  assignmentEvents,
  initialTicketStatus,
  isActiveTicket,
  isFieldMove,
  isTicketStatus,
  requiresAssignee,
  statusChangeError,
  ticketCreatedEvent,
  ticketProgressChange,
  ticketProgressEvents,
  ticketUpdateEvents,
  type TicketUpdate,
} from "@/lib/domain/ticket-workflow";
import { withFlash } from "@/lib/flash";
import { fail, ok, refuse, type ActionResult, type FormRefusal } from "@/lib/result";
import { dec, enumValue, int, json, str, text } from "@/server/form";
import type { NotificationEvent } from "@/lib/domain/notifications";
import type {
  MpptReading,
  Profile,
  SiteOption,
  SpvStringReading,
  TicketStatus,
  TicketType,
} from "@/lib/types";

const NOT_FOUND = "This ticket no longer exists.";
const ASSIGNEE_REQUIRED =
  "Choose the service engineer or supervisor who will handle this ticket.";
const ASSIGNEE_NOT_ALLOWED =
  "Tickets can only be assigned to a service engineer or a supervisor.";
const PROJECT_REQUIRED = "Choose the client this ticket is for.";
const SITE_REQUIRED =
  "Choose the client or plant this ticket is for — or record a plant BSS did not install.";
const ONE_SITE = "Choose one client or plant for the ticket.";
const SITE_GONE = "That client or plant is no longer on the list. Choose it again.";
const COMPLAINT_REQUIRED = "Describe the complaint, or what the visit is for.";
const NOT_YOUR_CLIENT = "You can only raise a ticket for one of your own clients.";
const NOT_AS_DESK =
  "You are not working as a coordinator now. Open New ticket from Service Tickets instead.";
const INVALID_VISIT_DATE = "Choose a valid visit date.";
const REQUEST_SENT =
  "Request sent. A supervisor will approve it before an engineer is assigned.";
const PLANTS_ARE_THE_DESKS = "Only the service desk can raise a ticket for a service-only plant.";

/**
 * The new-ticket form's answer when it is refused (a ticket raised redirects
 * to it instead). `recordedPlant`: the plant was recorded but the ticket was
 * not — the form picks the plant, so trying again does not record it twice.
 */
export type TicketFormState = null | {
  ok: false;
  error: string;
  recordedPlant?: SiteOption;
};

/** A form that answers in place: what was done, or why not (null: not sent yet). */
export type RequestFormState = ActionResult<{ message: string }> | null;

/** Why a ticket was not raised. */
interface Refusal {
  error: string;
  recordedPlant?: SiteOption;
}

/** Redirect back to a form with an inline error (never returns). */
function backWithError(path: string, message: string): never {
  const sep = path.includes("?") ? "&" : "?";
  redirect(`${path}${sep}error=${encodeURIComponent(message)}`);
}

/**
 * Tickets may only be held by someone who holds the service engineer or the
 * supervisor role — whichever role they are working in now (a coordinator who
 * is also an engineer can be given a job while out selling; a supervisor can
 * be sent on one). The database enforces this too; checking first turns a
 * constraint error into a message the office can act on. On success, the
 * assignee's name (for the notifications).
 */
async function checkAssignee(
  engineerId: string,
): Promise<{ name: string; error: null } | { name: null; error: string }> {
  const engineer = await profilesRepository.byId(engineerId);
  if (engineer && canHoldTickets(engineer.roles)) {
    return { name: engineer.full_name, error: null };
  }
  return { name: null, error: ASSIGNEE_NOT_ALLOWED };
}

function ticketTypeOf(value: FormDataEntryValue | null, fallback: TicketType): TicketType {
  const type = enumValue<TicketType>(value, fallback);
  return Object.hasOwn(TICKET_TYPE_LABELS, type) ? type : fallback;
}

/**
 * The progress event for a change, with the coordinators of the client's sale
 * looked up only when there is something to tell them.
 */
async function progressEvents(
  update: TicketUpdate,
  context: { actor: Profile; projectId: string | null; engineerName: string | null },
): Promise<NotificationEvent[]> {
  if (!ticketProgressChange(update)) return [];
  return ticketProgressEvents({
    ...update,
    actorName: context.actor.full_name,
    coordinatorIds: await ticketsRepository.coordinatorIdsFor(context.projectId),
    engineerName: context.engineerName,
  });
}

/**
 * Tell everyone an edit of a ticket concerns: the engineers it moved between,
 * the supervisors and the client's coordinators. The service sheet and the
 * ticket page's quick assignment both announce through here.
 */
async function announceUpdate(
  profile: Profile,
  before: TicketSummary,
  after: Pick<TicketUpdate, "status" | "engineerId" | "scheduledDate" | "findings"> & {
    engineerName: string | null;
  },
): Promise<void> {
  const { engineerName, ...changed } = after;
  const update: TicketUpdate = {
    actorId: profile.id,
    ticketId: before.id,
    ticketNo: before.ticket_no,
    clientName: before.client_name,
    previousEngineerId: before.assigned_to,
    previousStatus: before.status,
    previousScheduledDate: before.scheduled_date,
    ...changed,
  };
  notify(
    ...ticketUpdateEvents(update),
    ...(await progressEvents(update, {
      actor: profile,
      projectId: before.project_id,
      engineerName,
    })),
  );
}

/**
 * Who holds the ticket after an edit. Only a change is checked, so a legacy
 * assignee can be kept while the rest is edited (the DB trigger makes the same
 * distinction).
 */
async function assigneeAfter(
  before: TicketSummary,
  assignedTo: string | null,
): Promise<{ name: string | null; error: string | null }> {
  if (!assignedTo) return { name: null, error: null };
  if (assignedTo === before.assigned_to) return { name: before.assignee_name, error: null };
  return checkAssignee(assignedTo);
}

/** The site a form posted: a BSS project or a service-only plant; both is refused. */
function postedSite(formData: FormData): TicketSiteRef | "both" | null {
  const projectId = str(formData.get("project_id"));
  const plantId = str(formData.get("service_plant_id"));
  if (projectId && plantId) return "both";
  if (projectId) return { kind: "project", id: projectId };
  if (plantId) return { kind: "service_plant", id: plantId };
  return null;
}

/** The pages that list a site's tickets. */
function revalidateSite(site: { projectId?: string | null; servicePlantId?: string | null }) {
  if (site.projectId) revalidatePath(`/projects/${site.projectId}`);
  if (site.servicePlantId) {
    revalidatePath(SERVICE_PLANTS_PATH);
    revalidatePath(servicePlantPath(site.servicePlantId));
  }
}

/**
 * The service desk's new-ticket form: a ticket with an engineer (and optionally
 * a visit date), which never waits for approval. A refusal comes back to the
 * form, which keeps everything typed — a new plant's details included.
 * (Someone who switched to their coordinator role in another tab sends a
 * request instead.)
 */
export async function submitTicket(
  _prev: TicketFormState,
  formData: FormData,
): Promise<TicketFormState> {
  const profile = await requireTicketRaiser();
  const refusal = canManageTickets(profile.role)
    ? await createAsManager(profile, formData)
    : await raiseRequest(profile, formData);
  return {
    ok: false,
    error: refusal.error,
    ...(refusal.recordedPlant ? { recordedPlant: refusal.recordedPlant } : {}),
  };
}

/**
 * A coordinator's request for a visit to one of their clients — project, type
 * and complaint only. It waits for a supervisor or the office to approve it;
 * nobody is assigned until then. A refusal comes back to the form, which keeps
 * what was typed; a request sent redirects to it.
 */
export async function requestTicket(
  _prev: RequestFormState,
  formData: FormData,
): Promise<RequestFormState> {
  const profile = await requireTicketRaiser();
  if (canManageTickets(profile.role)) return fail(NOT_AS_DESK);
  const refusal = await raiseRequest(profile, formData);
  return fail(refusal.error);
}

/**
 * The service desk raises a ticket for a BSS project or a service-only plant —
 * one it picks, or one it records here and now ("Plant not installed by BSS",
 * `new_plant`) — with the engineer who will go. Every new ticket has a site.
 * Returns only when refused: a ticket raised redirects to it.
 */
async function createAsManager(profile: Profile, formData: FormData): Promise<Refusal> {
  const newPlant = str(formData.get("new_plant")) !== null;
  const posted = newPlant ? null : postedSite(formData);
  const assignedTo = str(formData.get("assigned_to"));
  const scheduledDate = str(formData.get("scheduled_date"));

  if (posted === "both") return { error: ONE_SITE };
  if (!newPlant && !posted) return { error: SITE_REQUIRED };
  if (!assignedTo) return { error: ASSIGNEE_REQUIRED };
  const assignee = await checkAssignee(assignedTo);
  if (assignee.error !== null) return { error: assignee.error };

  // The site: picked (and still there for this viewer), or recorded now.
  let site: SiteOption | null;
  let recordedPlant: SiteOption | undefined;
  if (posted) {
    site = await ticketsRepository.siteOption(posted);
    if (!site) return { error: SITE_GONE };
  } else {
    const plant = await plantFromForm(formData);
    if (!plant.ok) return { error: plant.error };
    const created = await servicePlantsRepository.create(plant.data);
    if (created.error || !created.id) {
      return { error: created.error ?? "The plant could not be recorded." };
    }
    revalidatePath(SERVICE_PLANTS_PATH);
    site = {
      kind: "service_plant",
      id: created.id,
      client_name: plant.data.client_name,
      client_phone: plant.data.client_phone,
      address: plant.data.address,
      consumer_number: plant.data.consumer_number,
      kseb_section: plant.data.kseb_section,
      plant_capacity: plant.data.plant_capacity,
      cancellation: null,
      open_tickets: 0,
      open_ticket_no: null,
    };
    recordedPlant = site;
  }

  const isPlant = site.kind === "service_plant";
  const projectId = isPlant ? null : site.id;
  const plantId = isPlant ? site.id : null;
  // A plant BSS did not install is not due its routine check: an ad-hoc visit
  // unless the desk chose otherwise.
  const ticketType = ticketTypeOf(formData.get("ticket_type"), isPlant ? "adhoc" : "routine_6m");
  const status = initialTicketStatus(scheduledDate);
  // ticket_no is assigned by a DB sequence/trigger (collision-free).
  const { id, error } = await ticketsRepository.create({
    project_id: projectId,
    service_plant_id: plantId,
    ticket_type: ticketType,
    status,
    assigned_to: assignedTo,
    scheduled_date: scheduledDate,
    nature_of_complaint: str(formData.get("nature_of_complaint")),
    created_by: profile.id,
  });

  if (error || !id) {
    const reason = error ?? "Failed to create ticket";
    return recordedPlant
      ? {
          error: `The plant was recorded, but the ticket was not created: ${reason}. The plant is now picked — try again.`,
          recordedPlant,
        }
      : { error: reason };
  }

  // A service-only plant has no sale, so no coordinator to tell.
  const [created, coordinatorIds] = await Promise.all([
    ticketsRepository.summary(id),
    projectId ? ticketsRepository.coordinatorIdsFor(projectId) : Promise.resolve([]),
  ]);
  notify(
    ...assignmentEvents({
      actorId: profile.id,
      ticketId: id,
      ticketNo: created?.ticket_no ?? null,
      clientName: created?.client_name ?? site.client_name,
      scheduledDate,
      status,
      previousEngineerId: null,
      engineerId: assignedTo,
    }),
    ticketCreatedEvent({
      actor: profile,
      ticketId: id,
      ticketNo: created?.ticket_no ?? null,
      clientName: created?.client_name ?? site.client_name,
      ticketType,
      coordinatorIds,
    }),
  );

  revalidatePath("/tickets");
  revalidateSite({ projectId, servicePlantId: plantId });
  redirect(
    withFlash(
      `/tickets/${id}`,
      recordedPlant ? "Plant recorded, and the ticket created and assigned." : "Ticket created and assigned.",
    ),
  );
}

/**
 * A coordinator's request for one of their clients. The database allows only
 * this shape (ticket_coordinator_insert: their project, in their name, open,
 * unassigned), empties the sheet, charges and dates and makes it wait for
 * approval (guard_ticket_approval); checking the project first — one lookup of
 * it among their sites — turns a refusal into a message they can act on. Sent
 * twice (a double tap, a retry after a lost answer), it is raised once: the
 * second send is answered with the first one's ticket. Returns only when
 * refused.
 */
async function raiseRequest(profile: Profile, formData: FormData): Promise<Refusal> {
  const projectId = str(formData.get("project_id"));
  const complaint = str(formData.get("nature_of_complaint"));

  if (str(formData.get("service_plant_id")) || str(formData.get("new_plant"))) {
    return { error: PLANTS_ARE_THE_DESKS };
  }
  const requestId = parseRequestId(formData.get(REQUEST_ID_FIELD));
  if (!requestId.ok) return { error: requestId.error };
  if (!projectId) return { error: PROJECT_REQUIRED };
  if (!complaint) return { error: COMPLAINT_REQUIRED };
  const ticketType = ticketTypeOf(formData.get("ticket_type"), "adhoc");

  /** What this very form already sent: its ticket, or why it cannot be sent again. */
  const alreadySent = async (): Promise<Refusal | null> => {
    const sent = requestId.data ? await ticketsRepository.byRequestId(requestId.data) : null;
    if (!sent) return null;
    if (
      sent.project_id === projectId &&
      sent.ticket_type === ticketType &&
      sent.nature_of_complaint === complaint
    ) {
      redirect(withFlash(`/tickets/${sent.id}`, REQUEST_SENT));
    }
    return {
      error: `This form was already sent as ${sent.ticket_no ?? "a request"}. Open it in Service Tickets, or start a new request.`,
    };
  };
  const repeat = await alreadySent();
  if (repeat) return repeat;

  const own = await ticketsRepository.siteOption({ kind: "project", id: projectId });
  if (!own) return { error: NOT_YOUR_CLIENT };

  const { id, error } = await ticketsRepository.create({
    project_id: projectId,
    service_plant_id: null,
    ticket_type: ticketType,
    status: "open",
    assigned_to: null,
    scheduled_date: null,
    nature_of_complaint: complaint,
    created_by: profile.id,
    ...(requestId.data ? { request_id: requestId.data } : {}),
  });
  if (error || !id) {
    // The first send landed while this one was on its way.
    return (await alreadySent()) ?? { error: error ?? "The request could not be sent." };
  }

  const [created, coordinatorIds] = await Promise.all([
    ticketsRepository.summary(id),
    ticketsRepository.coordinatorIdsFor(projectId),
  ]);
  notify({
    type: "ticket.requested",
    actorId: profile.id,
    actorName: profile.full_name,
    ticketId: id,
    ticketNo: created?.ticket_no ?? null,
    clientName: created?.client_name ?? own.client_name,
    ticketType,
    coordinatorIds,
  });

  revalidatePath("/tickets");
  revalidatePath(`/projects/${projectId}`);
  redirect(withFlash(`/tickets/${id}`, REQUEST_SENT));
}

/** A request as an approver finds it, or why they may not decide it. */
async function requestToDecide(
  profile: Profile,
  id: string,
): Promise<ActionResult<TicketSummary>> {
  const request = id ? await ticketsRepository.summary(id) : null;
  if (!request) return fail("This request no longer exists.");
  if (!canDecideRequest(profile, request.created_by)) return fail(OWN_REQUEST);
  return ok(request);
}

/** Whoever raised the request, and everyone else on the client's sale. */
async function requestAudience(request: TicketSummary): Promise<string[]> {
  const team = await ticketsRepository.coordinatorIdsFor(request.project_id);
  return [...new Set([...(request.created_by ? [request.created_by] : []), ...team])];
}

/** The pages a decision shows on. */
function revalidateRequest(request: TicketSummary) {
  revalidatePath("/");
  revalidatePath("/tickets");
  revalidatePath(`/tickets/${request.id}`);
  revalidateSite({ projectId: request.project_id });
}

/**
 * Approve a coordinator's request — a supervisor or the office — with who will
 * go and when, if already known. It is an ordinary ticket from then on. The
 * database decides who may and that it is decided once
 * (`approve_ticket_request()`); its refusals are shown as they are. The
 * coordinator is told, and the engineer when one was chosen.
 */
export async function approveRequest(
  _prev: RequestFormState,
  formData: FormData,
): Promise<RequestFormState> {
  const profile = await requireTicketManager();
  const found = await requestToDecide(profile, text(formData.get("id")));
  if (!found.ok) return found;
  const request = found.data;

  const chosen = str(formData.get("assigned_to"));
  const assignedTo = chosen === NO_ENGINEER_YET ? null : chosen;
  const scheduledDate = str(formData.get("scheduled_date"));
  if (scheduledDate && !isIsoDate(scheduledDate)) return fail(INVALID_VISIT_DATE);
  let engineerName: string | null = null;
  if (assignedTo) {
    const assignee = await checkAssignee(assignedTo);
    if (assignee.error !== null) return fail(assignee.error);
    engineerName = assignee.name;
  }

  const { error } = await ticketsRepository.approveRequest(request.id, {
    assignedTo,
    scheduledDate,
    wasRejected: str(formData.get("was_rejected")) !== null,
  });
  if (error) return fail(error);

  notify(
    ...assignmentEvents({
      actorId: profile.id,
      ticketId: request.id,
      ticketNo: request.ticket_no,
      clientName: request.client_name,
      scheduledDate,
      status: initialTicketStatus(scheduledDate),
      previousEngineerId: null,
      engineerId: assignedTo,
    }),
    {
      type: "ticket.request_approved",
      actorId: profile.id,
      actorName: profile.full_name,
      ticketId: request.id,
      ticketNo: request.ticket_no,
      clientName: request.client_name,
      coordinatorIds: await requestAudience(request),
      engineerName,
      scheduledDate,
    },
  );
  revalidateRequest(request);
  const no = request.ticket_no ?? "Request";
  return ok({
    message: engineerName
      ? `${no} approved and assigned to ${engineerName}.`
      : `${no} approved. Assign an engineer when you know who will go.`,
  });
}

/**
 * Reject a coordinator's request — a supervisor or the office — with a reason,
 * which the coordinator is sent and sees on the request. It is kept, and can be
 * approved later.
 */
export async function rejectRequest(
  _prev: RequestFormState,
  formData: FormData,
): Promise<RequestFormState> {
  const profile = await requireTicketManager();
  const reason = parseRejectionReason(formData.get("reason"));
  if (!reason.ok) return reason;
  const found = await requestToDecide(profile, text(formData.get("id")));
  if (!found.ok) return found;
  const request = found.data;

  const { error } = await ticketsRepository.rejectRequest(request.id, reason.data);
  if (error) return fail(error);

  notify({
    type: "ticket.request_rejected",
    actorId: profile.id,
    actorName: profile.full_name,
    ticketId: request.id,
    ticketNo: request.ticket_no,
    clientName: request.client_name,
    coordinatorIds: await requestAudience(request),
    reason: reason.data,
  });
  revalidateRequest(request);
  return ok({ message: `${request.ticket_no ?? "Request"} rejected. The coordinator will see the reason.` });
}

/**
 * Move a ticket to another site — the service desk, to put right a wrong pick
 * or to bring the tickets of two records of one plant together. The sheet and
 * everything on it go with the ticket. A site the desk can no longer see is
 * refused in words; the database checks the rest (one site at most, the desk
 * only).
 */
export async function moveTicket(formData: FormData) {
  await requireTicketManager();
  const id = text(formData.get("id"));
  const movePath = `/tickets/${encodeURIComponent(id)}/move`;

  const before = await ticketsRepository.summary(id);
  if (!before) redirect(withFlash("/tickets", NOT_FOUND, "error"));
  const locked = requestLockedReason(before);
  if (locked) redirect(withFlash(`/tickets/${id}`, locked, "error"));

  const target = postedSite(formData);
  if (target === "both") backWithError(movePath, ONE_SITE);
  if (!target) backWithError(movePath, "Choose the client or plant to move the ticket to.");
  if (
    (target.kind === "project" && target.id === before.project_id) ||
    (target.kind === "service_plant" && target.id === before.service_plant_id)
  ) {
    backWithError(movePath, "The ticket is already on that site — choose another.");
  }
  const site = await ticketsRepository.siteOption(target);
  if (!site) backWithError(movePath, SITE_GONE);

  const { error } = await ticketsRepository.moveToSite(id, target);
  if (error) backWithError(movePath, error);

  revalidatePath("/tickets");
  revalidatePath(`/tickets/${id}`);
  revalidateSite({ projectId: before.project_id, servicePlantId: before.service_plant_id });
  revalidateSite({
    projectId: target.kind === "project" ? target.id : null,
    servicePlantId: target.kind === "service_plant" ? target.id : null,
  });
  redirect(withFlash(`/tickets/${id}`, `Ticket moved to ${site.client_name}.`));
}

/**
 * Save the service sheet — the whole record, from the desk's edit page. A
 * refusal is answered, not redirected to, so the form keeps every reading
 * typed (`ResultForm`); a sheet saved redirects to its ticket.
 */
export async function updateTicket(formData: FormData): Promise<FormRefusal> {
  const profile = await requireTicketManager();
  const id = text(formData.get("id"));

  const [before, findingsBefore] = await Promise.all([
    ticketsRepository.summary(id),
    ticketsRepository.findings(id),
  ]);
  if (!before) redirect(withFlash("/tickets", NOT_FOUND, "error"));
  const locked = requestLockedReason(before);
  if (locked) redirect(withFlash(`/tickets/${id}`, locked, "error"));

  const rawStatus = formData.get("status");
  const status: TicketStatus = isTicketStatus(rawStatus) ? rawStatus : before.status;
  const assignedTo = str(formData.get("assigned_to"));
  const scheduledDate = str(formData.get("scheduled_date"));

  if (!assignedTo && requiresAssignee(status)) {
    return refuse(
      "Assign a service engineer or a supervisor — every open ticket needs one. Close or cancel it to leave it unassigned.",
    );
  }
  const assignee = await assigneeAfter(before, assignedTo);
  if (assignee.error !== null) return refuse(assignee.error);

  const spvReadings = json<SpvStringReading[]>(
    formData.get("spv_string_readings"),
    [],
  );
  const mpptReadings = json<MpptReading[]>(formData.get("mppt_readings"), []);

  const serviceCharge = dec(formData.get("service_charge")) ?? 0;
  const costOfSpares = dec(formData.get("cost_of_spares")) ?? 0;
  const amcCharge = dec(formData.get("amc_charge")) ?? 0;
  const findings = {
    defectsFound: str(formData.get("defects_found")),
    actionTaken: str(formData.get("action_taken")),
  };

  const { error } = await ticketsRepository.update(id, {
    ticket_type: enumValue<TicketType>(formData.get("ticket_type"), "routine_6m"),
    status,
    assigned_to: assignedTo,
    scheduled_date: scheduledDate,
    service_date: str(formData.get("service_date")),

    sys_capacity: str(formData.get("sys_capacity")),
    sys_loading_capacity: str(formData.get("sys_loading_capacity")),
    sys_make: str(formData.get("sys_make")),
    sys_model: str(formData.get("sys_model")),
    sys_serial_no: str(formData.get("sys_serial_no")),

    bat_capacity_ah: str(formData.get("bat_capacity_ah")),
    bat_make: str(formData.get("bat_make")),
    bat_model: str(formData.get("bat_model")),
    bat_qty: int(formData.get("bat_qty")),
    bat_bank_nos: int(formData.get("bat_bank_nos")),

    spv_module_capacity: str(formData.get("spv_module_capacity")),
    spv_make: str(formData.get("spv_make")),
    spv_voc: str(formData.get("spv_voc")),
    spv_total_nos: int(formData.get("spv_total_nos")),
    spv_total_watts: dec(formData.get("spv_total_watts")),
    spv_no_of_strings: int(formData.get("spv_no_of_strings")),

    spv_string_readings: spvReadings,
    mppt_readings: mpptReadings,
    battery_voltage: str(formData.get("battery_voltage")),
    charging_current: str(formData.get("charging_current")),
    battery_water_level: str(formData.get("battery_water_level")),

    nature_of_complaint: str(formData.get("nature_of_complaint")),
    defects_found: findings.defectsFound,
    action_taken: findings.actionTaken,

    service_charge: serviceCharge,
    cost_of_spares: costOfSpares,
    amc_charge: amcCharge,
    total: ticketTotal({ serviceCharge, costOfSpares, amcCharge }),
  });

  if (error) return refuse(error);

  await announceUpdate(profile, before, {
    status,
    scheduledDate,
    engineerId: assignedTo,
    engineerName: assignee.name,
    // The client's coordinators hear when the engineer's findings go on the
    // sheet. Unread before, they are not compared (no news rather than false news).
    ...(findingsBefore ? { findings: { before: findingsBefore, after: findings } } : {}),
  });

  revalidatePath(`/tickets/${id}`);
  revalidatePath("/tickets");
  redirect(withFlash(`/tickets/${id}`, "Service sheet saved."));
}

/**
 * Who goes, and when, straight from the ticket's page — the service desk,
 * without opening the service sheet. Only those two are written; the status and
 * everything on the sheet stay as they are. The rules and what people are told
 * are the sheet's. For open work only: a closed ticket's record is put right on
 * its sheet, and a request is approved first.
 */
export async function assignTicket(
  _prev: RequestFormState,
  formData: FormData,
): Promise<RequestFormState> {
  const profile = await requireTicketManager();
  const id = text(formData.get("id"));
  const before = id ? await ticketsRepository.summary(id) : null;
  if (!before) return fail(NOT_FOUND);
  const locked = requestLockedReason(before);
  if (locked) return fail(locked);
  if (!isActiveTicket(before.status)) {
    return fail("This ticket is closed. Edit its service sheet to change it.");
  }

  const assignedTo = str(formData.get("assigned_to"));
  const scheduledDate = str(formData.get("scheduled_date"));
  if (!assignedTo) return fail(ASSIGNEE_REQUIRED);
  if (scheduledDate && !isIsoDate(scheduledDate)) return fail(INVALID_VISIT_DATE);
  const assignee = await assigneeAfter(before, assignedTo);
  if (assignee.error !== null) return fail(assignee.error);

  const { error } = await ticketsRepository.assign(id, { assignedTo, scheduledDate });
  if (error) return fail(error);

  await announceUpdate(profile, before, {
    status: before.status,
    scheduledDate,
    engineerId: assignedTo,
    engineerName: assignee.name,
  });
  revalidatePath(`/tickets/${id}`);
  revalidatePath("/tickets");
  const no = before.ticket_no ?? "Ticket";
  return ok({
    message:
      assignedTo === before.assigned_to
        ? `${no} saved.`
        : `${no} assigned to ${assignee.name ?? "the engineer"}.`,
  });
}

/**
 * Quick status change from the field, the service desk or the office.
 * Engineers may only start work on / complete their own tickets; coordinators
 * never move one — checked here against the domain rules, with RLS and the
 * guard trigger as the backstop.
 */
export async function setTicketStatus(
  id: string,
  status: TicketStatus,
): Promise<ActionResult> {
  const profile = await requireTicketRole();
  if (typeof id !== "string" || !id) return fail(NOT_FOUND);
  if (!isTicketStatus(status)) return fail("Unknown ticket status.");

  const isEngineer = isServiceEngineerRole(profile.role);
  // An engineer reads through engineer_tickets(), which only returns their own
  // tickets — so a hit also proves the ticket is assigned to them.
  const current = isEngineer
    ? await ticketsRepository.engineerTicket(id)
    : await ticketsRepository.summary(id);
  if (!current) {
    return fail(isEngineer ? "This ticket is not assigned to you." : NOT_FOUND);
  }

  const locked = "approval" in current ? requestLockedReason(current) : null;
  if (locked) return fail(locked);
  const refusal = statusChangeError(profile.role, current.status, status);
  if (refusal) return fail(refusal);

  const { error } = await ticketsRepository.setStatus(id, status);
  if (error) return fail(error);

  if (isEngineer) {
    // statusChangeError already confined an engineer to a field move; the
    // guard makes that explicit for the event's narrowed status type.
    if (isFieldMove(status)) {
      const update: TicketUpdate = {
        actorId: profile.id,
        ticketId: id,
        ticketNo: current.ticket_no,
        clientName: current.client_name,
        scheduledDate: current.scheduled_date,
        status,
        previousEngineerId: profile.id,
        engineerId: profile.id,
        previousStatus: current.status,
        previousScheduledDate: current.scheduled_date,
      };
      notify(
        {
          type: "ticket.status_changed",
          actorId: profile.id,
          actorName: profile.full_name,
          ticketId: id,
          ticketNo: current.ticket_no,
          status,
          clientName: current.client_name,
        },
        ...(await progressEvents(update, {
          actor: profile,
          projectId: current.project_id,
          engineerName: profile.full_name,
        })),
      );
    }
  } else if ("assigned_to" in current) {
    // The desk's read (the narrowing picks it) carries the assignee: tell the
    // engineer holding the ticket, and the supervisors and the client's
    // coordinators how it moved.
    const update: TicketUpdate = {
      actorId: profile.id,
      ticketId: id,
      ticketNo: current.ticket_no,
      clientName: current.client_name,
      scheduledDate: current.scheduled_date,
      status,
      previousEngineerId: current.assigned_to,
      engineerId: current.assigned_to,
      previousStatus: current.status,
      previousScheduledDate: current.scheduled_date,
    };
    notify(
      ...ticketUpdateEvents(update),
      ...(await progressEvents(update, {
        actor: profile,
        projectId: current.project_id,
        engineerName: current.assignee_name,
      })),
    );
  }

  revalidatePath(`/tickets/${id}`);
  revalidatePath("/tickets");
  return ok(undefined);
}

/** The brands form's answer: what was recorded, or why not. */
export type SiteBrandsState = null | ActionResult<{ message: string }>;

/**
 * Record a panel or inverter brand missing on a ticket's site — its BSS
 * project or service-only plant — from the ticket page: the service desk, and
 * the engineer on the ticket while working as one (at the plant, reading the
 * labels). A brand already on record is never changed here — the office
 * corrects one on the project, the desk on the plant; the database refuses
 * the rest (`fill_site_equipment`) and matches a typed brand to the spelling
 * on record. The owner's lists (and, for the desk, every recorded brand) set
 * the spelling first.
 */
export async function recordSiteBrands(
  _prev: SiteBrandsState,
  formData: FormData,
): Promise<SiteBrandsState> {
  const profile = await requireTicketRole();
  const id = text(formData.get("ticket_id"));
  const desk = canManageTickets(profile.role);
  if (!desk && !isServiceEngineerRole(profile.role)) return fail(BRANDS_NOT_YOURS);
  if (!id) return fail(NOT_FOUND);

  const parsed = parsePlantEquipment(
    { panel: str(formData.get("panel_brand")), inverter: str(formData.get("inverter_brand")) },
    // An engineer cannot read every brand on record (equipment_brands()); the
    // database still matches theirs to one.
    { known: desk ? await knownBrands() : KNOWN_BRANDS },
  );
  if (!parsed.ok) return parsed;
  const typed = { panel: parsed.data.panel_brand, inverter: parsed.data.inverter_brand };
  if (!typed.panel && !typed.inverter) return fail(BRANDS_REQUIRED);

  const ticket = await ticketsRepository.summary(id);
  if (!ticket) return fail(desk ? NOT_FOUND : "This ticket is not assigned to you.");

  const { brands, error } = await ticketsRepository.fillSiteEquipment(id, typed);
  if (error) return fail(/record the plant.s brands/i.test(error) ? BRANDS_NOT_YOURS : error);

  revalidatePath(`/tickets/${id}`);
  revalidatePath("/tickets");
  revalidatePath("/reports/services");
  revalidateSite({ projectId: ticket.project_id, servicePlantId: ticket.service_plant_id });

  // Someone may have recorded one first: theirs stays, and the person is told.
  const kept = keptBrand(typed, brands);
  if (kept) {
    return ok({
      message: `The ${EQUIPMENT_BRAND_LABELS[kept.kind].toLowerCase()} was already recorded as ${kept.brand} — it was kept.`,
    });
  }
  return ok({ message: "Brands recorded." });
}

/**
 * Destructive — office only: tickets were already admin-deletable before the
 * other deletes were opened to admins (the database's `ticket_admin_write` says
 * the same). The engineer it was assigned to is not told.
 */
export async function deleteTicket(formData: FormData) {
  await requireAdmin();
  const id = text(formData.get("id"));

  const { projectId, servicePlantId, error } = await ticketsRepository.remove(id);
  // A ticket already gone has no page to go back to.
  if (error === TICKET_ALREADY_DELETED) redirect(withFlash("/tickets", error, "error"));
  if (error) redirect(`/tickets/${id}?error=${encodeURIComponent(error)}`);

  revalidatePath("/tickets");
  revalidateSite({ projectId, servicePlantId });
  revalidatePath("/");
  redirect(withFlash("/tickets", "Ticket deleted."));
}

const SITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The picked site's full card and its latest tickets, for the ticket form —
 * read on demand so the picker's list stays small. Whoever may raise a ticket
 * (requireTicketRaiser); the database answers only for a site they may raise
 * one for (the desk: any; a coordinator: their own projects).
 */
export async function loadPickedSite(
  kind: string,
  id: string,
): Promise<{ ok: true; data: PickedSite } | { ok: false; error: string }> {
  await requireTicketRaiser();
  if ((kind !== "project" && kind !== "service_plant") || typeof id !== "string" || !SITE_ID.test(id)) {
    return { ok: false, error: "This site could not be found." };
  }
  try {
    const picked = await ticketsRepository.siteCard({ kind, id });
    return picked ? { ok: true, data: picked } : { ok: false, error: "This site could not be found." };
  } catch (error) {
    console.error("[tickets] picked site unavailable:", error);
    return { ok: false, error: "Could not load the site's details — the ticket can still be raised." };
  }
}
