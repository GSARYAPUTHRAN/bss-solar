import { randomInt } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serviceClient, signedInAs, USERS, type Db, type SeedUser } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * Search by consumer number and phone in every list, through the app's own
 * repositories against the real database (the request's client is swapped in
 * for the cookie one): the `or()` that lib/search.ts builds is one PostgREST
 * accepts, it finds a number typed with spaces, dashes, +91 or a trunk 0, each
 * viewer still finds only what they may see, and the browser's predicate
 * agrees with the server on which rows match.
 *
 * tests/integration/search-views.test.ts pins the keys the views carry.
 */
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.current }));

import { projectsRepository } from "@/server/data/projects.repository";
import { ticketsRepository } from "@/server/data/tickets.repository";
import { workOrdersRepository } from "@/server/data/work-orders.repository";
import type { PageParams } from "@/lib/pagination";
import {
  PROJECT_SEARCH,
  TICKET_SEARCH,
  WORK_ORDER_SEARCH,
  matchesSearch,
  type SearchSpec,
} from "@/lib/search";
import type { ProjectListRow, TicketListRow, WorkOrderListRow } from "@/lib/types";

const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

/** n random digits, so this run's numbers match nothing else. */
const digits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join("");

/** A 13-digit KSEB consumer number, stored with spaces, a dash and a slash. */
const SALE_KEY = `1157${digits(9)}`;
const SALE_CONSUMER = `${SALE_KEY.slice(0, 5)} ${SALE_KEY.slice(5, 9)}-${SALE_KEY.slice(9, 11)}/${SALE_KEY.slice(11)}`;
/** A mobile stored with +91 and spaces. */
const SALE_MOBILE = `9${digits(9)}`;
const SALE_PHONE = `+91 ${SALE_MOBILE.slice(0, 5)} ${SALE_MOBILE.slice(5)}`;

/** A service-only plant: a dotted consumer number, and two numbers in its phone field. */
const PLANT_KEY = `1158${digits(9)}`;
const PLANT_CONSUMER = `${PLANT_KEY.slice(0, 4)}.${PLANT_KEY.slice(4, 8)}.${PLANT_KEY.slice(8)}`;
const PLANT_LANDLINE = `2${digits(6)}`;
const PLANT_MOBILE = `8${digits(9)}`;
const PLANT_PHONE = `0471-${PLANT_LANDLINE}, ${PLANT_MOBILE}`;

const CLIENT = `Search Everywhere ${RUN}`;
const PLANT_CLIENT = `Search Plant ${RUN}`;

let workOrderId: string;
let projectId: string;
let saleTicket: string;
let plantTicket: string;

function params(q: string, over: Partial<PageParams> = {}): PageParams {
  return { page: 1, pageSize: 100, q, sort: null, dir: "desc", filters: {}, ...over };
}

/** Run the repositories as `user`, the way a request signed in as them would. */
async function as(user: SeedUser): Promise<void> {
  session.current = await signedInAs(user);
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

beforeAll(async () => {
  ({ workOrderId, projectId } = await fx.approvedProject({
    workOrder: {
      client_name: CLIENT,
      consumer_number: SALE_CONSUMER,
      client_phone: SALE_PHONE,
      address: `House ${RUN}, Kowdiar`,
    },
    project: {
      is_completed: true,
      current_stage: "plant_commissioning",
      completed_at: "2026-09-01T06:30:00Z",
    },
  }));
  saleTicket = await fx.ticket({
    project_id: projectId,
    assigned_to: USERS.anil.id,
    nature_of_complaint: RUN,
  });
  const plantId = await fx.plant({
    client_name: PLANT_CLIENT,
    consumer_number: PLANT_CONSUMER,
    client_phone: PLANT_PHONE,
  });
  plantTicket = await fx.ticket({
    service_plant_id: plantId,
    assigned_to: USERS.anil.id,
    nature_of_complaint: RUN,
  });
});

afterAll(async () => {
  session.current = null;
  await fx.cleanup();
});

/** The sale's consumer number and phone, typed every way a caller reads them out. */
const SALE_SEARCHES = [
  SALE_KEY,
  `${SALE_KEY.slice(0, 4)}-${SALE_KEY.slice(4, 8)}-${SALE_KEY.slice(8)}`,
  `${SALE_KEY.slice(0, 7)} ${SALE_KEY.slice(7)}`,
  SALE_MOBILE,
  `+91 ${SALE_MOBILE}`,
  `0${SALE_MOBILE.slice(0, 5)}-${SALE_MOBILE.slice(5)}`,
  `91${SALE_MOBILE}`,
];

describe("work orders", () => {
  it.each(SALE_SEARCHES)("the office finds the sale by %s", async (q) => {
    await as(USERS.admin);
    const { rows } = await workOrdersRepository.page(params(q));
    expect(ids(rows)).toEqual([workOrderId]);
  });

  it("the coordinator on the sale finds it; another coordinator does not", async () => {
    await as(USERS.rahul);
    expect(ids((await workOrdersRepository.page(params(SALE_MOBILE))).rows)).toEqual([workOrderId]);
    await as(USERS.priya);
    expect((await workOrdersRepository.page(params(SALE_MOBILE))).total).toBe(0);
  });
});

describe("projects", () => {
  it.each(SALE_SEARCHES)("the office finds the commissioned project by %s", async (q) => {
    await as(USERS.admin);
    const { rows } = await projectsRepository.page(params(q));
    expect(ids(rows)).toEqual([projectId]);
  });

  it("finds it by the address too", async () => {
    await as(USERS.rahul);
    expect(ids((await projectsRepository.page(params(`House ${RUN}`))).rows)).toEqual([projectId]);
    await as(USERS.arun);
    expect((await projectsRepository.page(params(`House ${RUN}`))).total).toBe(0);
  });
});

describe("the service desk's tickets", () => {
  it.each([USERS.admin, USERS.supervisor])("finds the sale's ticket by its client's numbers (%#)", async (user) => {
    await as(user);
    for (const q of SALE_SEARCHES) {
      expect(ids((await ticketsRepository.page(params(q))).rows), q).toEqual([saleTicket]);
    }
  });

  it.each([
    PLANT_KEY,
    PLANT_CONSUMER.replace(/\./g, " "),
    PLANT_MOBILE,
    `+91 ${PLANT_MOBILE.slice(0, 5)} ${PLANT_MOBILE.slice(5)}`,
    `0471 ${PLANT_LANDLINE}`,
    `+91 471 ${PLANT_LANDLINE}`,
  ])("finds a service-only plant's ticket by %s", async (q) => {
    await as(USERS.supervisor);
    expect(ids((await ticketsRepository.page(params(q))).rows)).toEqual([plantTicket]);
  });

  it("finds the seeded plant's tickets by its consumer number typed without the spaces", async () => {
    await as(USERS.supervisor);
    const { rows } = await ticketsRepository.page(params("1145678901234"));
    expect(rows.map((r) => r.ticket_no).sort()).toEqual(["BSS-2606-1006", "BSS-2606-1007"]);
  });

  it("takes a search with quotes, commas and brackets without failing", async () => {
    await as(USERS.admin);
    // PostgREST would refuse the or() if any of them reached it.
    await expect(
      ticketsRepository.page(params(`"${CLIENT}", (${SALE_KEY}) 100%*\\`)),
    ).resolves.toMatchObject({ page: 1 });
    expect(ids((await ticketsRepository.page(params(`"${CLIENT}"`))).rows)).toEqual([saleTicket]);
    expect(ids((await ticketsRepository.page(params(`${CLIENT},`))).rows)).toEqual([saleTicket]);
  });
});

describe("a coordinator's tickets", () => {
  it("finds their client's ticket by phone, without the charges — never a plant's", async () => {
    await as(USERS.rahul);
    const { rows } = await ticketsRepository.page(params(`0${SALE_MOBILE}`), {
      withCharges: false,
    });
    expect(ids(rows)).toEqual([saleTicket]);
    expect(rows[0].total).toBeNull();
    expect(
      (await ticketsRepository.page(params(PLANT_KEY), { withCharges: false })).total,
    ).toBe(0);
  });
});

describe("an engineer's worklist", () => {
  it("finds the engineer's own jobs by the site's numbers, a plant's included", async () => {
    await as(USERS.anil);
    expect(ids((await ticketsRepository.pageForEngineer(params(`+91 ${SALE_MOBILE}`))).rows)).toEqual([
      saleTicket,
    ]);
    expect(ids((await ticketsRepository.pageForEngineer(params(PLANT_KEY))).rows)).toEqual([
      plantTicket,
    ]);
    expect(
      ids((await ticketsRepository.pageForEngineer(params(`0471-${PLANT_LANDLINE}`))).rows),
    ).toEqual([plantTicket]);
  });

  it("finds nothing of another engineer's", async () => {
    await as(USERS.vineeth);
    expect((await ticketsRepository.pageForEngineer(params(SALE_KEY))).total).toBe(0);
    expect((await ticketsRepository.pageForEngineer(params(PLANT_MOBILE))).total).toBe(0);
  });
});

describe("the browser's predicate agrees with the server", () => {
  const QUERIES = [
    SALE_KEY,
    `+91 ${SALE_MOBILE}`,
    `0471 ${PLANT_LANDLINE}`,
    PLANT_CONSUMER,
    "Anand",
    "kumar",
    "Kowdiar",
    "1145678901234",
    "9847",
    "BSS-2606",
  ];

  type ListView = "work_orders_list" | "projects_list" | "service_tickets_list";

  /** Every row the office can read in a list, straight from the view. */
  async function everything<T>(view: ListView): Promise<T[]> {
    const admin: Db = await signedInAs(USERS.admin);
    return must(await admin.from(view).select("*").limit(1000), view) as T[];
  }

  async function agree<Row extends { id: string }>(
    view: ListView,
    spec: SearchSpec<Row>,
    serverPage: (q: string) => Promise<{ rows: Row[]; total: number }>,
  ) {
    const all = await everything<Row>(view);
    await as(USERS.admin);
    for (const q of QUERIES) {
      const server = await serverPage(q);
      expect(server.total, `${view} "${q}" fits a page`).toBeLessThanOrEqual(100);
      const browser = all.filter((row) => matchesSearch(row, q, spec));
      expect(ids(server.rows), `${view} "${q}"`).toEqual(ids(browser));
    }
  }

  it("on the work orders", async () => {
    await agree<WorkOrderListRow>("work_orders_list", WORK_ORDER_SEARCH, (q) =>
      workOrdersRepository.page(params(q)),
    );
  });

  it("on the projects", async () => {
    await agree<ProjectListRow>("projects_list", PROJECT_SEARCH, (q) =>
      projectsRepository.page(params(q)),
    );
  });

  it("on the tickets", async () => {
    await agree<TicketListRow>("service_tickets_list", TICKET_SEARCH, (q) =>
      ticketsRepository.page(params(q)),
    );
  });
});
