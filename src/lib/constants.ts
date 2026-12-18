import type { ProjectStage, TicketType } from "./types";
import { MILESTONE_STATUS, TICKET_STATUS, statusLabels } from "./domain/status";

/**
 * The steps of a solar plant, in order (a custom plan has only the last, its
 * Handover). Mirrors `seed_project_milestones()`. The site survey now lives on
 * the work order (`site_survey_on`) and the KSEB feasibility is a date on the
 * sale, so neither is a step; the old combined "KSEB Inspection &
 * Bi-directional Meter" step is two: Meter Installation (a coordinator of the
 * sale may update it) and KSEB Inspection (`kseb_inspection_meter`, kept as the
 * stored name).
 */
export const PROJECT_STAGES: { value: ProjectStage; label: string }[] = [
  {
    value: "kseb_portal_registration",
    label: "KSEB Portal Registration / PM Surya Ghar",
  },
  { value: "material_dispatch", label: "Material Dispatch (Panels & Structure)" },
  { value: "structure_fabrication", label: "Structure Fabrication" },
  { value: "panel_installation", label: "Panel Installation" },
  { value: "wcr_submitted", label: "WCR Submitted to KSEB" },
  { value: "meter_installation", label: "Meter Installation" },
  { value: "kseb_inspection_meter", label: "KSEB Inspection" },
  { value: "plant_commissioning", label: "Plant Commissioning" },
];

/**
 * Steps that were removed (2026-12-20) but whose values stay in the database
 * enum: rows from a restored deletion-log snapshot, or read in the minutes
 * between the migration and this build, may still carry them. They count as
 * the first step.
 */
export const RETIRED_STAGES = [
  "site_feasibility_survey",
  "kseb_feasibility_clearance",
] as const satisfies readonly ProjectStage[];

export const STAGE_LABELS: Record<ProjectStage, string> = {
  ...(Object.fromEntries(PROJECT_STAGES.map((s) => [s.value, s.label])) as Record<
    ProjectStage,
    string
  >),
  site_feasibility_survey: "Site Feasibility Survey",
  kseb_feasibility_clearance: "KSEB Feasibility Clearance",
};

export const STAGE_ORDER: ProjectStage[] = PROJECT_STAGES.map((s) => s.value);

/** Where a stored stage is shown: a retired step is the first one. */
export function currentStageOf(stage: ProjectStage): ProjectStage {
  return (RETIRED_STAGES as readonly string[]).includes(stage)
    ? STAGE_ORDER[0]
    : stage;
}

// Status labels are derived from the status registry (single source of truth).
export const MILESTONE_STATUS_LABELS = statusLabels(MILESTONE_STATUS);
export const TICKET_STATUS_LABELS = statusLabels(TICKET_STATUS);

export const TICKET_TYPE_LABELS: Record<TicketType, string> = {
  routine_6m: "Routine (6-Month Check)",
  adhoc: "Ad-hoc Issue",
};

export const COMMON_CAPACITIES = ["1kW", "2kW", "3kW", "5kW", "8kW", "10kW"];

/** Minimum staff-account password length (also enforce in Supabase Auth). */
export const MIN_PASSWORD_LENGTH = 12;

/** Login throttle: max attempts per IP+email within the window. */
export const LOGIN_RATE_LIMIT = { max: 5, windowMs: 15 * 60 * 1000 };

/**
 * Upper bound on rows a list query returns to the interactive client tables.
 * Keeps payload/memory bounded; the newest rows are always included. Raise this
 * (or move to true server-side pagination) if a single list ever exceeds it.
 */
export const LIST_QUERY_LIMIT = 1000;

/**
 * The most projects the Project Tracker's board is given, read a page at a
 * time past PostgREST's 1000 rows a request: every one today (~1,150), with
 * room to grow, so a list that grows without bound cannot swamp a phone. The
 * board says when it stops there.
 */
export const BOARD_LIMIT = 5000;

/**
 * Shown when a server action call itself fails (offline, dropped mobile
 * connection, a deploy in between) — as opposed to an error the action returns.
 */
export const SERVER_UNREACHABLE_MESSAGE =
  "Couldn't reach the server — check your connection and try again.";

/** Rows shown in the dashboard's "recent activity" tables. */
export const DASHBOARD_RECENT = 25;

export const COMPANY = {
  name: "BSS Solar",
  fullName: "BSS Solar Solutions",
  tagline: "Empanelled Solar Implementation Agency",
  // Official details (as printed on the physical BSS service form)
  org: "BHARAT SEVAK SAMAJ",
  subtitle: "National Development Agency, Promoted by Govt. of India",
  line1:
    "A channel partner of Ministry of New and Renewable Energy, Government of India",
  line2: "Empanelled agency of ANERT, Government of Kerala",
  officeLabel: "Central Program Office",
  address:
    "BSS Solar, Brahmins Colony, Kowdiar P.O., Thiruvananthapuram - 695003, Kerala, India",
  phone: "0471-2439322, 9048001332, 7736999199",
  website: "www.bsssolar.com",
  email: "bsssolarkerala@gmail.com",
};
