import type { SystemType } from "@/lib/domain/plant-details";

/**
 * Roles — see lib/domain/role.ts for the hierarchy and the predicates every
 * guard must use.
 *   coordinator       field sales; their own work orders/projects.
 *   service_engineer  field service; only the tickets assigned to them.
 *   admin             office; everything. For now also deletes (DELETE_ROLES):
 *                     coordinators and engineers, never another admin.
 *   superadmin        exactly one; admin + may delete admins. Immutable from the app.
 *   supervisor        the service desk: every service ticket, with the office's
 *                     powers inside the ticket module only (no sales, money or
 *                     deletes).
 */
export type UserRole =
  | "admin"
  | "coordinator"
  | "superadmin"
  | "service_engineer"
  | "supervisor";
export type WorkOrderStatus = "pending" | "approved" | "rejected";
export type MilestoneStatus = "pending" | "in_progress" | "completed";
export type TicketType = "routine_6m" | "adhoc";
export type TicketStatus =
  | "open"
  | "scheduled"
  | "in_progress"
  | "completed"
  | "cancelled";
/** Where a coordinator's request for a ticket stands (lib/domain/ticket-approval.ts). */
export type TicketApproval = "pending" | "approved" | "rejected";

/** How the customer funds the plant. */
export type FinancingType = "self" | "loan";

export type PaymentMethod =
  | "cash"
  | "upi"
  | "bank_transfer"
  | "cheque"
  | "loan_disbursement"
  | "other";

/**
 * What a ledger entry is. `contract` is money in towards the contract
 * receivable; `kseb_fees` is a KSEB charge kept apart from it (paid by the
 * customer through BSS, or by the office on their behalf); `refund` is money
 * back to the customer; `write_off` is a balance the office gives up — no money
 * moves, and a reason is always recorded.
 */
export type PaymentPurpose = "contract" | "kseb_fees" | "refund" | "write_off";

export type ProjectStage =
  | "site_feasibility_survey"
  | "kseb_portal_registration"
  | "kseb_feasibility_clearance"
  | "material_dispatch"
  | "structure_fabrication"
  | "panel_installation"
  | "wcr_submitted"
  | "meter_installation"
  | "kseb_inspection_meter"
  | "plant_commissioning";

/**
 * What was sold. `solar` is a kW plant with the full KSEB process; `custom` is
 * anything else ("1 panel", "Inverter + panel") — no kW, no KSEB feasibility,
 * a single Handover step. Fixed once the work order has a project.
 */
export type PlanType = "solar" | "custom";

/** Why a project left the pipeline. `null` on the project = live. */
export type ProjectCancellation = "cancelled" | "refunded";

/**
 * A person's profile. `roles` are the roles they HOLD (one or more, in rank
 * order — see lib/domain/role.ts); `role` is the one of them they are working
 * in now, which every guard, menu and database policy reads. Ask `role` what
 * the signed-in person may do; ask `roles` (the held-role helpers in
 * lib/domain/role.ts) about anyone else — may they own a sale, hold a ticket,
 * be deleted.
 */
export interface Profile {
  id: string;
  full_name: string;
  phone: string | null;
  role: UserRole;
  roles: UserRole[];
  created_at: string;
}

/**
 * The columns of a `Profile`. Every read that returns one selects exactly
 * these, so a query cannot quietly leave `roles` out.
 */
export const PROFILE_COLUMNS = "id, full_name, phone, role, roles, created_at" as const;

/** One dated instalment paid against a coordinator's incentive (`coordinator_incentive_payments`). */
export interface IncentivePayment {
  id: string;
  amount: number;
  paid_on: string;
  note: string | null;
  recorded_by: string | null;
}

/**
 * One person's office-set incentive on one sale (`coordinator_incentives`): the
 * agreed `amount`, and the instalments paid against it.
 */
export interface CoordinatorIncentive {
  /** The agreed incentive; null until the office sets it. */
  amount: number | null;
  /** Derived by the database: the date the instalments reached `amount`, else null. */
  paid_on: string | null;
  /** The instalments, oldest first. */
  payments: IncentivePayment[];
  /** Σ `payments`. */
  paid: number;
}

/**
 * One coordinator of a sale. The first (lowest `sort_order`) is
 * `work_orders.coordinator_id`.
 */
export interface SaleCoordinator {
  id: string;
  full_name: string;
  sort_order: number;
  /** Office: everyone's. Coordinator: own only (RLS). Null when hidden or not loaded. */
  incentive: CoordinatorIncentive | null;
}

/** The cancelled / refunded state of a project (columns on `projects`). */
export interface ProjectCancellationFields {
  cancellation: ProjectCancellation | null;
  /** IST calendar date the clock stopped; null when live or not recorded. */
  cancelled_on: string | null;
  /** Who recorded it (stamped by the database, never sent by a client). */
  cancelled_by: string | null;
  /** Kept after reinstating, as the history note. */
  cancellation_remarks: string | null;
}

/** Office/field details captured on a work order after the sale. */
export interface WorkOrderDetails {
  consumer_number: string | null;
  notes: string | null;
  kseb_section: string | null;
  financing_type: FinancingType;
  loan_bank_name: string | null;
  /**
   * Date KSEB issued the feasibility (solar only): valid 30 days, never renewed.
   * Kept equal to the project's by the database.
   */
  feasibility_date: string | null;
  /** The day the site survey was done (solar only); a solar order is approved only with it. */
  site_survey_on?: string | null;
  /**
   * An optional Google Maps link to the site (https only), for the service
   * engineer: addresses are often vague.
   */
  location_url: string | null;
  /**
   * On-grid / off-grid / hybrid (solar only), chosen with the sale; its project
   * takes it (lib/domain/work-order-system-type.ts). Absent from rows read
   * before 2026-12-23.
   */
  system_type?: SystemType | null;
  /**
   * The office person looking after the loan (loan sales only; the office sets
   * it — lib/domain/loan-handler.ts).
   */
  loan_handled_by?: string | null;
}

export interface WorkOrder extends WorkOrderDetails {
  id: string;
  /** The first coordinator (derived by the database from `coordinators`). */
  coordinator_id: string;
  client_name: string;
  client_phone: string | null;
  address: string | null;
  /**
   * The plan label: a solar plant's capacity ("3kW"), or what a custom plan
   * sold ("Inverter + panel").
   */
  plant_capacity: string;
  plan_type: PlanType;
  /** Generated from `plant_capacity` by the database; null if unparseable or a custom plan. */
  plant_capacity_kw: number | null;
  /** Collected at booking — the first money in, before the ledger. */
  advance_amount: number | null;
  /** How the advance was paid; null when not recorded. Locked with the advance. */
  advance_method: PaymentMethod | null;
  /** The day the advance was received; null when not recorded. */
  advance_paid_on: string | null;
  /** Cheque number, UTR or UPI reference of the advance. */
  advance_reference: string | null;
  total_cost: number;
  order_date: string;
  status: WorkOrderStatus;
  created_at: string;
  updated_at: string;
  // joined
  /** Everyone who shares the sale, in order (the first logged it). */
  coordinators: SaleCoordinator[];
  /** @deprecated Use `coordinators`; the single-coordinator join is gone. */
  coordinator?: Pick<Profile, "id" | "full_name"> | null;
  project?: Pick<
    Project,
    "id" | "current_stage" | "is_completed" | "cancellation"
  > | null;
}

export interface Project extends ProjectCancellationFields {
  id: string;
  work_order_id: string;
  /** @deprecated Copy of the work order's first coordinator; use `coordinators`. */
  coordinator_id: string;
  current_stage: ProjectStage;
  is_completed: boolean;
  started_at: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  /** Date KSEB issued feasibility; starts the 30-day validity clock. */
  feasibility_date: string | null;
  /** When the project entered its current stage (restamped by the database). */
  stage_entered_at: string;
  /** The plant's panel brand; a solar plant is commissioned with both on record. */
  panel_brand: string | null;
  inverter_brand: string | null;
  // 2026-12-21 — the plant's full details (all optional; see PlantDetails).
  system_type: SystemType | null;
  panel_model: string | null;
  panel_count: number | null;
  inverter_model: string | null;
  has_battery: boolean | null;
  battery_brand: string | null;
  battery_model: string | null;
  battery_capacity: string | null;
  battery_count: number | null;
  /** The day every invoice and certificate was handed to the customer. */
  documents_handed_over_on: string | null;
  /** Who recorded it (stamped by the database from the session). */
  documents_handed_over_by: string | null;
  documents_note: string | null;
  /**
   * Handed over before the app tracked handovers (set once on 2026-12-17 on the
   * plants then commissioned and fully paid): no day, nobody. A recorded day
   * clears it; the office can undo it.
   */
  documents_handed_over_before_tracking: boolean;
  /**
   * @deprecated Each coordinator's incentive is in `coordinators[].incentive`
   * (`coordinator_incentives`). Kept only for the build before 2026-10-22.
   */
  coordinator_incentive?: number | null;
  /** @deprecated See `coordinator_incentive`. */
  incentive_paid_on?: string | null;
  // joined
  work_order?: WorkOrder | null;
  /** @deprecated Use `coordinators`. */
  coordinator?: Pick<Profile, "id" | "full_name"> | null;
  /** The sale's coordinators (its work order's), when loaded. */
  coordinators?: SaleCoordinator[];
  milestones?: ProjectMilestone[];
}

/** One entry in the payments ledger. */
export interface Payment {
  id: string;
  work_order_id: string;
  amount: number;
  paid_on: string;
  method: PaymentMethod;
  purpose: PaymentPurpose;
  /** `kseb_fees` only: true when the BSS office paid KSEB on the customer's behalf. */
  paid_by_office: boolean;
  reference: string | null;
  /** The reason, for a `write_off` (required there). */
  notes: string | null;
  recorded_by: string | null;
  created_at: string;
  updated_at: string;
  // joined
  recorder?: Pick<Profile, "id" | "full_name"> | null;
}

/** Ledger aggregates exposed by the list views. */
export interface LedgerAggregates {
  /** Σ contract payments in the ledger (excludes the booking advance and refunds). */
  payments_total: number | null;
  payment_count: number | null;
  last_payment_on: string | null;
  /** Σ refunds: money returned to the customer. */
  refunded_total: number | null;
  /** Σ write-offs: balance the office gave up. */
  written_off_total: number | null;
  /** Σ KSEB fees the customer paid through BSS (not part of the contract). */
  kseb_fees_collected: number | null;
  /** Σ KSEB fees the BSS office paid on the customer's behalf. */
  kseb_fees_by_office: number | null;
  /** Net received: advance + payments_total − refunded_total. */
  amount_received: number | null;
  /** total_cost − amount_received − written_off_total (negative when overpaid). */
  balance_due: number | null;
}

/** Flattened rows from the list views (server-side pagination). */
export interface WorkOrderListRow extends WorkOrderDetails, LedgerAggregates {
  id: string;
  /** The first coordinator. */
  coordinator_id: string;
  client_name: string;
  client_phone: string | null;
  address: string | null;
  /** The plan label — a capacity, or what a custom plan sold. */
  plant_capacity: string;
  plant_capacity_kw: number | null;
  advance_amount: number | null;
  total_cost: number;
  order_date: string;
  status: WorkOrderStatus;
  created_at: string;
  updated_at: string;
  /** Every coordinator of the sale, first first ("Ravi, Abhijith"). */
  coordinator_name: string | null;
  project_id: string | null;
  current_stage: ProjectStage | null;
  is_completed: boolean | null;
  /** Everyone on the sale, in order — what the coordinator filter matches. */
  coordinator_ids: string[];
  coordinator_names: string[];
  plan_type: PlanType;
  /** The linked project's state; null while live or before approval. */
  cancellation: ProjectCancellation | null;
  cancelled_on: string | null;
  /**
   * Days to the feasibility deadline (negative once passed) while the clock
   * runs: a pending order, or an approved one with a live project. Null
   * otherwise, and without a date.
   */
  feasibility_days_left: number | null;
}

export interface TicketListRow {
  id: string;
  ticket_no: string | null;
  ticket_type: TicketType;
  status: TicketStatus;
  scheduled_date: string | null;
  service_date: string | null;
  total: number | null;
  created_at: string;
  project_id: string | null;
  client_name: string | null;
  assigned_to: string | null;
  assignee_name: string | null;
  // 2026-12-17 — the view is a definer view: readable as far as the ticket is
  // (office and supervisors every ticket, an engineer theirs, a coordinator
  // their clients'), with the site details and the plant's brands.
  updated_at: string;
  /** When it was completed or cancelled; null while it is open. */
  closed_at: string | null;
  created_by: string | null;
  /** Who raised it. */
  created_by_name: string | null;
  client_phone: string | null;
  address: string | null;
  /** The capacity, or a custom plan's details. */
  plant_capacity: string | null;
  consumer_number: string | null;
  kseb_section: string | null;
  panel_brand: string | null;
  inverter_brand: string | null;
  // 2026-12-26 — a coordinator's request; missing reads as approved.
  approval?: TicketApproval;
  /** Who approved or rejected it, and when; null while it waits or never needed it. */
  approval_by_name?: string | null;
  approval_at?: string | null;
  /** Why it was rejected. */
  rejection_reason?: string | null;
}

/**
 * Where a ticket's plant is and what is in it, plus who holds and raised the
 * ticket — read from `service_tickets_list`, so every role that may read the
 * ticket gets it without reading the sales tables. The site is the ticket's
 * BSS project or its service-only plant; the columns fall back to the plant's.
 */
export type TicketSite = Pick<
  TicketListRow,
  | "client_name"
  | "client_phone"
  | "address"
  | "plant_capacity"
  | "consumer_number"
  | "kseb_section"
  | "panel_brand"
  | "inverter_brand"
  | "assignee_name"
  | "created_by_name"
  | "approval_by_name"
> &
  Pick<
    EngineerTicketRow,
    | "service_plant_id"
    | "site_kind"
    | "plan_type"
    | "installer"
    | "commissioned_on"
    | "location_url"
    | "site_completed"
    | "system_type"
    | "panel_model"
    | "panel_count"
    | "inverter_model"
    | "has_battery"
    | "battery_brand"
    | "battery_model"
    | "battery_capacity"
    | "battery_count"
  >;

/**
 * Another visit to a ticket's site (`ticket_site_history()`): what was
 * reported, found and done, by whom, and the equipment the sheet recorded —
 * never the charges. Newest first, the last 10.
 */
export interface SiteVisit {
  id: string;
  ticket_no: string | null;
  ticket_type: TicketType;
  status: TicketStatus;
  created_at: string;
  scheduled_date: string | null;
  service_date: string | null;
  closed_at: string | null;
  nature_of_complaint: string | null;
  defects_found: string | null;
  action_taken: string | null;
  engineer_name: string | null;
  /** The sheet's System make — the inverter. */
  sys_make: string | null;
  sys_model: string | null;
  sys_serial_no: string | null;
  /** The sheet's SPV make — the panels. */
  spv_make: string | null;
  /** A request waiting or rejected (never listed for an engineer); missing reads as approved. */
  approval?: TicketApproval;
}

/**
 * A service engineer's worklist row (`engineer_tickets()` RPC): the ticket plus
 * just enough site detail to do the job — never contract money or incentives.
 */
export interface EngineerTicketRow {
  id: string;
  ticket_no: string | null;
  ticket_type: TicketType;
  status: TicketStatus;
  scheduled_date: string | null;
  service_date: string | null;
  nature_of_complaint: string | null;
  created_at: string;
  project_id: string | null;
  client_name: string | null;
  client_phone: string | null;
  address: string | null;
  /** The capacity, or a custom plan's details. */
  plant_capacity: string | null;
  consumer_number: string | null;
  kseb_section: string | null;
  // 2026-12-18 — the site is a BSS project or a service-only plant; the site
  // columns above fall back to the plant's.
  panel_brand: string | null;
  inverter_brand: string | null;
  /** A BSS project: the day it was commissioned (IST); a plant: when it was installed. */
  commissioned_on: string | null;
  /** A BSS project's plan; null for a service-only plant. */
  plan_type: PlanType | null;
  /** Null for a ticket with no site. */
  site_kind: TicketSiteKind | null;
  service_plant_id: string | null;
  /** An optional Google Maps link to the site. */
  location_url: string | null;
  /** The consumer number as it is compared (`consumer_key()`). */
  consumer_key: string | null;
  /** Every digit of the phone field (`digits_only()`). */
  client_phone_digits: string | null;
  /** "BSS" for a BSS project (or a plant BSS installed before the app), else the installer's name. */
  installer: string | null;
  /**
   * Whether the site is commissioned: a BSS project marked completed (its
   * date may not be on record — an imported plant), or a service-only plant;
   * null for a ticket with no site.
   */
  site_completed: boolean | null;
  /** Every digit of the consumer number field (`digits_only()`): what a number search reads. */
  consumer_digits: string | null;
  // 2026-12-21 — the site's full details (the project's, else the plant's; all optional).
  system_type: SystemType | null;
  panel_model: string | null;
  panel_count: number | null;
  inverter_model: string | null;
  has_battery: boolean | null;
  battery_brand: string | null;
  battery_model: string | null;
  battery_capacity: string | null;
  battery_count: number | null;
}

/** What a ticket's site is: a BSS project or a plant BSS services but did not install. */
export type TicketSiteKind = "project" | "service_plant";

/**
 * A plant BSS services but did not install, or installed before the app
 * (`service_plants`): the site of its service tickets. The office and
 * supervisors record and edit them.
 */
export interface ServicePlant {
  id: string;
  client_name: string;
  client_phone: string | null;
  address: string | null;
  /** An optional Google Maps link to the site (https only). */
  location_url: string | null;
  consumer_number: string | null;
  kseb_section: string | null;
  /** Free text, as on a sale ("5kW", "3kW + 5kWh battery"). */
  plant_capacity: string | null;
  panel_brand: string | null;
  inverter_brand: string | null;
  /** "BSS" for a plant BSS installed before the app, else the installer's name; null when not known. */
  installer: string | null;
  installed_on: string | null;
  /** Directions, batteries, anything the next visit should know. */
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  // 2026-12-21 — the plant's full details (all optional).
  system_type: SystemType | null;
  panel_model: string | null;
  panel_count: number | null;
  inverter_model: string | null;
  has_battery: boolean | null;
  battery_brand: string | null;
  battery_model: string | null;
  battery_capacity: string | null;
  battery_count: number | null;
}

/** A service-only plant as its list reads it (`service_plants_list`): with its tickets counted. */
export interface ServicePlantListRow extends ServicePlant {
  tickets_total: number;
  /** Open, scheduled or in progress. */
  open_tickets: number;
  /** The newest of the open tickets. */
  open_ticket_no: string | null;
  /** The service date of the latest completed visit. */
  last_visit_on: string | null;
  last_ticket_at: string | null;
}

/**
 * A site a ticket can be raised for (`ticket_site_options`): a BSS project or
 * a service-only plant, with what it is searched by and its open tickets. No
 * money. The office and supervisors get every site; a coordinator their own
 * projects.
 */
export interface SiteOption {
  kind: TicketSiteKind;
  id: string;
  client_name: string;
  client_phone: string | null;
  address: string | null;
  consumer_number: string | null;
  kseb_section: string | null;
  plant_capacity: string | null;
  /** A BSS project cancelled or refunded; always null for a plant. */
  cancellation: ProjectCancellation | null;
  /** Open, scheduled or in progress. */
  open_tickets: number;
  /** The newest of them. */
  open_ticket_no: string | null;
  /** The newest request still waiting for approval on it, if any. */
  pending_ticket_id?: string | null;
  pending_ticket_no?: string | null;
}

export interface ProjectListRow extends LedgerAggregates {
  id: string;
  /** @deprecated Use `coordinator_ids`. */
  coordinator_id: string;
  work_order_id: string | null;
  current_stage: ProjectStage;
  is_completed: boolean;
  created_at: string;
  started_at: string;
  completed_at: string | null;
  client_name: string | null;
  client_phone: string | null;
  address: string | null;
  plant_capacity: string | null;
  plant_capacity_kw: number | null;
  total_cost: number | null;
  advance_amount: number | null;
  /** Every coordinator of the sale, first first ("Ravi, Abhijith"). */
  coordinator_name: string | null;
  milestones_done: number;
  milestones_total: number;
  consumer_number: string | null;
  kseb_section: string | null;
  financing_type: FinancingType | null;
  loan_bank_name: string | null;
  /** Commissioned, not cancelled or refunded, and the contract is not fully collected. */
  payment_pending: boolean | null;
  feasibility_date: string | null;
  /** @deprecated KSEB never renews a feasibility: 1 when a date is set. */
  feasibility_periods: number | null;
  /** @deprecated Always 0 when a date is set — there are no renewals. */
  feasibility_renewals: number | null;
  /** The deadline: feasibility date + 30 days. */
  feasibility_valid_until: string | null;
  /**
   * Days to the deadline for a live project (negative once it has passed);
   * null once commissioned, cancelled or refunded.
   */
  feasibility_days_left: number | null;
  /** @deprecated Always 0 — nothing is borne without renewals. */
  feasibility_extension_cost: number | null;
  /**
   * @deprecated The caller's visible incentives, summed — use `incentive_total`.
   * Kept in the view for the build before 2026-10-22.
   */
  coordinator_incentive: number | null;
  /** @deprecated See `coordinator_incentive`. */
  incentive_paid_on: string | null;
  /** Everyone on the sale, in order — what the coordinator filter matches. */
  coordinator_ids: string[];
  coordinator_names: string[];
  plan_type: PlanType;
  cancellation: ProjectCancellation | null;
  cancelled_on: string | null;
  cancellation_remarks: string | null;
  /**
   * Σ the incentives the caller may see (office: everyone's on the sale; a
   * coordinator: their own). Null when none is set.
   */
  incentive_total: number | null;
  /** Σ the instalments paid against those incentives. */
  incentive_paid: number;
  /** The part of `incentive_total` not yet paid (agreed − paid, per person). */
  incentive_unpaid: number;
  /** How many people have an incentive set (visible to the caller). */
  incentive_count: number;
  /** People whose instalments have not yet reached their agreed amount. */
  incentive_unpaid_count: number;
  incentive_unpaid_coordinator_ids: string[];
  incentive_paid_coordinator_ids: string[];
  // 2026-12-17
  /** When the project entered its current stage. */
  stage_entered_at: string;
  /** Whole IST days in the current stage; null once commissioned, cancelled or refunded. */
  days_in_stage: number | null;
  panel_brand: string | null;
  inverter_brand: string | null;
  documents_handed_over_on: string | null;
  /**
   * Commissioned, live, fully paid — and the invoices and certificates not handed
   * over yet, neither on a recorded day nor before the app tracked handovers.
   */
  documents_pending: boolean | null;
  /** A live project past its feasibility deadline. */
  feasibility_expired: boolean | null;
  /** Handed over before the app tracked handovers (no day, nobody). */
  documents_handed_over_before_tracking: boolean | null;
}

export interface ProjectMilestone {
  id: string;
  project_id: string;
  stage: ProjectStage;
  sort_order: number;
  status: MilestoneStatus;
  notes: string | null;
  completed_at: string | null;
  /** The day it was really done (IST, YYYY-MM-DD); null when open or never recorded. */
  completed_on?: string | null;
  /** When it was last changed by a signed-in person; null until then. */
  updated_at?: string | null;
  updated_by?: string | null;
  /** Who changed it, as far as the viewer may read profiles (a coordinator reads only partners'). */
  updated_by_name?: string | null;
}

/** One entry in a user's notification inbox. */
export interface AppNotification {
  id: string;
  recipient_id: string;
  type: string;
  title: string;
  body: string | null;
  /** In-app path, always starting with "/". */
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export interface SpvStringReading {
  string: number;
  voltage: string;
  ampere: string;
}

export interface MpptReading {
  mppt: number;
  in_volt: string;
  out_volt: string;
  in_ampere: string;
  out_ampere: string;
}

export interface ServiceTicket {
  id: string;
  /** The BSS project the ticket is for (never set together with `service_plant_id`). */
  project_id: string | null;
  /** The service-only plant the ticket is for. */
  service_plant_id: string | null;
  ticket_no: string | null;
  ticket_type: TicketType;
  status: TicketStatus;
  assigned_to: string | null;
  scheduled_date: string | null;
  service_date: string | null;

  sys_capacity: string | null;
  sys_loading_capacity: string | null;
  sys_make: string | null;
  sys_model: string | null;
  sys_serial_no: string | null;

  bat_capacity_ah: string | null;
  bat_make: string | null;
  bat_model: string | null;
  bat_qty: number | null;
  bat_bank_nos: number | null;

  spv_module_capacity: string | null;
  spv_make: string | null;
  spv_voc: string | null;
  spv_total_nos: number | null;
  spv_total_watts: number | null;
  spv_no_of_strings: number | null;

  spv_string_readings: SpvStringReading[];
  mppt_readings: MpptReading[];
  battery_voltage: string | null;
  charging_current: string | null;
  battery_water_level: string | null;

  nature_of_complaint: string | null;
  defects_found: string | null;
  action_taken: string | null;

  service_charge: number | null;
  cost_of_spares: number | null;
  amc_charge: number | null;
  total: number | null;

  created_by: string | null;
  created_at: string;
  updated_at: string;
  /** When it was completed or cancelled (stamped by the database); null while open. */
  closed_at: string | null;

  /** A coordinator's request (lib/domain/ticket-approval.ts); missing reads as approved. */
  approval?: TicketApproval;
  /** When it was approved or rejected; null while it waits, or when it never needed it. */
  approval_at?: string | null;
  rejection_reason?: string | null;

  // Joined, from service_tickets_list (see ticketsRepository.byId): whoever
  // may read the ticket gets its client and engineer, supervisors included.
  project?:
    | {
        id: string;
        work_order?: Pick<WorkOrder, "client_name" | "address" | "client_phone"> | null;
      }
    | null;
  assignee?: Pick<Profile, "id" | "full_name"> | null;
  site?: TicketSite | null;
}
