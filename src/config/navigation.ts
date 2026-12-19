import {
  isOfficeRole,
  isServiceEngineerRole,
  isSupervisorRole,
} from "@/lib/domain/role";
import { SERVICE_PLANTS_PATH, SERVICE_PLANTS_TITLE } from "@/lib/domain/service-plant";
import type { UserRole } from "@/lib/types";

/** Icon keys are resolved to components client-side (see nav-icons.tsx). */
export type NavIcon =
  | "dashboard"
  | "reports"
  | "collections"
  | "work-orders"
  | "projects"
  | "tickets"
  | "plants"
  | "team"
  | "onboarding"
  | "audit";

export interface ModuleNav {
  href: string;
  label: string;
  icon: NavIcon;
  roles: UserRole[];
}

/**
 * Registry of feature modules surfaced in the navigation.
 *
 * Plug-and-play: registering a new module is a single entry here plus its
 * route folder under `app/(app)/<segment>`. Role-based visibility, sidebar,
 * and mobile nav all derive from this list.
 */
export const MODULES: ModuleNav[] = [
  {
    href: "/",
    label: "Dashboard",
    icon: "dashboard",
    roles: ["admin"],
  },
  {
    // Monthly management report + services summary. Office only.
    href: "/reports",
    label: "Reports",
    icon: "reports",
    roles: ["admin"],
  },
  {
    // The collection desk: every live sale that still owes money. Office only
    // (requireAdmin on the page, is_admin() on the follow-ups).
    href: "/collections",
    label: "Collections",
    icon: "collections",
    roles: ["admin"],
  },
  {
    href: "/work-orders",
    label: "Work Orders",
    icon: "work-orders",
    roles: ["admin", "coordinator"],
  },
  {
    href: "/projects",
    label: "Projects",
    icon: "projects",
    roles: ["admin", "coordinator"],
  },
  {
    href: "/tickets",
    label: "Service Tickets",
    icon: "tickets",
    // Engineers see only the tickets assigned to them (RLS + engineer_tickets()),
    // coordinators their clients' tickets, supervisors every ticket.
    roles: ["admin", "coordinator", "service_engineer", "supervisor"],
  },
  {
    // The supervisor's way into the services report. The office reaches it
    // through Reports (its "Services" tab), so this entry is theirs alone.
    href: "/reports/services",
    label: "Service report",
    icon: "reports",
    roles: ["supervisor"],
  },
  {
    // The plants BSS services but did not install. The office reaches them
    // from a tab on Projects; supervisors, who have no Projects, from here.
    href: SERVICE_PLANTS_PATH,
    label: SERVICE_PLANTS_TITLE,
    icon: "plants",
    roles: ["supervisor"],
  },
  {
    href: "/team",
    label: "Team",
    icon: "team",
    roles: ["admin"],
  },
  {
    // Who changed what, and when. The Super Admin only (requireSuperAdmin on the
    // page, the export and the report; RLS on audit_log). Admins do not even
    // see the entry: navForRole gives the Super Admin the admin entries plus
    // this one.
    href: "/audit",
    label: "Audit log",
    icon: "audit",
    roles: ["superadmin"],
  },
  {
    href: "/onboarding",
    label: "Onboarding",
    icon: "onboarding",
    roles: ["admin"],
  },
];

export function navForRole(role: UserRole): ModuleNav[] {
  // Each module lists the *minimum* roles it needs. The SuperAdmin is a strict
  // superset of admin, so it inherits every admin module without every entry
  // above having to repeat it.
  const effective: UserRole[] = isOfficeRole(role) ? [role, "admin"] : [role];
  return MODULES.filter((module) =>
    module.roles.some((r) => effective.includes(r)),
  );
}

/** Default landing route after sign-in. */
export function homeForRole(role: UserRole): string {
  if (isOfficeRole(role)) return "/";
  if (isServiceEngineerRole(role) || isSupervisorRole(role)) return "/tickets";
  return "/work-orders";
}
