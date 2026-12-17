"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  requireAdmin,
  requireTicketManager,
  requireTicketRaiser,
  requireTicketRole,
} from "@/lib/auth";
import { profilesRepository, ticketsRepository } from "@/server/data";
import { TICKET_ALREADY_DELETED } from "@/server/data/tickets.repository";
import { notify } from "@/server/notifications";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { ticketTotal } from "@/lib/domain/ticket";
import { canManageTickets, holdsRole, isServiceEngineerRole } from "@/lib/domain/role";
import {
  assignmentEvents,
  initialTicketStatus,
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
import { fail, ok, type ActionResult } from "@/lib/result";
import { dec, enumValue, int, json, str, text } from "@/server/form";
import type { NotificationEvent } from "@/lib/domain/notifications";
import type {
  MpptReading,
  Profile,
  SpvStringReading,
  TicketStatus,
  TicketType,
} from "@/lib/types";

const NOT_FOUND = "This ticket no longer exists.";
const ASSIGNEE_REQUIRED =
  "Choose the service engineer who will handle this ticket.";
const PROJECT_REQUIRED = "Choose the client this ticket is for.";
const COMPLAINT_REQUIRED = "Describe the complaint, or what the visit is for.";
const NOT_YOUR_CLIENT = "You can only raise a ticket for one of your own clients.";

/** Redirect back to a form with an inline error (never returns). */
function backWithError(path: string, message: string): never {
  const sep = path.includes("?") ? "&" : "?";
  redirect(`${path}${sep}error=${encodeURIComponent(message)}`);
}

/**
 * Tickets may only be held by someone who holds the service engineer role —
 * whichever role they are working in now (a coordinator who is also an
 * engineer can be given a job while out selling). The database enforces this
 * too; checking first turns a constraint error into a message the office can
 * act on. On success, the engineer's name (for the notifications).
 */
async function checkAssignee(
  engineerId: string,
): Promise<{ name: string; error: null } | { name: null; error: string }> {
  const engineer = await profilesRepository.byId(engineerId);
  if (engineer && holdsRole(engineer.roles, "service_engineer")) {
    return { name: engineer.full_name, error: null };
  }
  return { name: null, error: "Tickets can only be assigned to a service engineer." };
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
 * Raise a ticket. The office and supervisors raise it with an engineer (and
 * optionally a visit date), as the service desk; a coordinator raises a
 * request for one of their own clients — project, type and complaint only —
 * which starts open and unassigned until the desk assigns an engineer.
 */
export async function createTicket(formData: FormData) {
  const profile = await requireTicketRaiser();
  if (canManageTickets(profile.role)) return createAsManager(profile, formData);
  return raiseRequest(profile, formData);
}

async function createAsManager(profile: Profile, formData: FormData) {
  const projectId = str(formData.get("project_id"));
  const assignedTo = str(formData.get("assigned_to"));
  const scheduledDate = str(formData.get("scheduled_date"));
  const formPath = projectId
    ? `/tickets/new?project_id=${encodeURIComponent(projectId)}`
    : "/tickets/new";

  if (!assignedTo) backWithError(formPath, ASSIGNEE_REQUIRED);
  const assignee = await checkAssignee(assignedTo);
  if (assignee.error !== null) backWithError(formPath, assignee.error);

  const ticketType = ticketTypeOf(formData.get("ticket_type"), "routine_6m");
  const status = initialTicketStatus(scheduledDate);
  // ticket_no is assigned by a DB sequence/trigger (collision-free).
  const { id, error } = await ticketsRepository.create({
    project_id: projectId,
    ticket_type: ticketType,
    status,
    assigned_to: assignedTo,
    scheduled_date: scheduledDate,
    nature_of_complaint: str(formData.get("nature_of_complaint")),
    created_by: profile.id,
  });

  if (error || !id) {
    backWithError(formPath, error ?? "Failed to create ticket");
  }

  const [created, coordinatorIds] = await Promise.all([
    ticketsRepository.summary(id),
    ticketsRepository.coordinatorIdsFor(projectId),
  ]);
  notify(
    ...assignmentEvents({
      actorId: profile.id,
      ticketId: id,
      ticketNo: created?.ticket_no ?? null,
      clientName: created?.client_name ?? null,
      scheduledDate,
      status,
      previousEngineerId: null,
      engineerId: assignedTo,
    }),
    ticketCreatedEvent({
      actor: profile,
      ticketId: id,
      ticketNo: created?.ticket_no ?? null,
      clientName: created?.client_name ?? null,
      ticketType,
      coordinatorIds,
    }),
  );

  revalidatePath("/tickets");
  redirect(withFlash(`/tickets/${id}`, "Ticket created and assigned."));
}

/**
 * A coordinator's request for one of their clients. The database allows only
 * this shape (ticket_coordinator_insert: their project, in their name, open,
 * unassigned) and empties the sheet, charges and dates; checking the project
 * first turns a refusal into a message they can act on.
 */
async function raiseRequest(profile: Profile, formData: FormData) {
  const projectId = str(formData.get("project_id"));
  const complaint = str(formData.get("nature_of_complaint"));
  const formPath = projectId
    ? `/tickets/new?project_id=${encodeURIComponent(projectId)}`
    : "/tickets/new";

  if (!projectId) backWithError(formPath, PROJECT_REQUIRED);
  if (!complaint) backWithError(formPath, COMPLAINT_REQUIRED);
  const own = await ticketsRepository.projectOptions();
  if (!own.some((p) => p.id === projectId)) backWithError(formPath, NOT_YOUR_CLIENT);

  const ticketType = ticketTypeOf(formData.get("ticket_type"), "adhoc");
  const { id, error } = await ticketsRepository.create({
    project_id: projectId,
    ticket_type: ticketType,
    status: "open",
    assigned_to: null,
    scheduled_date: null,
    nature_of_complaint: complaint,
    created_by: profile.id,
  });
  if (error || !id) backWithError(formPath, error ?? "Failed to raise the ticket");

  const [created, coordinatorIds] = await Promise.all([
    ticketsRepository.summary(id),
    ticketsRepository.coordinatorIdsFor(projectId),
  ]);
  notify(
    ticketCreatedEvent({
      actor: profile,
      ticketId: id,
      ticketNo: created?.ticket_no ?? null,
      clientName: created?.client_name ?? null,
      ticketType,
      coordinatorIds,
    }),
  );

  revalidatePath("/tickets");
  revalidatePath(`/projects/${projectId}`);
  redirect(
    withFlash(`/tickets/${id}`, "Ticket raised. The service desk will assign an engineer."),
  );
}

export async function updateTicket(formData: FormData) {
  const profile = await requireTicketManager();
  const id = text(formData.get("id"));
  const formPath = `/tickets/${id}/edit`;

  const [before, findingsBefore] = await Promise.all([
    ticketsRepository.summary(id),
    ticketsRepository.findings(id),
  ]);
  if (!before) redirect(withFlash("/tickets", NOT_FOUND, "error"));

  const rawStatus = formData.get("status");
  const status: TicketStatus = isTicketStatus(rawStatus) ? rawStatus : before.status;
  const assignedTo = str(formData.get("assigned_to"));
  const scheduledDate = str(formData.get("scheduled_date"));

  if (!assignedTo && requiresAssignee(status)) {
    backWithError(
      formPath,
      "Assign a service engineer — every open ticket needs one. Close or cancel it to leave it unassigned.",
    );
  }
  // Only a change is checked, so a legacy assignee can be kept while the rest of
  // the sheet is edited (the DB trigger makes the same distinction).
  let engineerName = assignedTo === before.assigned_to ? before.assignee_name : null;
  if (assignedTo && assignedTo !== before.assigned_to) {
    const assignee = await checkAssignee(assignedTo);
    if (assignee.error !== null) backWithError(formPath, assignee.error);
    engineerName = assignee.name;
  }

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

  if (error) backWithError(formPath, error);

  const update: TicketUpdate = {
    actorId: profile.id,
    ticketId: id,
    ticketNo: before.ticket_no,
    clientName: before.client_name,
    scheduledDate,
    status,
    previousEngineerId: before.assigned_to,
    engineerId: assignedTo,
    previousStatus: before.status,
    previousScheduledDate: before.scheduled_date,
    // The client's coordinators hear when the engineer's findings go on the
    // sheet. Unread before, they are not compared (no news rather than false news).
    ...(findingsBefore ? { findings: { before: findingsBefore, after: findings } } : {}),
  };
  notify(
    ...ticketUpdateEvents(update),
    ...(await progressEvents(update, {
      actor: profile,
      projectId: before.project_id,
      engineerName,
    })),
  );

  revalidatePath(`/tickets/${id}`);
  revalidatePath("/tickets");
  redirect(withFlash(`/tickets/${id}`, "Service sheet saved."));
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

/**
 * Destructive — office only: tickets were already admin-deletable before the
 * other deletes were opened to admins (the database's `ticket_admin_write` says
 * the same). The engineer it was assigned to is not told.
 */
export async function deleteTicket(formData: FormData) {
  await requireAdmin();
  const id = text(formData.get("id"));

  const { projectId, error } = await ticketsRepository.remove(id);
  // A ticket already gone has no page to go back to.
  if (error === TICKET_ALREADY_DELETED) redirect(withFlash("/tickets", error, "error"));
  if (error) redirect(`/tickets/${id}?error=${encodeURIComponent(error)}`);

  revalidatePath("/tickets");
  if (projectId) revalidatePath(`/projects/${projectId}`);
  revalidatePath("/");
  redirect(withFlash("/tickets", "Ticket deleted."));
}
