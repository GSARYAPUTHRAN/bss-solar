import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { describe, it, expect, afterAll } from "vitest";
import {
  anonClient,
  rolledBack,
  serviceClient,
  signedInAs,
  USERS,
  withDb,
  type Db,
  type SeedUser,
} from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";
import { normaliseConsumerNumber } from "@/lib/domain/duplicate-sales";

/**
 * Search by consumer number and phone, and the site of every ticket
 * (migrations 20261218120100 / 20261218120200):
 *   - consumer_key() is normaliseConsumerNumber() in SQL, digits_only() every
 *     digit of a field;
 *   - the sales lists stay SECURITY INVOKER (a coordinator still sees only
 *     their own), keep the deployed build's columns in their places (the
 *     documents-before-tracking flag of 20261217130000 included) and carry the
 *     two search keys and the map pin;
 *   - service_tickets_list and engineer_tickets() take a ticket's site from its
 *     BSS project or its service-only plant;
 *   - service_plants_list, ticket_site_options and ticket_site_history() show
 *     each role what it may see — and no money.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

afterAll(() => fx.cleanup());

/** Seeded service-only plants and their tickets (supabase/seed.sql). */
const PLANT_BABU = "40000000-0000-0000-0000-000000000001";
const PLANT_RAFI = "40000000-0000-0000-0000-000000000002";
const RAFI_SCHEDULED = "30000000-0000-0000-0000-000000000009"; // Anil's
/** Seeded P15 — Sathyan Nambiar (Priya), commissioned, two past visits. */
const SATHYAN_PROJECT = "20000000-0000-0000-0000-000000000015";
/** Seeded P6 — Deepa Pillai (Arun); Faisal's engineer job BSS-2606-1005. */
const DEEPA_PROJECT = "20000000-0000-0000-0000-000000000006";
const FAISAL_TICKET = "30000000-0000-0000-0000-000000000005";

const DESK: readonly SeedUser[] = [USERS.admin, USERS.superadmin, USERS.supervisor];

const MIGRATIONS_DIR = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));

/**
 * A list view as migration `prefix` defined it, as the temporary view
 * deployed_<view> — the columns production reads before this release.
 */
function deployedView(view: string, prefix: string): string {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith(prefix));
  expect(files).toHaveLength(1);
  const lines = readFileSync(`${MIGRATIONS_DIR}${files[0]}`, "utf8").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => new RegExp(`^create (or replace )?view public\\.${view}$`).test(l));
  expect(start, `${view} in ${prefix}`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((l, i) => i > start && !/^\s*--/.test(l) && /;\s*$/.test(l));
  const header = lines.findIndex((l, i) => i > start && /\bas$/.test(l));
  return [`create temp view deployed_${view} as`, ...lines.slice(header + 1, end + 1)].join("\n");
}

/** name, type and position of a view's columns. */
async function viewColumns(db: pg.Client, view: string) {
  const { rows } = await db.query<{ name: string; type: string; pos: number }>(
    `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attnum::int as pos
       from pg_attribute a
      where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
      order by a.attnum`,
    [view],
  );
  return rows;
}

describe("the search keys", () => {
  const CONSUMER_NUMBERS = [
    "1156 30-4/012.5",
    "1156789012345",
    "11456 7890-1234",
    "  1156\t7890\n12345 ",
    "ABC-123",
    "No. 1145",
    "1.2.3",
    "a0b",
    "NA",
    "N/A",
    "n/a",
    "Nil",
    "Applied",
    "0",
    "000",
    "0-0/0",
    "",
    "   ",
    // Imported fields: a sheet's empty cells, Excel's grouping, a list.
    "1145459024941,,,,,",
    "1,145,459,024,941",
    "1145459024941; 1145459024942",
    ",,,,,",
  ];

  it("consumer_key() is normaliseConsumerNumber() in SQL, placeholders included", async () => {
    const sql = await withDb(async (db) => {
      const { rows } = await db.query<{ input: string; key: string | null }>(
        "select x as input, public.consumer_key(x) as key from unnest($1::text[]) as x",
        [CONSUMER_NUMBERS],
      );
      return rows;
    });
    expect(sql).toEqual(
      CONSUMER_NUMBERS.map((input) => ({ input, key: normaliseConsumerNumber(input) })),
    );
    // Spot checks, so the pair cannot drift together unnoticed.
    expect(normaliseConsumerNumber("1156 30-4/012.5")).toBe("11563040125");
    expect(normaliseConsumerNumber("N/A")).toBeNull();
    const nulls = await withDb(async (db) =>
      (await db.query<{ k: string | null; d: string | null }>(
        "select public.consumer_key(null) as k, public.digits_only(null) as d",
      )).rows[0],
    );
    expect(nulls).toEqual({ k: null, d: null });
  });

  it("digits_only() runs every digit of a field together, or is NULL", async () => {
    const cases: [string, string | null][] = [
      ["+91 98470 11111", "919847011111"],
      ["0471-2439322, 98470 11111", "047124393229847011111"],
      ["nil", null],
      ["", null],
    ];
    const rows = await withDb(async (db) =>
      (await db.query<{ d: string | null }>(
        "select public.digits_only(x) as d from unnest($1::text[]) with ordinality as t(x, n) order by n",
        [cases.map(([input]) => input)],
      )).rows,
    );
    expect(rows.map((r) => r.d)).toEqual(cases.map(([, want]) => want));
  });
});

describe("the sales lists", () => {
  it("stay SECURITY INVOKER (and the ticket views stay DEFINER with their own filter)", async () => {
    const options = await withDb(async (db) =>
      (await db.query<{ relname: string; reloptions: string[] | null }>(
        `select c.relname, c.reloptions from pg_class c
          where c.relnamespace = 'public'::regnamespace
            and c.relname = any ($1) order by c.relname`,
        [[
          "projects_list",
          "service_plants_list",
          "service_tickets_list",
          "ticket_project_options",
          "ticket_site_options",
          "work_orders_list",
        ]],
      )).rows,
    );
    expect(Object.fromEntries(options.map((r) => [r.relname, r.reloptions]))).toEqual({
      projects_list: ["security_invoker=true"],
      service_plants_list: ["security_invoker=true"],
      service_tickets_list: ["security_invoker=false"],
      ticket_project_options: ["security_invoker=false"],
      ticket_site_options: ["security_invoker=false"],
      work_orders_list: ["security_invoker=true"],
    });
  });

  it("keep the deployed build's columns, in their order, and only append", async () => {
    // As production has them: 20261217120200's work_orders_list and
    // service_tickets_list, and 20261217130000's projects_list, whose last
    // column, documents_handed_over_before_tracking, stays before the search
    // keys appended here.
    const deployed = [
      ["work_orders_list", "20261217120200"],
      ["service_tickets_list", "20261217120200"],
      ["projects_list", "20261217130000"],
    ] as const;
    await rolledBack(async (db) => {
      for (const [view, prefix] of deployed) {
        await db.query(deployedView(view, prefix));
        const before = await viewColumns(db, `pg_temp.deployed_${view}`);
        const after = await viewColumns(db, `public.${view}`);
        expect(after.length, view).toBeGreaterThan(before.length);
        expect(after.slice(0, before.length), view).toEqual(before);
      }
      const projects = await viewColumns(db, "public.projects_list");
      const at = (name: string) => projects.findIndex((c) => c.name === name);
      expect(at("documents_handed_over_before_tracking")).toBe(at("feasibility_expired") + 1);
      expect(at("consumer_key")).toBe(at("documents_handed_over_before_tracking") + 1);
    });
  });

  it("still show a coordinator only the sales they are on", async () => {
    const theirs = await fx.approvedProject({
      workOrder: { client_name: `Search Theirs ${RUN}`, coordinator_id: USERS.arun.id },
    });
    const rahul = await signedInAs(USERS.rahul);
    for (const [view, id] of [
      ["work_orders_list", theirs.workOrderId],
      ["projects_list", theirs.projectId],
    ] as const) {
      expect(must(await rahul.from(view).select("id").eq("id", id), view)).toEqual([]);
      const rows = must(await rahul.from(view).select("coordinator_ids, consumer_key"), view);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.coordinator_ids).toContain(USERS.rahul.id);
    }
  });

  it("carry the consumer number and the phone as they are compared, and the map pin", async () => {
    const { workOrderId, projectId } = await fx.approvedProject({
      workOrder: {
        client_name: `Search Keys ${RUN}`,
        consumer_number: "1156 30-4/012.5",
        client_phone: "+91 98470 55 123 / 0471 2439322",
        location_url: "https://maps.google.com/?q=8.5,76.9",
      },
    });
    const admin = await signedInAs(USERS.admin);
    const expected = {
      consumer_key: "11563040125",
      client_phone_digits: "91984705512304712439322",
      location_url: "https://maps.google.com/?q=8.5,76.9",
      consumer_digits: "11563040125",
    };
    expect(
      must(
        await admin
          .from("work_orders_list")
          .select("consumer_key, client_phone_digits, location_url, consumer_digits")
          .eq("id", workOrderId)
          .single(),
        "work_orders_list",
      ),
    ).toEqual(expected);
    expect(
      must(
        await admin
          .from("projects_list")
          .select("consumer_key, client_phone_digits, location_url, consumer_digits")
          .eq("id", projectId)
          .single(),
        "projects_list",
      ),
    ).toEqual(expected);

    // Found by the digits as a caller reads them out, however they were typed.
    for (const view of ["work_orders_list", "projects_list"] as const) {
      const byNumber = must(
        await admin.from(view).select("client_name").ilike("consumer_key", "%1156304012%"),
        view,
      );
      expect(byNumber.map((r) => r.client_name)).toContain(`Search Keys ${RUN}`);
      const byPhone = must(
        await admin.from(view).select("client_name").ilike("client_phone_digits", "%9847055123%"),
        view,
      );
      expect(byPhone.map((r) => r.client_name)).toContain(`Search Keys ${RUN}`);
    }
  });
});

describe("a consumer number imported with commas or a stray dash", () => {
  it("is found by its digits on every list, as a caller reads them out", async () => {
    const digits = `1145${Date.now()}`.slice(0, 13);
    const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ","); // Excel's grouping
    const { workOrderId, projectId } = await fx.approvedProject({
      workOrder: { client_name: `Search Grouped ${RUN}`, consumer_number: grouped },
    });
    const ticketId = await fx.ticket({ project_id: projectId, nature_of_complaint: RUN });
    const admin = await signedInAs(USERS.admin);
    for (const [view, id] of [
      ["work_orders_list", workOrderId],
      ["projects_list", projectId],
      ["service_tickets_list", ticketId],
    ] as const) {
      const found = must(
        await admin.from(view).select("id, consumer_digits").like("consumer_digits", `%${digits}%`),
        view,
      );
      expect(found, view).toEqual([{ id, consumer_digits: digits }]);
    }
    const site = must(
      await admin
        .from("ticket_site_options")
        .select("id, consumer_digits")
        .like("consumer_digits", `%${digits}%`),
      "ticket_site_options",
    );
    expect(site).toEqual([{ id: projectId, consumer_digits: digits }]);
  });
});

describe("service_tickets_list", () => {
  const SITE =
    "client_name, client_phone, address, plant_capacity, consumer_number, kseb_section, panel_brand, inverter_brand, project_id, service_plant_id, site_kind, plan_type, installer, commissioned_on, location_url, consumer_key, client_phone_digits, site_completed, consumer_digits";

  it("takes a plant ticket's site from the plant", async () => {
    const admin = await signedInAs(USERS.admin);
    const row = must(
      await admin.from("service_tickets_list").select(SITE).eq("id", RAFI_SCHEDULED).single(),
      "plant ticket",
    );
    expect(row).toEqual({
      client_name: "Mohammed Rafi",
      client_phone: "+91 94470 42424",
      address: "Near the Juma Masjid, Thalassery Road, Kannur, Kerala",
      plant_capacity: "5kW",
      consumer_number: null,
      kseb_section: "Thalassery",
      panel_brand: null,
      inverter_brand: null,
      project_id: null,
      service_plant_id: PLANT_RAFI,
      site_kind: "service_plant",
      plan_type: null,
      installer: "BSS",
      commissioned_on: null,
      location_url: "https://maps.google.com/?q=11.8745,75.3704",
      consumer_key: null,
      client_phone_digits: "919447042424",
      site_completed: true,
      consumer_digits: null,
    });
  });

  it("takes a BSS ticket's site from the project: installed by BSS, commissioned on its day", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: {
        client_name: `Search Commissioned ${RUN}`,
        consumer_number: "1100-2233-44",
        client_phone: "98470 66 777",
        kseb_section: "Kowdiar",
      },
      project: {
        panel_brand: "Demo Panels A",
        inverter_brand: "Demo Inverters X",
        is_completed: true,
        current_stage: "plant_commissioning",
        completed_at: "2026-09-01T20:00:00Z", // 2 September in India
      },
    });
    const ticketId = await fx.ticket({ project_id: projectId, nature_of_complaint: RUN });
    const admin = await signedInAs(USERS.admin);
    const row = must(
      await admin.from("service_tickets_list").select(SITE).eq("id", ticketId).single(),
      "project ticket",
    );
    expect(row).toMatchObject({
      client_name: `Search Commissioned ${RUN}`,
      consumer_number: "1100-2233-44",
      panel_brand: "Demo Panels A",
      inverter_brand: "Demo Inverters X",
      project_id: projectId,
      service_plant_id: null,
      site_kind: "project",
      plan_type: "solar",
      installer: "BSS",
      commissioned_on: "2026-09-02",
      consumer_key: "1100223344",
      client_phone_digits: "9847066777",
      site_completed: true,
      consumer_digits: "1100223344",
    });

    // A ticket with no site has none.
    const orphan = await fx.ticket({ nature_of_complaint: RUN });
    expect(
      must(
        await admin
          .from("service_tickets_list")
          .select("site_kind, installer, client_name, site_completed")
          .eq("id", orphan)
          .single(),
        "orphan",
      ),
    ).toEqual({ site_kind: null, installer: null, client_name: null, site_completed: null });
  });

  it("says a project commissioned with no date on record is commissioned, and one in progress is not", async () => {
    const undated = await fx.approvedProject({
      workOrder: { client_name: `Search Undated ${RUN}` },
      project: { is_completed: true, current_stage: "plant_commissioning", completed_at: null },
    });
    const building = await fx.approvedProject({ workOrder: { client_name: `Search Building ${RUN}` } });
    const admin = await signedInAs(USERS.admin);
    for (const [project, completed] of [
      [undated.projectId, true],
      [building.projectId, false],
    ] as const) {
      const ticketId = await fx.ticket({ project_id: project, nature_of_complaint: RUN });
      expect(
        must(
          await admin
            .from("service_tickets_list")
            .select("site_completed, commissioned_on")
            .eq("id", ticketId)
            .single(),
          String(completed),
        ),
      ).toEqual({ site_completed: completed, commissioned_on: null });
    }
  });

  it("finds a plant's ticket by its consumer number typed without the spaces and dashes", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    const rows = must(
      await supervisor
        .from("service_tickets_list")
        .select("ticket_no, consumer_number")
        .ilike("consumer_key", "%1145678901234%"),
      "by consumer number",
    );
    expect(rows.map((r) => r.ticket_no).sort()).toEqual(["BSS-2606-1006", "BSS-2606-1007"]);
    expect(rows[0].consumer_number).toBe("11456 7890-1234");
  });

  it("shows a plant's tickets to the desk and the engineer on them — never to a coordinator", async () => {
    const plantTickets = must(
      await svc.from("service_tickets").select("id").not("service_plant_id", "is", null),
      "plant tickets",
    ).map((t) => t.id);
    for (const user of DESK) {
      const rows = must(
        await (await signedInAs(user))
          .from("service_tickets_list")
          .select("id")
          .not("service_plant_id", "is", null),
        user.email,
      );
      expect(rows.map((r) => r.id).sort(), user.email).toEqual([...plantTickets].sort());
    }
    const anil = must(
      await (await signedInAs(USERS.anil))
        .from("service_tickets_list")
        .select("id, assigned_to")
        .not("service_plant_id", "is", null),
      "anil",
    );
    expect(anil.length).toBeGreaterThan(0);
    for (const row of anil) expect(row.assigned_to).toBe(USERS.anil.id);
    for (const user of [USERS.rahul, USERS.priya, USERS.faisal]) {
      expect(
        must(
          await (await signedInAs(user))
            .from("service_tickets_list")
            .select("id")
            .not("service_plant_id", "is", null),
          user.email,
        ),
        user.email,
      ).toEqual([]);
    }
  });
});

describe("service_plants_list", () => {
  it("lists every plant for the desk, with its search keys, tickets and last visit", async () => {
    const plantId = await fx.plant({
      client_name: `Listed Plant ${RUN}`,
      client_phone: "94470 12 345",
      consumer_number: "1199-8877-66",
    });
    await fx.ticket({
      service_plant_id: plantId,
      status: "completed",
      service_date: "2026-11-02",
      nature_of_complaint: RUN,
    });
    await fx.ticket({
      service_plant_id: plantId,
      status: "completed",
      service_date: "2026-11-20",
      nature_of_complaint: RUN,
    });
    const open = await fx.ticket({ service_plant_id: plantId, status: "open", nature_of_complaint: RUN });
    const openNo = must(
      await svc.from("service_tickets").select("ticket_no").eq("id", open).single(),
      "open ticket",
    ).ticket_no;

    for (const user of DESK) {
      const client = await signedInAs(user);
      const row = must(
        await client
          .from("service_plants_list")
          .select(
            "client_name, consumer_key, client_phone_digits, tickets_total, open_tickets, open_ticket_no, last_visit_on",
          )
          .eq("id", plantId)
          .single(),
        user.email,
      );
      expect(row, user.email).toEqual({
        client_name: `Listed Plant ${RUN}`,
        consumer_key: "1199887766",
        client_phone_digits: "9447012345",
        tickets_total: 3,
        open_tickets: 1,
        open_ticket_no: openNo,
        last_visit_on: "2026-11-20",
      });
      const all = must(await client.from("service_plants_list").select("id"), user.email);
      expect(all.map((r) => r.id)).toEqual(expect.arrayContaining([PLANT_BABU, PLANT_RAFI, plantId]));
    }
  });

  it("shows engineers and coordinators nothing, and is closed to anyone signed out", async () => {
    for (const user of [USERS.anil, USERS.rahul, USERS.faisal]) {
      expect(
        must(await (await signedInAs(user)).from("service_plants_list").select("id"), user.email),
      ).toEqual([]);
    }
    const { error } = await anonClient().from("service_plants_list").select("id");
    expect(error?.code).toBe("42501");
  });
});

describe("ticket_site_options", () => {
  const COLUMNS = [
    "address",
    "cancellation",
    "client_name",
    "client_phone",
    "client_phone_digits",
    "consumer_digits",
    "consumer_key",
    "consumer_number",
    "id",
    "is_completed",
    "kind",
    "kseb_section",
    "open_ticket_no",
    "open_tickets",
    "pending_ticket_id",
    "pending_ticket_no",
    "plant_capacity",
  ];

  it("offers the desk every BSS project and every service-only plant — names, no money", async () => {
    const projects = must(await svc.from("projects").select("id"), "projects").map((p) => p.id);
    const plants = must(await svc.from("service_plants").select("id"), "plants").map((p) => p.id);
    for (const user of DESK) {
      const rows = must(
        await (await signedInAs(user)).from("ticket_site_options").select("*"),
        user.email,
      );
      expect(Object.keys(rows[0]).sort(), user.email).toEqual(COLUMNS);
      expect(
        rows.filter((r) => r.kind === "project").map((r) => r.id).sort(),
        user.email,
      ).toEqual([...projects].sort());
      expect(
        rows.filter((r) => r.kind === "service_plant").map((r) => r.id).sort(),
        user.email,
      ).toEqual([...plants].sort());
    }
  });

  it("offers a coordinator their own projects only, an engineer nothing, and is closed to anyone signed out", async () => {
    for (const user of [USERS.rahul, USERS.priya, USERS.faisal]) {
      const mine = must(
        await svc.from("work_order_coordinators").select("work_order_id").eq("coordinator_id", user.id),
        "memberships",
      ).map((m) => m.work_order_id);
      const projects = must(
        await svc.from("projects").select("id").in("work_order_id", mine),
        "projects",
      ).map((p) => p.id);
      const rows = must(
        await (await signedInAs(user)).from("ticket_site_options").select("id, kind"),
        user.email,
      );
      expect(rows.every((r) => r.kind === "project"), user.email).toBe(true);
      expect(rows.map((r) => r.id).sort(), user.email).toEqual([...projects].sort());
    }
    expect(
      must(await (await signedInAs(USERS.anil)).from("ticket_site_options").select("id"), "anil"),
    ).toEqual([]);
    const { error } = await anonClient().from("ticket_site_options").select("id");
    expect(error?.code).toBe("42501");
  });

  it("counts a site's open tickets and names the newest", async () => {
    const plantId = await fx.plant({ client_name: `Options Plant ${RUN}` });
    await fx.ticket({ service_plant_id: plantId, status: "completed", nature_of_complaint: RUN });
    await fx.ticket({ service_plant_id: plantId, status: "open", nature_of_complaint: RUN });
    const newest = await fx.ticket({
      service_plant_id: plantId,
      status: "in_progress",
      nature_of_complaint: RUN,
    });
    const newestNo = must(
      await svc.from("service_tickets").select("ticket_no").eq("id", newest).single(),
      "newest",
    ).ticket_no;
    const supervisor = await signedInAs(USERS.supervisor);
    expect(
      must(
        await supervisor
          .from("ticket_site_options")
          .select("kind, open_tickets, open_ticket_no, is_completed, cancellation")
          .eq("id", plantId)
          .single(),
        "plant option",
      ),
    ).toEqual({
      kind: "service_plant",
      open_tickets: 2,
      open_ticket_no: newestNo,
      is_completed: true,
      cancellation: null,
    });

    // A project with none.
    const { projectId } = await fx.approvedProject({ workOrder: { client_name: `Options ${RUN}` } });
    expect(
      must(
        await supervisor
          .from("ticket_site_options")
          .select("kind, open_tickets, open_ticket_no")
          .eq("id", projectId)
          .single(),
        "project option",
      ),
    ).toEqual({ kind: "project", open_tickets: 0, open_ticket_no: null });
  });

  it("tells a supervisor a consumer number is a BSS project's, without the sales tables", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    expect(must(await supervisor.from("work_orders").select("id"), "no sales")).toEqual([]);
    const rows = must(
      await supervisor
        .from("ticket_site_options")
        .select("kind, client_name")
        .eq("consumer_key", "1156789012345"),
      "by key",
    );
    expect(rows).toEqual([{ kind: "project", client_name: "Anand Kumar" }]);
  });
});

describe("engineer_tickets()", () => {
  it("gives the engineer a plant ticket's site from the plant", async () => {
    const anil = await signedInAs(USERS.anil);
    const row = must(
      await anil.rpc("engineer_tickets").eq("id", RAFI_SCHEDULED).single(),
      "plant job",
    );
    expect(row).toMatchObject({
      ticket_no: "BSS-2606-1009",
      project_id: null,
      service_plant_id: PLANT_RAFI,
      site_kind: "service_plant",
      client_name: "Mohammed Rafi",
      client_phone: "+91 94470 42424",
      kseb_section: "Thalassery",
      plant_capacity: "5kW",
      panel_brand: null,
      inverter_brand: null,
      installer: "BSS",
      plan_type: null,
      location_url: "https://maps.google.com/?q=11.8745,75.3704",
      client_phone_digits: "919447042424",
    });
    // Searchable like the lists.
    const found = must(
      await anil.rpc("engineer_tickets").ilike("client_phone_digits", "%9447042424%"),
      "by phone",
    );
    expect(found.map((r) => r.id)).toContain(RAFI_SCHEDULED);
  });

  it("keeps the previous build's columns, in their order, and only appends", async () => {
    const out = await withDb(async (db) =>
      (await db.query<{ names: string[] }>(
        `select array(
           select n from unnest(p.proargnames, p.proargmodes) as a(n, m)
           where m = 't') as names
         from pg_proc p
         where p.oid = 'public.engineer_tickets()'::regprocedure`,
      )).rows[0].names,
    );
    const previous = [
      "id",
      "ticket_no",
      "ticket_type",
      "status",
      "scheduled_date",
      "service_date",
      "nature_of_complaint",
      "created_at",
      "project_id",
      "client_name",
      "client_phone",
      "address",
      "plant_capacity",
      "consumer_number",
      "kseb_section",
    ];
    expect(out.slice(0, previous.length)).toEqual(previous);
    expect(out.length).toBeGreaterThan(previous.length);
  });
});

describe("ticket_site_history()", () => {
  async function history(client: Db, ticketId: string) {
    return must(await client.rpc("ticket_site_history", { p_ticket_id: ticketId }), "history");
  }

  /** A sale of Rahul's with two past visits (one with charges) and an open job for Anil. */
  async function siteWithVisits() {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `History ${RUN}`, coordinator_id: USERS.rahul.id },
    });
    const first = await fx.ticket({
      project_id: projectId,
      status: "completed",
      assigned_to: USERS.vineeth.id,
      service_date: "2026-10-01",
      nature_of_complaint: "No output",
      defects_found: "Blown DC fuse",
      action_taken: "Replaced the fuse",
      sys_make: "Demo Inverters X",
      spv_make: "Demo Panels A",
      service_charge: 900,
      cost_of_spares: 100,
      total: 1000,
    });
    const second = await fx.ticket({
      project_id: projectId,
      status: "completed",
      assigned_to: USERS.anil.id,
      service_date: "2026-11-15",
      nature_of_complaint: "Low output",
    });
    const job = await fx.ticket({
      project_id: projectId,
      status: "scheduled",
      assigned_to: USERS.anil.id,
      nature_of_complaint: "Inverter beeping",
    });
    return { projectId, first, second, job };
  }

  it("shows the engineer on the ticket the site's other visits, newest first — never the charges", async () => {
    const { first, second, job } = await siteWithVisits();
    const rows = await history(await signedInAs(USERS.anil), job);
    expect(rows.map((r) => r.id)).toEqual([second, first]);
    expect(Object.keys(rows[0]).sort()).toEqual([
      "action_taken",
      "approval",
      "closed_at",
      "created_at",
      "defects_found",
      "engineer_name",
      "id",
      "nature_of_complaint",
      "scheduled_date",
      "service_date",
      "spv_make",
      "status",
      "sys_make",
      "sys_model",
      "sys_serial_no",
      "ticket_no",
      "ticket_type",
    ]);
    expect(rows[1]).toMatchObject({
      engineer_name: "Vineeth Nair",
      service_date: "2026-10-01",
      defects_found: "Blown DC fuse",
      action_taken: "Replaced the fuse",
      sys_make: "Demo Inverters X",
      spv_make: "Demo Panels A",
    });
    expect(JSON.stringify(rows)).not.toMatch(/service_charge|cost_of_spares|amc_charge|total/);
  });

  it("is the desk's and the sale's coordinators' — not another engineer's or coordinator's", async () => {
    const { first, second, job } = await siteWithVisits();
    for (const user of [...DESK, USERS.rahul]) {
      expect(
        (await history(await signedInAs(user), job)).map((r) => r.id),
        user.email,
      ).toEqual([second, first]);
    }
    for (const user of [USERS.vineeth, USERS.priya, USERS.arun, USERS.faisal]) {
      expect(await history(await signedInAs(user), job), user.email).toEqual([]);
    }
    // Vineeth's own past visit is his way in, while he holds it.
    expect((await history(await signedInAs(USERS.vineeth), first)).map((r) => r.id)).toEqual([
      job,
      second,
    ]);
    const { error } = await anonClient().rpc("ticket_site_history", { p_ticket_id: job });
    expect(error?.code).toBe("42501");
  });

  it("follows the role being worked in: a coordinator who is also an engineer sees, as a coordinator, nothing of his engineer job", async () => {
    const earlier = await fx.ticket({
      project_id: DEEPA_PROJECT,
      status: "completed",
      service_date: "2026-09-10",
      nature_of_complaint: RUN,
    });
    expect(await history(await signedInAs(USERS.faisal), FAISAL_TICKET)).toEqual([]);
    expect(
      (await history(await signedInAs(USERS.arun), FAISAL_TICKET)).map((r) => r.id),
    ).toEqual([earlier]);
  });

  it("keeps to one plant, never runs tickets without a site together, and stops at 10", async () => {
    const plantId = await fx.plant({ client_name: `History Plant ${RUN}` });
    const otherPlant = await fx.plant({ client_name: `History Other ${RUN}` });
    const job = await fx.ticket({
      service_plant_id: plantId,
      assigned_to: USERS.anil.id,
      nature_of_complaint: RUN,
    });
    const visits: string[] = [];
    for (let day = 1; day <= 11; day++) {
      visits.push(
        await fx.ticket({
          service_plant_id: plantId,
          status: "completed",
          service_date: `2026-10-${String(day).padStart(2, "0")}`,
          nature_of_complaint: RUN,
        }),
      );
    }
    await fx.ticket({ service_plant_id: otherPlant, status: "completed", nature_of_complaint: RUN });

    const anil = await signedInAs(USERS.anil);
    const rows = await history(anil, job);
    expect(rows.map((r) => r.id)).toEqual([...visits].reverse().slice(0, 10));

    // Two tickets with no site are not one site.
    const orphanJob = await fx.ticket({ assigned_to: USERS.anil.id, nature_of_complaint: RUN });
    await fx.ticket({ status: "completed", nature_of_complaint: RUN });
    expect(await history(anil, orphanJob)).toEqual([]);
    expect(await history(await signedInAs(USERS.admin), orphanJob)).toEqual([]);
  });

  it("shows the seeded visits: a plant's, and a BSS plant's two past visits", async () => {
    const admin = await signedInAs(USERS.admin);
    expect(
      (await history(admin, RAFI_SCHEDULED)).map((r) => r.ticket_no),
    ).toEqual(["BSS-2606-1008"]);
    const sathyan = must(
      await svc
        .from("service_tickets")
        .select("id")
        .eq("project_id", SATHYAN_PROJECT)
        .eq("ticket_no", "BSS-2606-1011")
        .single(),
      "sathyan",
    );
    expect((await history(admin, sathyan.id)).map((r) => r.ticket_no)).toEqual(["BSS-2606-1010"]);
  });
});
