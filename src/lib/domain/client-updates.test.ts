import { describe, expect, it } from "vitest";
import { STAGE_ORDER } from "@/lib/constants";
import type { MilestoneStatus, ProjectStage } from "@/lib/types";
import {
  clientUpdate,
  clientUpdateLinks,
  clientUpdates,
  completedUpdate,
  documentsUpdate,
  isClientUpdateKey,
  milestoneClientUpdate,
  stageDoneUpdate,
  startedUpdate,
  whatsappUnavailableReason,
  withClientUpdate,
  type ClientUpdateFacts,
} from "./client-updates";

const STARTED = "2026-11-01T06:00:00Z";

/** The nine steps, the first `done` completed in order (a day apart after the start). */
function steps(done: number, at: (i: number) => string | null = (i) => `2026-11-${String(i + 2).padStart(2, "0")}T06:00:00Z`) {
  return STAGE_ORDER.map((stage, i) => ({
    stage,
    sort_order: i + 1,
    status: (i < done ? "completed" : i === done ? "in_progress" : "pending") as MilestoneStatus,
    completed_at: i < done ? at(i) : null,
  }));
}

/** Anand's 3kW solar plant, live, with the first four steps done. */
function facts(over: Partial<ClientUpdateFacts> = {}): ClientUpdateFacts {
  return {
    clientName: "Anand Kumar",
    plan: "solar",
    capacity: "3kW",
    startedAt: STARTED,
    isCompleted: false,
    completedAt: null,
    cancellation: null,
    documentsHandedOverOn: null,
    milestones: steps(4),
    ...over,
  };
}

const COMMISSIONED = {
  isCompleted: true,
  completedAt: "2026-12-12T09:00:00Z",
  milestones: steps(9),
} satisfies Partial<ClientUpdateFacts>;

const customPlan = (over: Partial<ClientUpdateFacts> = {}) =>
  facts({
    plan: "custom",
    capacity: "Inverter + panel",
    milestones: [
      { stage: "plant_commissioning", sort_order: 9, status: "in_progress", completed_at: null },
    ],
    ...over,
  });

describe("the messages", () => {
  it("work started: the plant, signed by the company", () => {
    expect(startedUpdate(facts())).toEqual({
      key: "started",
      label: "Work started",
      text: [
        "Dear Anand Kumar,",
        "",
        "Work on your 3kW solar plant has started. We will keep you updated.",
        "",
        "— BSS Solar",
      ].join("\n"),
    });
  });

  it("a step done, with the step that comes next", () => {
    expect(stageDoneUpdate(facts(), "material_dispatch")).toEqual({
      key: "done.material_dispatch",
      label: "Material Dispatch (Panels & Structure) complete",
      text: [
        "Dear Anand Kumar,",
        "",
        "An update on your 3kW solar plant: Material Dispatch (Panels & Structure) is complete.",
        "Next: Structure Fabrication.",
        "",
        "— BSS Solar",
      ].join("\n"),
    });
  });

  it("'next' is the project's current step, even after a step done out of order", () => {
    const milestones = steps(4).map((m) =>
      m.stage === "wcr_submitted" ? { ...m, status: "completed" as const, completed_at: "2026-11-20T06:00:00Z" } : m,
    );
    expect(stageDoneUpdate(facts({ milestones }), "wcr_submitted")?.text).toContain(
      "WCR Submitted to KSEB is complete.\nNext: Structure Fabrication.",
    );
  });

  it("commissioned, on the day on record", () => {
    expect(completedUpdate(facts(COMMISSIONED))).toEqual({
      key: "commissioned",
      label: "Plant commissioned",
      text: [
        "Dear Anand Kumar,",
        "",
        "Your 3kW solar plant was commissioned on 12 Dec 2026. Thank you for choosing us.",
        "",
        "— BSS Solar",
      ].join("\n"),
    });
  });

  it("commissioned on a day never recorded: no day is made up", () => {
    expect(completedUpdate(facts({ ...COMMISSIONED, completedAt: null }))?.text).toContain(
      "Your 3kW solar plant was commissioned. Thank you for choosing us.",
    );
  });

  it("a custom plan is an order, and is handed over", () => {
    expect(startedUpdate(customPlan())?.text).toContain(
      "Work on your order (Inverter + panel) has started.",
    );
    const handedOver = completedUpdate(
      customPlan({
        isCompleted: true,
        completedAt: "2026-12-12T09:00:00Z",
        milestones: [
          { stage: "plant_commissioning", sort_order: 9, status: "completed", completed_at: "2026-12-12T09:00:00Z" },
        ],
      }),
    );
    expect(handedOver?.label).toBe("Handed over");
    expect(handedOver?.text).toContain(
      "Your order (Inverter + panel) was handed over on 12 Dec 2026. Thank you for choosing us.",
    );
  });

  it("documents handed over, on the day recorded", () => {
    expect(documentsUpdate(facts({ ...COMMISSIONED, documentsHandedOverOn: "2026-12-14" }))).toEqual({
      key: "documents",
      label: "Documents handed over",
      text: [
        "Dear Anand Kumar,",
        "",
        "All the invoices and certificates for your 3kW solar plant were handed over on 14 Dec 2026. Please keep them safe.",
        "",
        "— BSS Solar",
      ].join("\n"),
    });
  });

  it("says no more than the record holds: no capacity, no name", () => {
    expect(startedUpdate(facts({ capacity: " ", clientName: "  " }))?.text).toBe(
      ["Dear customer,", "", "Work on your solar plant has started. We will keep you updated.", "", "— BSS Solar"].join(
        "\n",
      ),
    );
    expect(startedUpdate(customPlan({ capacity: null }))?.text).toContain("Work on your order has started.");
  });
});

describe("only what is true of the project now", () => {
  it("nothing for a cancelled or refunded project", () => {
    for (const cancellation of ["cancelled", "refunded"] as const) {
      const f = facts({ cancellation, documentsHandedOverOn: "2026-12-14" });
      expect(clientUpdates(f)).toEqual([]);
      expect(startedUpdate(f)).toBeNull();
      expect(stageDoneUpdate(f, "material_dispatch")).toBeNull();
      expect(completedUpdate(facts({ ...COMMISSIONED, cancellation }))).toBeNull();
      expect(documentsUpdate(f)).toBeNull();
    }
  });

  it("a step not done, the last step, or a completed project has no step message", () => {
    expect(stageDoneUpdate(facts(), "structure_fabrication")).toBeNull();
    expect(stageDoneUpdate(facts(), "plant_commissioning")).toBeNull();
    expect(stageDoneUpdate(facts(COMMISSIONED), "material_dispatch")).toBeNull();
    // A custom plan's only step is its handover.
    expect(stageDoneUpdate(customPlan(), "plant_commissioning")).toBeNull();
  });

  it("'work started' stops fitting once the plant is commissioned; the commissioning only then", () => {
    expect(startedUpdate(facts(COMMISSIONED))).toBeNull();
    expect(completedUpdate(facts())).toBeNull();
    expect(documentsUpdate(facts(COMMISSIONED))).toBeNull();
  });
});

describe("clientUpdates — the menu, most relevant first", () => {
  it("in progress: the step done last and what is next, then the start", () => {
    expect(clientUpdates(facts()).map((u) => u.key)).toEqual(["done.material_dispatch", "started"]);
  });

  it("steps done before the project started (the feasibility steps on approval) come after the start", () => {
    // Approved with its feasibility date: three steps done on the feasibility day.
    const approved = facts({
      milestones: steps(3, () => "2026-10-20T18:30:00Z"),
    });
    expect(clientUpdates(approved).map((u) => u.key)).toEqual([
      "started",
      "done.kseb_feasibility_clearance",
    ]);
    // Imported: the steps done carry no day.
    expect(clientUpdates(facts({ milestones: steps(5, () => null) })).map((u) => u.key)).toEqual([
      "started",
      "done.structure_fabrication",
    ]);
  });

  it("the step done last is the newest, not the furthest along", () => {
    const milestones = steps(4).map((m) =>
      m.stage === "site_feasibility_survey" ? { ...m, completed_at: "2026-11-30T06:00:00Z" } : m,
    );
    expect(clientUpdates(facts({ milestones }))[0].key).toBe("done.site_feasibility_survey");
  });

  it("nothing done yet: the start only", () => {
    expect(clientUpdates(facts({ milestones: steps(0) })).map((u) => u.key)).toEqual(["started"]);
    expect(clientUpdates(customPlan()).map((u) => u.key)).toEqual(["started"]);
  });

  it("commissioned: the commissioning; once the documents are handed over, that first", () => {
    expect(clientUpdates(facts(COMMISSIONED)).map((u) => u.key)).toEqual(["commissioned"]);
    expect(
      clientUpdates(facts({ ...COMMISSIONED, documentsHandedOverOn: "2026-12-14" })).map((u) => u.key),
    ).toEqual(["documents", "commissioned"]);
  });
});

describe("clientUpdate — the one an action asks for", () => {
  it("finds the message when it fits, and nothing when it does not", () => {
    expect(clientUpdate(facts(), "started")?.label).toBe("Work started");
    expect(clientUpdate(facts(), "done.kseb_portal_registration")?.text).toContain(
      "KSEB Portal Registration / PM Surya Ghar is complete.\nNext: Structure Fabrication.",
    );
    expect(clientUpdate(facts(), "done.panel_installation")).toBeNull();
    expect(clientUpdate(facts(), "commissioned")).toBeNull();
    expect(clientUpdate(facts(), "documents")).toBeNull();
    expect(clientUpdate(facts(COMMISSIONED), "commissioned")?.label).toBe("Plant commissioned");
    expect(clientUpdate(facts(COMMISSIONED), "started")).toBeNull();
    expect(
      clientUpdate(facts({ ...COMMISSIONED, documentsHandedOverOn: "2026-12-14" }), "documents")?.label,
    ).toBe("Documents handed over");
  });
});

describe("keys in the URL", () => {
  it("recognises the four kinds of update and nothing else", () => {
    for (const key of ["started", "commissioned", "documents", "done.material_dispatch", "done.plant_commissioning"]) {
      expect(isClientUpdateKey(key), key).toBe(true);
    }
    for (const value of ["", "done.", "done.nowhere", "material_dispatch", "Started", undefined, null, ["started"], 1]) {
      expect(isClientUpdateKey(value), String(value)).toBe(false);
    }
  });

  it("appends ?wa= after whatever is on the path, the flash toast's parameters included", () => {
    expect(withClientUpdate("/projects/p1", "done.material_dispatch")).toBe(
      "/projects/p1?wa=done.material_dispatch",
    );
    expect(withClientUpdate("/work-orders/wo1?flash=Approved&flashType=success", "started")).toBe(
      "/work-orders/wo1?flash=Approved&flashType=success&wa=started",
    );
  });
});

describe("milestoneClientUpdate", () => {
  const change = (stage: ProjectStage, newlyCompleted: boolean, commissioned = false) =>
    milestoneClientUpdate({ stage, newlyCompleted, commissioned });

  it("a step newly completed is announced, the commissioning as such", () => {
    expect(change("material_dispatch", true)).toBe("done.material_dispatch");
    expect(change("plant_commissioning", true, true)).toBe("commissioned");
    // Completing an earlier step that leaves nothing open also commissions.
    expect(change("wcr_submitted", true, true)).toBe("commissioned");
  });

  it("nothing for a note, a step started or reopened, or the last step done out of order", () => {
    expect(change("material_dispatch", false)).toBeNull();
    expect(change("plant_commissioning", true)).toBeNull();
  });
});

describe("whatsappUnavailableReason", () => {
  it("is null for a mobile number, and says why otherwise", () => {
    expect(whatsappUnavailableReason("98470 11111")).toBeNull();
    expect(whatsappUnavailableReason("0471-2439322, 98470 11111")).toBeNull();
    expect(whatsappUnavailableReason(null)).toBe("No client phone number on file.");
    expect(whatsappUnavailableReason("  ")).toBe("No client phone number on file.");
    expect(whatsappUnavailableReason("0471-2439322")).toBe(
      "Could not read a mobile number from the client's phone, so WhatsApp cannot be opened.",
    );
    // Two mobiles set apart by a space or a note are read, not refused.
    expect(whatsappUnavailableReason("9847011111 9847022222")).toBeNull();
    expect(whatsappUnavailableReason("9847011111 (Wife) 9847022222")).toBeNull();
  });

  it("asks for the country code to be checked when a \"+\" stands before a mobile without one", () => {
    expect(whatsappUnavailableReason("+98470 11111")).toBe(
      "Check the country code in the client's phone number — an Indian mobile needs +91 before its 10 digits.",
    );
    expect(clientUpdateLinks("+98470 11111", clientUpdates(facts())).links).toEqual([]);
  });
});

describe("clientUpdateLinks", () => {
  const updates = clientUpdates(facts());

  it("turns each message into a link to the customer's chat, in order", () => {
    const { links, unavailable } = clientUpdateLinks("98470 11111", updates);
    expect(unavailable).toBeNull();
    expect(links.map((l) => [l.key, l.label])).toEqual([
      ["done.material_dispatch", "Material Dispatch (Panels & Structure) complete"],
      ["started", "Work started"],
    ]);
    expect(links[1].href).toBe(
      `https://wa.me/919847011111?text=${encodeURIComponent(updates[1].text)}`,
    );
  });

  it("says why there is no link when the phone cannot take WhatsApp", () => {
    expect(clientUpdateLinks("0471-2439322", updates)).toEqual({
      links: [],
      unavailable: "Could not read a mobile number from the client's phone, so WhatsApp cannot be opened.",
    });
    expect(clientUpdateLinks(null, updates).unavailable).toBe("No client phone number on file.");
  });

  it("has nothing to say when there is nothing to send", () => {
    expect(clientUpdateLinks("0471-2439322", [])).toEqual({ links: [], unavailable: null });
  });
});
