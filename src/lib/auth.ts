import { cache } from "react";
import { redirect } from "next/navigation";
import { homeForRole } from "@/config/navigation";
import {
  DELETE_ROLES,
  OFFICE_ROLES,
  TICKET_MANAGER_ROLES,
  TICKET_RAISER_ROLES,
  TICKET_ROLES,
  WORK_ORDER_ROLES,
} from "@/lib/domain/role";
import { createClient } from "@/lib/supabase/server";
import type { Profile, UserRole } from "./types";

/**
 * Resolve the current user's profile. Wrapped in React.cache so the layout and
 * page in a single request share one `auth.getUser()` + profiles read instead
 * of duplicating both round-trips.
 */
export const getProfile = cache(async (): Promise<Profile | null> => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data } = await supabase
    .from("profiles")
    .select("id, full_name, phone, role, created_at")
    .eq("id", user.id)
    .single();

  return (data as Profile) ?? null;
});

export async function requireProfile(): Promise<Profile> {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  return profile;
}

/**
 * Office staff or above. The SuperAdmin holds every admin capability, so it must
 * never be excluded from an admin-gated surface (see lib/domain/role.ts).
 */
export async function requireAdmin(): Promise<Profile> {
  return requireRole(...OFFICE_ROLES);
}

/**
 * The single account at the top of the hierarchy. No delete uses it any more —
 * deletes ask `requireDeleter` — but it stays for anything that is the Super
 * Admin's alone.
 */
export async function requireSuperAdmin(): Promise<Profile> {
  return requireRole("superadmin");
}

/**
 * Whoever may delete: DELETE_ROLES (lib/domain/role.ts), whose database twin is
 * `can_delete()`. Every delete action uses this guard, so the role list is the
 * one switch.
 */
export async function requireDeleter(): Promise<Profile> {
  return requireRole(...DELETE_ROLES);
}

/** The sales pipeline (/work-orders, /projects): coordinators + office. */
export async function requireWorkOrderRole(): Promise<Profile> {
  return requireRole(...WORK_ORDER_ROLES);
}

/**
 * The service-ticket module: engineers (their own tickets), coordinators (their
 * clients'), supervisors and the office (every ticket).
 */
export async function requireTicketRole(): Promise<Profile> {
  return requireRole(...TICKET_ROLES);
}

/**
 * Running the ticket module — editing the service sheet, assigning, scheduling,
 * the services report: the office and supervisors (TICKET_MANAGER_ROLES).
 */
export async function requireTicketManager(): Promise<Profile> {
  return requireRole(...TICKET_MANAGER_ROLES);
}

/** Raising a ticket: the managers, and coordinators for their own clients. */
export async function requireTicketRaiser(): Promise<Profile> {
  return requireRole(...TICKET_RAISER_ROLES);
}

/**
 * Ensure the current user is authenticated and holds one of the given roles,
 * otherwise redirect. Returns the profile for convenience.
 */
export async function requireRole(...roles: UserRole[]): Promise<Profile> {
  const profile = await requireProfile();
  if (!roles.includes(profile.role)) redirect(homeForRole(profile.role));
  return profile;
}
