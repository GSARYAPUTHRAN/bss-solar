import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { clientAs, serviceClient, signedInAs, USERS, type Db } from "./helpers";
import { createAccounts, createFixtures, must, uniqueTag } from "./fixtures";

/**
 * A supervisor may hold a service ticket (migration 20261224120000): the
 * desk's engineer list offers supervisors too, and one sent on a job works it.
 *   - guard_service_ticket(): a ticket may be assigned to someone who HOLDS the
 *     service engineer or the supervisor role, whatever they work in; anyone
 *     else is still refused (23514);
 *   - the supervisor it is assigned to moves it through the field steps (they
 *     manage tickets, so the desk's rules apply) and finds it by assignee;
 *   - profiles_select_engineers: the desk and coordinators read the profile of
 *     a supervisor-only member, so the pickers and the assignee's name work;
 *   - guard_profile_role(): someone with open tickets keeps Service Engineer
 *     or Supervisor (either may go while the other stays).
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const people = createAccounts(svc);
const RUN = uniqueTag();
const TAG = `Supervisor assignable ${RUN}`;

const RAHUL = USERS.rahul.id;
const SUPERVISOR = USERS.supervisor.id;

let project: { workOrderId: string; projectId: string };
/** A second supervisor, who is not an engineer. */
let sobha: { id: string; email: string; password: string; fullName: string };
let sobhaDb: Db;

beforeAll(async () => {
  project = await fx.approvedProject({ workOrder: { client_name: `Sup Assign ${RUN}` } });
  sobha = await people.account("supervisor");
  sobhaDb = await clientAs(sobha.email, sobha.password);
});

afterAll(async () => {
  await svc.from("service_tickets").delete().like("nature_of_complaint", `${TAG}%`);
  await fx.cleanup();
  await people.cleanup();
});

async function raise(by: Db, assignedTo: string, note: string) {
  return by
    .from("service_tickets")
    .insert({
      project_id: project.projectId,
      ticket_type: "adhoc",
      status: "scheduled",
      scheduled_date: "2026-12-30",
      assigned_to: assignedTo,
      nature_of_complaint: `${TAG}: ${note}`,
    })
    .select("id, assigned_to")
    .single();
}

describe("assigning a ticket to a supervisor", () => {
  it("is allowed for the desk and the office, a supervisor-only member included", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    const admin = await signedInAs(USERS.admin);
    const toSobha = must(await raise(supervisor, sobha.id, "desk to Sobha"), "desk raise");
    expect(toSobha.assigned_to).toBe(sobha.id);
    const toSelf = must(await raise(supervisor, SUPERVISOR, "desk to self"), "self raise");
    expect(toSelf.assigned_to).toBe(SUPERVISOR);
    const byOffice = must(await raise(admin, sobha.id, "office to Sobha"), "office raise");
    expect(byOffice.assigned_to).toBe(sobha.id);

    // Reassigning to one works the same.
    const moved = must(
      await admin.from("service_tickets").update({ assigned_to: SUPERVISOR }).eq("id", byOffice.id).select("assigned_to"),
      "reassign",
    );
    expect(moved).toEqual([{ assigned_to: SUPERVISOR }]);
  });

  it("is still refused for someone who holds neither role", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    const toCoordinator = await raise(supervisor, RAHUL, "to a coordinator");
    expect(toCoordinator.error?.code).toBe("23514");
    expect(toCoordinator.error?.message).toBe(
      "A service ticket can only be assigned to a service engineer or a supervisor",
    );
    const toAdmin = await raise(supervisor, USERS.admin.id, "to an admin");
    expect(toAdmin.error?.code).toBe("23514");
  });

  it("shows the supervisor's name to the desk and to the client's coordinator", async () => {
    const id = must(await raise(await signedInAs(USERS.supervisor), sobha.id, "named"), "raise").id;
    for (const user of [USERS.supervisor, USERS.rahul, USERS.admin]) {
      const db = await signedInAs(user);
      const row = must(
        await db.from("service_tickets_list").select("assignee_name").eq("id", id).single(),
        "list row",
      );
      expect(row.assignee_name, user.email).toBe(sobha.fullName);
      // The pickers and the assignee check read the profile itself.
      const profile = must(await db.from("profiles").select("id, full_name").eq("id", sobha.id), "profile");
      expect(profile, user.email).toEqual([{ id: sobha.id, full_name: sobha.fullName }]);
    }
  });
});

describe("a supervisor sent on a job", () => {
  it("finds it among the tickets assigned to them and works it to completed", async () => {
    const id = must(await raise(await signedInAs(USERS.admin), sobha.id, "Sobha works it"), "raise").id;

    const mine = must(
      await sobhaDb.from("service_tickets_list").select("id").eq("assigned_to", sobha.id),
      "mine",
    );
    expect(mine.map((t) => t.id)).toContain(id);

    must(
      await sobhaDb.from("service_tickets").update({ status: "in_progress" }).eq("id", id).select("id"),
      "start",
    );
    const done = must(
      await sobhaDb
        .from("service_tickets")
        .update({ status: "completed" })
        .eq("id", id)
        .select("status, service_date, closed_at")
        .single(),
      "complete",
    );
    expect(done.status).toBe("completed");
    expect(done.service_date).not.toBeNull();
    expect(done.closed_at).not.toBeNull();
  });
});

describe("taking roles from a supervisor with open tickets", () => {
  it("refuses taking Supervisor from a supervisor-only member until the tickets are handed over", async () => {
    const member = await people.account(["coordinator", "supervisor"]);
    const id = must(await raise(await signedInAs(USERS.admin), member.id, "role guard"), "raise").id;
    const admin = await signedInAs(USERS.admin);

    const refused = await admin
      .from("profiles")
      .update({ roles: ["coordinator"] })
      .eq("id", member.id)
      .select("id");
    expect(refused.error?.code).toBe("23514");
    expect(refused.error?.message).toBe(
      "This member still holds open service tickets — reassign them, or keep Service Engineer or Supervisor",
    );

    // Swapping Supervisor for Service Engineer keeps a role that may hold them.
    must(
      await admin.from("profiles").update({ roles: ["coordinator", "service_engineer"] }).eq("id", member.id).select("id"),
      "swap",
    );

    // Handed over: the roles may go.
    must(
      await admin.from("service_tickets").update({ assigned_to: USERS.anil.id }).eq("id", id).select("id"),
      "hand over",
    );
    must(
      await admin.from("profiles").update({ roles: ["coordinator"] }).eq("id", member.id).select("id"),
      "after hand over",
    );
  });
});
