import { createClient } from "@/lib/supabase/server";
import {
  rangeFor,
  sanitizeSearch,
  type PageParams,
  type PageResult,
} from "@/lib/pagination";
import {
  OFFICE_ROLES,
  TICKET_ASSIGNEE_ROLES,
  WORK_ORDER_OWNER_ROLES,
  holdsRole,
  type TicketAssignee,
} from "@/lib/domain/role";
import { ACTIVE_TICKET_STATUSES } from "@/lib/domain/ticket-workflow";
import type { DirectoryAccount } from "@/lib/domain/coordinator-match";
import type { OwnedWork } from "@/lib/domain/team";
import { PROFILE_COLUMNS, type Profile, type UserRole } from "@/lib/types";

/** A member as a picker/filter option. */
export type Coordinator = Pick<Profile, "id" | "full_name">;
export type { TicketAssignee };
/** An account that can own or share a sale — what the coordinator pickers list. */
export type DirectoryCoordinator = Coordinator & { role: UserRole };

const PROFILE_SORT_COLUMNS = new Set(["full_name", "created_at"]);

export const profilesRepository = {
  async list(): Promise<Profile[]> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("profiles")
      .select(PROFILE_COLUMNS)
      .order("created_at", { ascending: true });
    return data ?? [];
  },

  /**
   * Members who can own a work order — backs every "coordinator" picker and
   * filter: everyone who HOLDS a role that can own one, whatever role they are
   * working in now (a coordinator who is out as an engineer still owns their
   * sales). Someone who holds only field-service roles is excluded (the DB
   * rejects them as owners too).
   */
  async coordinators(): Promise<Coordinator[]> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("profiles")
      .select("id, full_name")
      .overlaps("roles", WORK_ORDER_OWNER_ROLES)
      .order("full_name", { ascending: true });
    return (data as Coordinator[]) ?? [];
  },

  /**
   * Accounts that can own or share a sale, for the partner picker and the
   * office's coordinator filter (`coordinator_directory()`): names and roles
   * only, readable by coordinators too — unlike `profiles`, which a coordinator
   * can read only for themself and their partners. Engineers get nothing.
   */
  async coordinatorDirectory(): Promise<DirectoryCoordinator[]> {
    const supabase = await createClient();
    const { data } = await supabase.rpc("coordinator_directory");
    return (data ?? []).map((row) => ({
      id: row.id,
      full_name: row.full_name,
      role: row.role,
    }));
  },

  /**
   * Every account with its login e-mail — the Team page's edit dialog shows it,
   * and an edit checks names and e-mails against it before writing. Reads
   * `account_directory()`, which the database restricts to the office: the
   * signed-in admin's own session is enough, no service-role key. Read failures
   * are reported rather than swallowed, so a duplicate check can fail closed.
   */
  async accounts(): Promise<{ accounts: DirectoryAccount[]; error: string | null }> {
    const supabase = await createClient();
    const reply = await supabase.rpc("account_directory").then(
      (r) => r,
      () => null,
    );
    if (!reply || reply.error) {
      return { accounts: [], error: reply?.error.message ?? "The request did not complete" };
    }
    return {
      accounts: (reply.data ?? []).map((a) => ({
        id: a.id,
        fullName: a.full_name,
        email: a.email ?? null,
        role: a.role,
      })),
      error: null,
    };
  },

  /**
   * Members a service ticket may be assigned to: everyone who HOLDS the
   * service engineer or the supervisor role, even while working in another
   * (the database's assignee check reads the roles held too). Each once; a
   * supervisor who is not also an engineer is marked, for the pickers' label.
   */
  async ticketAssignees(): Promise<TicketAssignee[]> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("profiles")
      .select("id, full_name, roles")
      .overlaps("roles", TICKET_ASSIGNEE_ROLES)
      .order("full_name", { ascending: true });
    return ((data ?? []) as Pick<Profile, "id" | "full_name" | "roles">[]).map((p) => ({
      id: p.id,
      full_name: p.full_name,
      supervisor: !holdsRole(p.roles, "service_engineer"),
    }));
  },

  /**
   * Write a member's roles held — and, when creating them, their phone — with
   * the signed-in admin's OWN session, so the database's guard
   * (`guard_profile_role`) rules on it exactly as it would on any other write:
   * who may change whose roles, the Super Admin seat, and what a member with
   * sales or open tickets must keep. The guard also moves the role they work
   * in when it is taken away (the first role left, coordinator before
   * supervisor before service engineer). A write that reaches no row (gone, or
   * not this session's to change) is an error, never a silent success.
   */
  async updateMember(
    id: string,
    patch: { roles?: UserRole[]; phone?: string | null },
  ): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("profiles")
      .update(patch)
      .eq("id", id)
      .select("id");
    if (error) return { error: error.message };
    if (!data || data.length === 0) return { error: "That team member no longer exists." };
    return { error: null };
  },

  /**
   * Work in another role the signed-in person holds (`switch_role()`). The
   * database refuses a role they do not hold — including one the office took
   * away a moment before — with 42501.
   */
  async switchRole(role: UserRole): Promise<{ error: string | null; notHeld: boolean }> {
    const supabase = await createClient();
    const { error } = await supabase.rpc("switch_role", { p_role: role });
    if (!error) return { error: null, notHeld: false };
    return { error: error.message, notHeld: error.code === "42501" };
  },

  /** Server-side paginated/filtered/sorted page of team members. */
  async page(params: PageParams): Promise<PageResult<Profile>> {
    const supabase = await createClient();
    const [from, to] = rangeFor(params.page, params.pageSize);

    let query = supabase.from("profiles").select(PROFILE_COLUMNS, { count: "exact" });

    const q = sanitizeSearch(params.q);
    if (q) {
      const like = `%${q}%`;
      query = query.or(`full_name.ilike.${like},phone.ilike.${like}`);
    }
    // The role filter lists everyone who HOLDS the role, whichever they work in.
    if (params.filters.role) {
      query = query.contains("roles", [params.filters.role as UserRole]);
    }

    const sortCol = PROFILE_SORT_COLUMNS.has(params.sort ?? "")
      ? (params.sort as "full_name")
      : "full_name";
    // `id` breaks ties: accounts created together (one script, one import) share
    // a created_at, and an unordered tie can repeat or skip rows across pages.
    query = query
      .order(sortCol, { ascending: params.dir !== "desc" })
      .order("id", { ascending: true })
      .range(from, to);

    const { data, count } = await query;
    return {
      rows: data ?? [],
      total: count ?? 0,
      page: params.page,
      pageSize: params.pageSize,
    };
  },

  /**
   * Number of accounts with org-wide admin rights — `admin` *and* `superadmin`,
   * since the SuperAdmin is a strict superset — counted by the roles HELD.
   * Used to prevent locking out the last administrator.
   */
  async adminCount(): Promise<number> {
    const supabase = await createClient();
    const { count } = await supabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .overlaps("roles", OFFICE_ROLES);
    return count ?? 0;
  },

  /**
   * Work attached to a member: the sales they log or share. A sale's
   * coordinators live in `work_order_coordinators` (`on delete restrict`), so
   * deleting a member who is on one would fail — and GoTrue reports that only as
   * an opaque "Database error deleting user". Counting memberships (not just
   * `work_orders.coordinator_id`, the first coordinator) also catches a partner
   * who shares a sale someone else logged.
   * `service_tickets.assigned_to` is `on delete set null`, so deleting an
   * engineer would instead silently orphan their open tickets.
   * Counting first lets the caller refuse with something the office can act on
   * (see lib/domain/team.ts). Runs as the office, which reads every membership.
   */
  async ownedWorkCount(id: string): Promise<OwnedWork> {
    const supabase = await createClient();
    const [workOrders, projects, activeTickets] = await Promise.all([
      supabase
        .from("work_order_coordinators")
        .select("work_order_id", { count: "exact", head: true })
        .eq("coordinator_id", id),
      supabase
        .from("projects_list")
        .select("id", { count: "exact", head: true })
        .contains("coordinator_ids", [id]),
      supabase
        .from("service_tickets")
        .select("id", { count: "exact", head: true })
        .eq("assigned_to", id)
        .in("status", ACTIVE_TICKET_STATUSES),
    ]);
    return {
      workOrders: workOrders.count ?? 0,
      projects: projects.count ?? 0,
      activeTickets: activeTickets.count ?? 0,
    };
  },

  async byId(id: string): Promise<Profile | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("profiles")
      .select(PROFILE_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    return data ?? null;
  },
};
