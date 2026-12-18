import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  anonClient,
  rolledBack,
  serviceClient,
  signedInAs,
  USERS,
  type Db,
  type SeedUser,
} from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";
import type { TablesInsert } from "@/lib/supabase/database.types";

/**
 * Plants BSS services but did not install (migration 20261218120100):
 *   - service_plants: the office and supervisors read, record and edit them;
 *     can_delete() deletes one with no tickets (logged, and put back with the
 *     line DEPLOY.md documents); engineers, coordinators and anyone signed out
 *     never reach the table;
 *   - a name plus a consumer number or a phone; one plant per consumer number
 *     however it is typed; never the consumer number of a live BSS project;
 *     a map link is https only (on sales too);
 *   - a ticket is for a BSS project or a plant, never both; only the desk
 *     raises one for a plant or moves a ticket to another site;
 *   - equipment_brands() knows the plants' brands, equipment_brand_stats()
 *     stays BSS projects only;
 *   - fill_site_equipment(): the desk and the ticket's engineer record a
 *     missing brand on the ticket's site, never overwriting one.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

/** Seeded service-only plants (supabase/seed.sql). */
const PLANT_BABU = "40000000-0000-0000-0000-000000000001";
const PLANT_RAFI = "40000000-0000-0000-0000-000000000002";
/** Seeded project P1 — Anand Kumar (Rahul), consumer no. 1156789012345, live. */
const ANAND_PROJECT = "20000000-0000-0000-0000-000000000001";
const ANAND_CONSUMER = "1156789012345";

const OFFICE: readonly SeedUser[] = [USERS.admin, USERS.superadmin];
const DESK: readonly SeedUser[] = [...OFFICE, USERS.supervisor];
const OUTSIDERS: readonly SeedUser[] = [USERS.rahul, USERS.arun, USERS.anil, USERS.faisal];

let watermark = 0;

beforeAll(async () => {
  const last = must(
    await svc.from("deleted_records").select("id").order("id", { ascending: false }).limit(1),
    "log watermark",
  );
  watermark = last[0]?.id ?? 0;
});

afterAll(async () => {
  await fx.cleanup();
  await svc.from("service_plants").delete().like("client_name", `%${RUN}%`);
  await svc.from("deleted_records").delete().gt("id", watermark);
});

/** A plant row as the desk would type it, unique to this run. */
function plantValues(
  label: string,
  values: Partial<TablesInsert<"service_plants">> = {},
): TablesInsert<"service_plants"> {
  return {
    client_name: `Plant ${label} ${RUN}`,
    client_phone: "+91 90000 22222",
    address: "Kowdiar, Thiruvananthapuram",
    ...values,
  };
}

async function plantRow(id: string) {
  return must(
    await svc.from("service_plants").select("*").eq("id", id).single(),
    "plant",
  );
}

describe("who reaches service_plants", () => {
  it("the office and supervisors read every plant, the seeded ones included", async () => {
    const all = must(await svc.from("service_plants").select("id"), "plants").map((p) => p.id);
    expect(all).toEqual(expect.arrayContaining([PLANT_BABU, PLANT_RAFI]));
    for (const user of DESK) {
      const client = await signedInAs(user);
      const rows = must(await client.from("service_plants").select("id"), user.email);
      expect(rows.map((r) => r.id).sort(), user.email).toEqual([...all].sort());
    }
  });

  it("the office and supervisors record and edit a plant, stamped with who recorded it", async () => {
    for (const user of DESK) {
      const client = await signedInAs(user);
      const created = must(
        await client
          .from("service_plants")
          .insert(
            plantValues(`Desk ${user.email}`, {
              // Forged: the session decides who recorded it, and when.
              created_by: USERS.rahul.id,
              created_at: "2020-01-01T00:00:00Z",
            }),
          )
          .select("id, created_by, created_at")
          .single(),
        `${user.email} records a plant`,
      );
      fx.trackPlant(created.id);
      expect(created.created_by, user.email).toBe(user.id);
      expect(Date.parse(created.created_at)).toBeGreaterThan(Date.parse("2020-01-02"));

      const edited = must(
        await client
          .from("service_plants")
          .update({
            notes: "Ladder at the back",
            created_by: USERS.arun.id,
            created_at: "2021-01-01T00:00:00Z",
          })
          .eq("id", created.id)
          .select("notes, created_by, created_at"),
        `${user.email} edits it`,
      );
      expect(edited).toEqual([
        { notes: "Ladder at the back", created_by: user.id, created_at: created.created_at },
      ]);

      // Not to nobody either.
      const cleared = must(
        await client
          .from("service_plants")
          .update({ created_by: null })
          .eq("id", created.id)
          .select("created_by"),
        `${user.email} clears who recorded it`,
      );
      expect(cleared).toEqual([{ created_by: user.id }]);
    }
  });

  it("forgets who recorded a plant only when that member's account is deleted", async () => {
    await rolledBack(async (db) => {
      const member = randomUUID();
      await db.query(
        `insert into auth.users
           (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
         values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated',
                 'authenticated', $2, $3::jsonb, now(), now())`,
        [member, `plant-${member.slice(0, 8)}@bsssolar.test`, JSON.stringify({ full_name: "Plant Desk" })],
      );
      await db.query(
        "update public.profiles set role = 'supervisor', roles = '{supervisor}' where id = $1",
        [member],
      );
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: member, role: "authenticated" }),
      ]);
      await db.query("set local role authenticated");
      const plant = (
        await db.query(
          "insert into public.service_plants (client_name, client_phone) values ($1, '9847000123') returning id, created_by",
          [`Recorded by a leaver ${RUN}`],
        )
      ).rows[0];
      expect(plant.created_by).toBe(member);
      await db.query("reset role");
      await db.query("select set_config('request.jwt.claims', '', true)");

      await db.query("delete from auth.users where id = $1", [member]);
      const after = await db.query("select created_by from public.service_plants where id = $1", [
        plant.id,
      ]);
      expect(after.rows[0].created_by).toBeNull();
    });
  });

  it("engineers, coordinators and a coordinator who is also an engineer never reach the table", async () => {
    const plantId = await fx.plant(plantValues("Outsiders"));
    for (const user of OUTSIDERS) {
      const client = await signedInAs(user);
      expect(must(await client.from("service_plants").select("id"), user.email)).toEqual([]);

      const insert = await client.from("service_plants").insert(plantValues(`By ${user.email}`));
      expect(insert.error?.code, user.email).toBe("42501");
      // A live BSS client's number is refused in the same words: trying one
      // says nothing of whether it is a BSS client (the guard runs before
      // the insert policy, so it answers first).
      const probe = await client
        .from("service_plants")
        .insert(plantValues(`Probe ${user.email}`, { consumer_number: ANAND_CONSUMER }));
      expect(probe.error?.code, user.email).toBe("42501");
      expect(probe.error?.message, user.email).toBe(insert.error?.message);
      expect(probe.error?.message ?? "", user.email).not.toMatch(/BSS project/);

      const update = must(
        await client.from("service_plants").update({ notes: "x" }).eq("id", plantId).select("id"),
        `${user.email} update`,
      );
      expect(update, user.email).toEqual([]);
      const removed = must(
        await client.from("service_plants").delete().eq("id", plantId).select("id"),
        `${user.email} delete`,
      );
      expect(removed, user.email).toEqual([]);
    }
    expect((await plantRow(plantId)).notes).toBeNull();
  });

  it("is closed to anyone signed out", async () => {
    const anon = anonClient();
    const read = await anon.from("service_plants").select("id");
    expect(read.error?.code).toBe("42501");
    expect(read.data).toBeNull();
    const write = await anon.from("service_plants").insert(plantValues("Anon"));
    expect(write.error?.code).toBe("42501");
  });

  it("only a deleter deletes a plant — never a supervisor", async () => {
    const supervisorTry = await fx.plant(plantValues("Supervisor delete"));
    const supervisor = await signedInAs(USERS.supervisor);
    expect(
      must(
        await supervisor.from("service_plants").delete().eq("id", supervisorTry).select("id"),
        "supervisor delete",
      ),
    ).toEqual([]);
    expect((await plantRow(supervisorTry)).id).toBe(supervisorTry);

    for (const user of OFFICE) {
      const id = await fx.plant(plantValues(`Office delete ${user.email}`));
      const client = await signedInAs(user);
      expect(
        must(await client.from("service_plants").delete().eq("id", id).select("id"), user.email),
      ).toEqual([{ id }]);
    }
  });
});

describe("what a plant must be", () => {
  it("has a client name plus a consumer number or a phone (a placeholder number is none)", async () => {
    const admin = await signedInAs(USERS.admin);
    const refused: TablesInsert<"service_plants">[] = [
      { client_name: `No contact ${RUN}` },
      { client_name: `Placeholder ${RUN}`, consumer_number: "N/A", client_phone: "nil" },
      { client_name: ` Untrimmed ${RUN}`, client_phone: "9847000000" },
      { client_name: "", client_phone: "9847000000" },
    ];
    for (const values of refused) {
      const { error } = await admin.from("service_plants").insert(values);
      expect(error?.code, JSON.stringify(values)).toBe("23514");
    }
    const accepted: TablesInsert<"service_plants">[] = [
      { client_name: `Phone only ${RUN}`, client_phone: "+91 98470 00001" },
      { client_name: `Number only ${RUN}`, consumer_number: `9${Date.now()}` },
    ];
    for (const values of accepted) {
      const created = must(
        await admin.from("service_plants").insert(values).select("id").single(),
        JSON.stringify(values),
      );
      fx.trackPlant(created.id);
    }
  });

  it("is one plant per consumer number, however it is typed; placeholders never clash", async () => {
    const number = `77${Date.now()}`.slice(0, 13);
    await fx.plant(plantValues("First", { consumer_number: number }));
    const spaced = `${number.slice(0, 4)} ${number.slice(4, 8)}-${number.slice(8)}`;
    const supervisor = await signedInAs(USERS.supervisor);
    const { error } = await supervisor
      .from("service_plants")
      .insert(plantValues("Second", { consumer_number: spaced }));
    expect(error?.code).toBe("23505");
    expect(error?.message).toMatch(/uniq_service_plants_consumer_key/);

    // "NA" is no number: two plants may both say so.
    await fx.plant(plantValues("Placeholder A", { consumer_number: "NA" }));
    await fx.plant(plantValues("Placeholder B", { consumer_number: "N/A" }));
  });

  it("is never a live BSS project's consumer number — refused naming no client", async () => {
    const typed = "1156 7890-12345"; // Anand Kumar's, typed with a space and a dash
    expect(typed.replace(/[\s-]/g, "")).toBe(ANAND_CONSUMER);
    for (const user of [USERS.admin, USERS.supervisor]) {
      const client = await signedInAs(user);
      const { error } = await client
        .from("service_plants")
        .insert(plantValues(`BSS number ${user.email}`, { consumer_number: typed }));
      expect(error?.code, user.email).toBe("23505");
      expect(error?.message).toBe(
        "This consumer number belongs to a BSS project: raise the ticket on that project",
      );
      expect(JSON.stringify(error)).not.toMatch(/Anand/);
    }

    // Changing a plant's number to it is refused too.
    const id = await fx.plant(plantValues("Change to BSS"));
    const admin = await signedInAs(USERS.admin);
    const { error } = await admin
      .from("service_plants")
      .update({ consumer_number: ANAND_CONSUMER })
      .eq("id", id);
    expect(error?.code).toBe("23505");
  });

  it("is never a number inside a sale's imported field — trailing commas, or two numbers", async () => {
    const padded = `44${Date.now()}`.slice(0, 13);
    const first = `43${Date.now()}`.slice(0, 13);
    const second = `42${Date.now()}`.slice(0, 13);
    await fx.approvedProject({
      workOrder: { client_name: `Padded sale ${RUN}`, consumer_number: `${padded},,,,,` },
    });
    await fx.approvedProject({
      workOrder: { client_name: `Two connections ${RUN}`, consumer_number: `${first}, ${second}` },
    });
    const supervisor = await signedInAs(USERS.supervisor);
    for (const number of [padded, `${padded.slice(0, 4)} ${padded.slice(4)}`, first, second]) {
      const { error } = await supervisor
        .from("service_plants")
        .insert(plantValues(`Inside a field ${number}`, { consumer_number: number }));
      expect(error?.code, number).toBe("23505");
      expect(error?.message, number).toBe(
        "This consumer number belongs to a BSS project: raise the ticket on that project",
      );
    }
    // A longer number that merely contains one is another connection.
    await fx.plant(plantValues("Longer", { consumer_number: `9${padded}` }));
  });

  it("holds one consumer number, so one plant per number has no way round it", async () => {
    const number = `33${Date.now()}`.slice(0, 13);
    const admin = await signedInAs(USERS.admin);
    for (const typed of [`${number},`, `${number}, 3399999999999`, `${number};`, `${number} | x`]) {
      const { error } = await admin
        .from("service_plants")
        .insert(plantValues(`Listed ${typed}`, { consumer_number: typed }));
      expect(error?.code, typed).toBe("23514");
      expect(error?.message, typed).toMatch(/service_plants_one_consumer_number/);
    }
  });

  it("may share a number with a cancelled sale, and keeps one a sale took later", async () => {
    const cancelledNumber = `66${Date.now()}`.slice(0, 13);
    await fx.approvedProject({
      workOrder: { client_name: `Cancelled sale ${RUN}`, consumer_number: cancelledNumber },
      project: { cancellation: "cancelled", cancelled_on: "2026-11-01" },
    });
    await fx.plant(plantValues("After a cancelled sale", { consumer_number: cancelledNumber }));

    // A plant recorded first, then a BSS sale for the same connection: the
    // plant stays editable while its number is left alone (typed differently
    // is the same number).
    const laterNumber = `55${Date.now()}`.slice(0, 13);
    const plantId = await fx.plant(plantValues("Before the sale", { consumer_number: laterNumber }));
    await fx.approvedProject({
      workOrder: { client_name: `Later sale ${RUN}`, consumer_number: laterNumber },
    });
    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("service_plants")
        .update({ notes: "Now a BSS customer too", consumer_number: ` ${laterNumber} ` })
        .eq("id", plantId)
        .select("id"),
      "edit with the same number",
    );
  });

  it("takes a map link only as https — and so does a sale", async () => {
    const admin = await signedInAs(USERS.admin);
    for (const url of [
      "http://maps.google.com/?q=1,2",
      "javascript:alert(1)",
      "https://",
      "https://maps.google.com/?q=1, 2",
    ]) {
      const plant = await admin
        .from("service_plants")
        .insert(plantValues("Bad link", { location_url: url }));
      expect(plant.error?.code, url).toBe("23514");
      const wo = await svc
        .from("work_orders")
        .update({ location_url: url })
        .eq("id", "10000000-0000-0000-0000-000000000001");
      expect(wo.error?.code, url).toBe("23514");
    }
    const id = await fx.plant(
      plantValues("Good link", { location_url: "https://maps.app.goo.gl/AbCdEf123" }),
    );
    expect((await plantRow(id)).location_url).toBe("https://maps.app.goo.gl/AbCdEf123");

    // A coordinator may pin their own pending sale.
    const rahul = await signedInAs(USERS.rahul);
    const pending = must(
      await rahul
        .from("work_orders")
        .insert({
          coordinator_id: USERS.rahul.id,
          client_name: `Pinned sale ${RUN}`,
          plant_capacity: "3kW",
          location_url: "https://maps.google.com/?q=8.52,76.94",
        })
        .select("id, location_url")
        .single(),
      "pinned sale",
    );
    fx.trackWorkOrder(pending.id);
    expect(pending.location_url).toBe("https://maps.google.com/?q=8.52,76.94");
  });
});

describe("a ticket's site", () => {
  it("is a project or a plant, never both", async () => {
    const plantId = await fx.plant(plantValues("Both"));
    const supervisor = await signedInAs(USERS.supervisor);
    const { error } = await supervisor.from("service_tickets").insert({
      project_id: ANAND_PROJECT,
      service_plant_id: plantId,
      nature_of_complaint: `Both sites ${RUN}`,
    });
    expect(error?.code).toBe("23514");
    expect(error?.message).toMatch(/service_tickets_one_site/);
  });

  it("is raised for a plant by the desk only — a coordinator's request is for a BSS project", async () => {
    const plantId = await fx.plant(plantValues("Desk ticket"));
    const supervisor = await signedInAs(USERS.supervisor);
    const raised = must(
      await supervisor
        .from("service_tickets")
        .insert({ service_plant_id: plantId, nature_of_complaint: `Plant ticket ${RUN}` })
        .select("id, project_id, service_plant_id")
        .single(),
      "desk raises a plant ticket",
    );
    fx.trackTicket(raised.id);
    expect(raised).toMatchObject({ project_id: null, service_plant_id: plantId });

    const rahul = await signedInAs(USERS.rahul);
    for (const values of [
      { service_plant_id: plantId },
      { project_id: ANAND_PROJECT, service_plant_id: plantId },
    ]) {
      const { error } = await rahul.from("service_tickets").insert({
        ...values,
        created_by: USERS.rahul.id,
        nature_of_complaint: `Coordinator plant ticket ${RUN}`,
      });
      expect(error?.code, JSON.stringify(values)).toBe("42501");
    }
    // The coordinator's own request for their client still goes through.
    const request = must(
      await rahul
        .from("service_tickets")
        .insert({
          project_id: ANAND_PROJECT,
          created_by: USERS.rahul.id,
          nature_of_complaint: `Coordinator request ${RUN}`,
        })
        .select("id, service_plant_id")
        .single(),
      "coordinator request",
    );
    fx.trackTicket(request.id);
    expect(request.service_plant_id).toBeNull();
  });

  it("is moved to another site by the desk, never by the engineer", async () => {
    const plantId = await fx.plant(plantValues("Move to"));
    const ticketId = await fx.ticket({
      project_id: ANAND_PROJECT,
      assigned_to: USERS.anil.id,
      nature_of_complaint: `Move ${RUN}`,
    });

    const anil = await signedInAs(USERS.anil);
    for (const change of [
      { project_id: null, service_plant_id: plantId },
      { project_id: "20000000-0000-0000-0000-000000000002" },
    ]) {
      const { error } = await anil.from("service_tickets").update(change).eq("id", ticketId);
      expect(error?.code, JSON.stringify(change)).toBe("42501");
      expect(error?.message).toBe("Service engineers can only change a ticket's status");
    }

    const supervisor = await signedInAs(USERS.supervisor);
    must(
      await supervisor
        .from("service_tickets")
        .update({ project_id: null, service_plant_id: plantId })
        .eq("id", ticketId)
        .select("id"),
      "desk moves the ticket",
    );
    const listed = must(
      await supervisor
        .from("service_tickets_list")
        .select("project_id, service_plant_id, site_kind, client_name")
        .eq("id", ticketId)
        .single(),
      "moved ticket",
    );
    expect(listed).toEqual({
      project_id: null,
      service_plant_id: plantId,
      site_kind: "service_plant",
      client_name: `Plant Move to ${RUN}`,
    });
  });

  it("keeps a plant with tickets from being deleted (and lets it go once they are gone)", async () => {
    const plantId = await fx.plant(plantValues("Restrict"));
    const ticketId = await fx.ticket({
      service_plant_id: plantId,
      nature_of_complaint: `Restrict ${RUN}`,
    });
    const admin = await signedInAs(USERS.admin);
    const refused = await admin.from("service_plants").delete().eq("id", plantId);
    expect(refused.error?.code).toBe("23503");
    expect((await plantRow(plantId)).id).toBe(plantId);

    must(await svc.from("service_tickets").delete().eq("id", ticketId).select("id"), "ticket");
    expect(
      must(await admin.from("service_plants").delete().eq("id", plantId).select("id"), "delete"),
    ).toEqual([{ id: plantId }]);
  });
});

describe("a deleted plant", () => {
  /** DEPLOY.md's line for putting a deleted service-only plant back. */
  function restoreLine(logRowId: number): string {
    const deploy = readFileSync(
      fileURLToPath(new URL("../../DEPLOY.md", import.meta.url)),
      "utf8",
    ).replace(/\r\n/g, "\n");
    const section = deploy.slice(deploy.indexOf("## Restoring a deleted sale"));
    const line = section.match(/`(insert into service_plants [^`]*)`/);
    expect(line, "the plant restore line").not.toBeNull();
    return line![1].replace("<log row id>", String(logRowId));
  }

  it("is logged with a full snapshot, and the documented line puts it back exactly", async () => {
    const plantId = await fx.plant(
      plantValues("Logged", {
        consumer_number: `44${Date.now()}`.slice(0, 13),
        location_url: "https://maps.google.com/?q=9.1,76.5",
        kseb_section: "Pattom",
        plant_capacity: "4kW",
        panel_brand: "Demo Panels A",
        installer: "SunTech Installers",
        installed_on: "2024-05-01",
        notes: "Gate code 1234",
        created_by: USERS.supervisor.id,
      }),
    );
    const before = await plantRow(plantId);

    const admin = await signedInAs(USERS.admin);
    must(await admin.from("service_plants").delete().eq("id", plantId).select("id"), "delete");
    const log = must(
      await svc
        .from("deleted_records")
        .select("id, table_name, record_id, snapshot, deleted_by")
        .eq("record_id", plantId)
        .gt("id", watermark),
      "log",
    );
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      table_name: "service_plants",
      record_id: plantId,
      deleted_by: USERS.admin.id,
      snapshot: expect.objectContaining({
        client_name: before.client_name,
        consumer_number: before.consumer_number,
      }),
    });

    await rolledBack(async (db) => {
      await db.query(restoreLine(log[0].id));
      const { rows } = await db.query<{ row: Record<string, unknown> }>(
        "select to_jsonb(p) as row from public.service_plants p where p.id = $1",
        [plantId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].row).toEqual(JSON.parse(JSON.stringify(log[0].snapshot)));
      expect(rows[0].row.created_by).toBe(USERS.supervisor.id);
    });
  });

  it("is not logged when a server context deletes it", async () => {
    const plantId = await fx.plant(plantValues("Server delete"));
    must(await svc.from("service_plants").delete().eq("id", plantId).select("id"), "delete");
    expect(
      must(
        await svc.from("deleted_records").select("id").eq("record_id", plantId),
        "log",
      ),
    ).toEqual([]);
  });
});

describe("plant brands", () => {
  async function recordedBrands(client: Db) {
    return must(await client.rpc("equipment_brands"), "equipment_brands");
  }

  it("equipment_brands() knows the plants' brands; equipment_brand_stats() counts BSS projects only", async () => {
    // "Demo Panels C" is on record on a seeded service-only plant only.
    const supervisor = await signedInAs(USERS.supervisor);
    expect(await recordedBrands(supervisor)).toEqual(
      expect.arrayContaining([
        { kind: "panel", brand: "Demo Panels C" },
        { kind: "panel", brand: "Demo Panels A" },
        { kind: "inverter", brand: "Demo Inverters X" },
      ]),
    );
    const stats = must(await supervisor.rpc("equipment_brand_stats"), "stats");
    expect(stats.some((s) => s.brand === "Demo Panels C")).toBe(false);
    expect(stats.find((s) => s.kind === "inverter" && s.brand === "Demo Inverters X")?.plants).toBe(
      must(
        await svc
          .from("projects")
          .select("id")
          .eq("is_completed", true)
          .is("cancellation", null)
          .eq("inverter_brand", "Demo Inverters X"),
        "projects with X",
      ).length,
    );
  });

  it("equipment_brands() stays the desk's", async () => {
    for (const user of [USERS.rahul, USERS.anil]) {
      const { error } = await (await signedInAs(user)).rpc("equipment_brands");
      expect(error?.code, user.email).toBe("42501");
    }
  });
});

describe("fill_site_equipment()", () => {
  async function fill(
    client: Db,
    ticketId: string,
    brands: { p_panel?: string; p_inverter?: string },
  ) {
    return client.rpc("fill_site_equipment", { p_ticket_id: ticketId, ...brands });
  }

  it("lets the engineer on the ticket record a missing brand, in the spelling on record, and never overwrites", async () => {
    const plantId = await fx.plant(plantValues("Fill by engineer"));
    const ticketId = await fx.ticket({
      service_plant_id: plantId,
      assigned_to: USERS.anil.id,
      nature_of_complaint: `Fill ${RUN}`,
    });
    const anil = await signedInAs(USERS.anil);

    // "Demo Panels A" is on record (seeded projects): typed in small letters
    // with stray spaces, it is stored in that spelling.
    expect(must(await fill(anil, ticketId, { p_panel: "  demo   panels a " }), "fill")).toEqual([
      { panel_brand: "Demo Panels A", inverter_brand: null },
    ]);
    // A recorded brand stays; the missing one is filled.
    expect(
      must(
        await fill(anil, ticketId, { p_panel: "Another Brand", p_inverter: "Fresh Inverters" }),
        "fill again",
      ),
    ).toEqual([{ panel_brand: "Demo Panels A", inverter_brand: "Fresh Inverters" }]);
    expect(await plantRow(plantId)).toMatchObject({
      panel_brand: "Demo Panels A",
      inverter_brand: "Fresh Inverters",
    });
  });

  it("is the desk's on any ticket, on a BSS project too — and still never overwrites", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Fill project ${RUN}` },
      project: { inverter_brand: "Demo Inverters X" },
    });
    const ticketId = await fx.ticket({
      project_id: projectId,
      nature_of_complaint: `Fill project ${RUN}`,
    });
    const supervisor = await signedInAs(USERS.supervisor);
    expect(
      must(
        await fill(supervisor, ticketId, { p_panel: "DEMO PANELS B", p_inverter: "Other" }),
        "desk fills",
      ),
    ).toEqual([{ panel_brand: "Demo Panels B", inverter_brand: "Demo Inverters X" }]);
    const project = must(
      await svc.from("projects").select("panel_brand, inverter_brand").eq("id", projectId).single(),
      "project",
    );
    expect(project).toEqual({ panel_brand: "Demo Panels B", inverter_brand: "Demo Inverters X" });

    const admin = await signedInAs(USERS.admin);
    expect(must(await fill(admin, ticketId, { p_panel: "Changed" }), "admin")).toEqual([
      { panel_brand: "Demo Panels B", inverter_brand: "Demo Inverters X" },
    ]);
  });

  it("is refused to another engineer, coordinators (even the sale's), someone working in another role, and anyone signed out", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Fill refused ${RUN}` },
    });
    const ticketId = await fx.ticket({
      project_id: projectId,
      assigned_to: USERS.anil.id,
      nature_of_complaint: `Fill refused ${RUN}`,
    });
    for (const user of [USERS.vineeth, USERS.rahul, USERS.arun]) {
      const { error } = await fill(await signedInAs(user), ticketId, { p_panel: "Nope" });
      expect(error?.code, user.email).toBe("42501");
    }
    // Faisal holds a ticket but is working as a coordinator.
    const faisal = await signedInAs(USERS.faisal);
    const { error: faisalError } = await fill(faisal, "30000000-0000-0000-0000-000000000005", {
      p_panel: "Nope",
    });
    expect(faisalError?.code).toBe("42501");

    const { error: anonError } = await fill(anonClient(), ticketId, { p_panel: "Nope" });
    expect(anonError?.code).toBe("42501");
    expect(
      must(await svc.from("projects").select("panel_brand").eq("id", projectId).single(), "p")
        .panel_brand,
    ).toBeNull();
  });

  it("needs a ticket with a site and a brand of at most 80 characters", async () => {
    const orphan = await fx.ticket({ nature_of_complaint: `No site ${RUN}` });
    const supervisor = await signedInAs(USERS.supervisor);
    const noSite = await fill(supervisor, orphan, { p_panel: "Any" });
    expect(noSite.error?.code).toBe("22023");

    const plantId = await fx.plant(plantValues("Too long"));
    const ticketId = await fx.ticket({
      service_plant_id: plantId,
      nature_of_complaint: `Too long ${RUN}`,
    });
    const tooLong = await fill(supervisor, ticketId, { p_panel: "x".repeat(81) });
    expect(tooLong.error?.code).toBe("23514");
    expect((await plantRow(plantId)).panel_brand).toBeNull();
  });
});
