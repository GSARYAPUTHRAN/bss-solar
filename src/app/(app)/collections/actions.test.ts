import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "@/lib/types";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/server/data/collections.repository", () => ({
  collectionsRepository: {
    create: vi.fn(),
    byRequestId: vi.fn(),
    history: vi.fn(),
    load: vi.fn(),
    dueCounts: vi.fn(),
  },
}));
vi.mock("@/server/collections", () => ({
  loadCollectionDesk: vi.fn(),
  loggedOn: (at: string) => at.slice(0, 10),
}));
vi.mock("@/lib/format", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/format")>()),
  todayISO: () => "2026-12-18",
}));

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { collectionsRepository } from "@/server/data/collections.repository";
import { loadCollectionDesk } from "@/server/collections";
import { exportCollections, followupHistory, logFollowup } from "./actions";

const repo = vi.mocked(collectionsRepository);
const WO = "00000000-0000-4000-8000-000000000001";
const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Admin" } as Profile;

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAdmin).mockResolvedValue(ADMIN);
});

describe("the collection desk's actions refuse anyone outside the office", () => {
  beforeEach(() => {
    vi.mocked(requireAdmin).mockImplementation(async () => redirect("/"));
  });

  it("logFollowup, followupHistory and exportCollections each redirect before touching data", async () => {
    await expect(logFollowup(null, form({ work_order_id: WO, outcome: "called" }))).rejects.toThrow("REDIRECT:/");
    await expect(followupHistory(WO)).rejects.toThrow("REDIRECT:/");
    await expect(exportCollections({})).rejects.toThrow("REDIRECT:/");
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.history).not.toHaveBeenCalled();
    expect(loadCollectionDesk).not.toHaveBeenCalled();
  });
});

describe("logFollowup", () => {
  it("saves a promise and refreshes the desk and the dashboard", async () => {
    repo.create.mockResolvedValue({ error: null });
    const result = await logFollowup(
      null,
      form({ work_order_id: WO, outcome: "promised", promised_on: "2026-12-24", note: " will pay " }),
    );
    expect(result).toEqual({ ok: true, data: { message: "Follow-up saved." } });
    expect(repo.create).toHaveBeenCalledWith(
      {
        workOrderId: WO,
        outcome: "promised",
        note: "will pay",
        promisedOn: "2026-12-24",
        nextFollowupOn: null,
      },
      null,
    );
    expect(repo.byRequestId).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/collections");
  });

  it("refuses a promise with no day, without saving", async () => {
    const result = await logFollowup(null, form({ work_order_id: WO, outcome: "promised" }));
    expect(result).toMatchObject({ ok: false });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("passes on the database's refusal", async () => {
    repo.create.mockResolvedValue({ error: "This sale could not be found." });
    const result = await logFollowup(null, form({ work_order_id: WO, outcome: "called" }));
    expect(result).toEqual({ ok: false, error: "This sale could not be found." });
  });
});

describe("logFollowup, sent twice", () => {
  const REQUEST = "11111111-1111-4111-8111-111111111111";
  const sent = () => form({ work_order_id: WO, outcome: "called", note: "no answer", request_id: REQUEST });
  const logged = (overrides: Record<string, unknown> = {}) => ({
    id: "f-1",
    workOrderId: WO,
    outcome: "called" as const,
    note: "no answer",
    promisedOn: null,
    nextFollowupOn: null,
    createdByName: null,
    createdAt: "2026-12-18T05:00:00.000Z",
    ...overrides,
  });

  it("sends the form's request id with the first send", async () => {
    repo.byRequestId.mockResolvedValue(null);
    repo.create.mockResolvedValue({ error: null });
    expect(await logFollowup(null, sent())).toEqual({ ok: true, data: { message: "Follow-up saved." } });
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ workOrderId: WO }), REQUEST);
  });

  it("answers a repeat with the first send's follow-up and writes nothing", async () => {
    repo.byRequestId.mockResolvedValue(logged());
    expect(await logFollowup(null, sent())).toEqual({ ok: true, data: { message: "Follow-up saved." } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("answers the loser of two sends at once with the one that landed", async () => {
    repo.byRequestId.mockResolvedValueOnce(null).mockResolvedValueOnce(logged());
    repo.create.mockResolvedValue({ error: "dup", duplicate: true });
    expect(await logFollowup(null, sent())).toEqual({ ok: true, data: { message: "Follow-up saved." } });
  });

  it("refuses an id already used on another sale", async () => {
    repo.byRequestId.mockResolvedValue(logged({ workOrderId: "00000000-0000-4000-8000-000000000002" }));
    expect(await logFollowup(null, sent())).toEqual({
      ok: false,
      error: "This form was already used for another entry — close it and open it again.",
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("refuses a repeat edited since, naming what was saved", async () => {
    repo.byRequestId.mockResolvedValue(logged({ outcome: "no_answer" }));
    const result = await logFollowup(null, sent());
    expect(result).toMatchObject({ ok: false });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("refuses an id that is not a UUID", async () => {
    const result = await logFollowup(
      null,
      form({ work_order_id: WO, outcome: "called", request_id: "nope" }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe("followupHistory", () => {
  it("refuses an id that is not one", async () => {
    expect(await followupHistory("../x")).toMatchObject({ ok: false });
    expect(repo.history).not.toHaveBeenCalled();
  });
});
