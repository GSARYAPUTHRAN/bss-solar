import { describe, it, expect } from "vitest";
import {
  commissionsProject,
  completionStamp,
  COORDINATOR_STAGE,
  METER_DUE_AFTER_STAGE,
  isNewlyCompleted,
  progressEvents,
} from "./project-progress";

const NOW = "2026-10-10T08:00:00.000Z";
const EARLIER = "2026-09-01T05:30:00.000Z";

describe("completionStamp", () => {
  it("stamps now when something becomes completed", () => {
    expect(
      completionStamp({ wasCompleted: false, previous: null, completed: true, now: NOW }),
    ).toBe(NOW);
  });

  it("keeps the original instant when an already-completed record is re-saved", () => {
    // A note edit on a commissioned project must not move completed_at — it
    // stops the feasibility clock.
    expect(
      completionStamp({ wasCompleted: true, previous: EARLIER, completed: true, now: NOW }),
    ).toBe(EARLIER);
  });

  it("never invents a date for an already-completed record that has none", () => {
    // An imported commissioned project (or milestone) is completed with the
    // date "not recorded"; saving a note on it must not stamp the day of the edit.
    expect(
      completionStamp({ wasCompleted: true, previous: null, completed: true, now: NOW }),
    ).toBeNull();
  });

  it("clears the stamp when the record is no longer completed", () => {
    expect(
      completionStamp({ wasCompleted: true, previous: EARLIER, completed: false, now: NOW }),
    ).toBeNull();
    expect(
      completionStamp({ wasCompleted: false, previous: null, completed: false, now: NOW }),
    ).toBeNull();
  });

  it("stamps again when a reopened record is completed anew", () => {
    // Reopened (stamp cleared), then completed: a real transition.
    expect(
      completionStamp({ wasCompleted: false, previous: null, completed: true, now: NOW }),
    ).toBe(NOW);
  });
});

describe("isNewlyCompleted", () => {
  it.each([
    ["pending", "completed", true],
    ["in_progress", "completed", true],
    ["completed", "completed", false],
    ["pending", "in_progress", false],
    ["completed", "pending", false],
  ] as const)("%s → %s is %s", (before, after, expected) => {
    expect(isNewlyCompleted(before, after)).toBe(expected);
  });
});

describe("the meter step", () => {
  it("is the step after WCR, and the only one a coordinator updates", () => {
    expect(COORDINATOR_STAGE).toBe("meter_installation");
    expect(METER_DUE_AFTER_STAGE).toBe("wcr_submitted");
  });
});

describe("progressEvents", () => {
  const change = {
    actorId: "admin-1",
    project: {
      id: "p-1",
      coordinatorIds: ["coord-1"],
      clientName: "Anand Kumar",
      planType: "solar",
    },
  } as const;

  it("announces a newly completed milestone to the coordinator", () => {
    expect(
      progressEvents({ ...change, completedStage: "material_dispatch", commissioned: false }),
    ).toEqual([
      {
        type: "project.milestone_completed",
        actorId: "admin-1",
        coordinatorIds: ["coord-1"],
        projectId: "p-1",
        clientName: "Anand Kumar",
        stage: "material_dispatch",
      },
    ]);
  });

  it("announces commissioning once, superseding the final milestone's notice", () => {
    expect(
      progressEvents({ ...change, completedStage: "plant_commissioning", commissioned: true }),
    ).toEqual([
      {
        type: "project.commissioned",
        actorId: "admin-1",
        coordinatorIds: ["coord-1"],
        projectId: "p-1",
        clientName: "Anand Kumar",
        planType: "solar",
      },
    ]);
  });

  it("carries the plan, so a custom plan is announced as handed over", () => {
    const [event] = progressEvents({
      ...change,
      project: { ...change.project, planType: "custom" },
      completedStage: "plant_commissioning",
      commissioned: true,
    });
    expect(event).toMatchObject({ type: "project.commissioned", planType: "custom" });
  });

  it("names every coordinator of a shared sale", () => {
    const project = { ...change.project, coordinatorIds: ["coord-1", "coord-2"] };
    const events = [
      ...progressEvents({ ...change, project, completedStage: "material_dispatch", commissioned: false }),
      ...progressEvents({ ...change, project, completedStage: "plant_commissioning", commissioned: true }),
    ];
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event).toMatchObject({ coordinatorIds: ["coord-1", "coord-2"] });
    }
  });

  it("WCR submitted says the meter is due, instead of the generic notice", () => {
    expect(
      progressEvents({ ...change, completedStage: "wcr_submitted", commissioned: false }),
    ).toEqual([
      {
        type: "project.meter_due",
        actorId: "admin-1",
        coordinatorIds: ["coord-1"],
        projectId: "p-1",
        clientName: "Anand Kumar",
      },
    ]);
  });

  it("the meter installed says KSEB inspection is next, with the day it was done", () => {
    expect(
      progressEvents({
        ...change,
        completedStage: "meter_installation",
        commissioned: false,
        doneOn: "2026-12-12",
      }),
    ).toEqual([
      {
        type: "project.meter_installed",
        actorId: "admin-1",
        coordinatorIds: ["coord-1"],
        projectId: "p-1",
        clientName: "Anand Kumar",
        doneOn: "2026-12-12",
      },
    ]);
    const [noDay] = progressEvents({
      ...change,
      completedStage: "meter_installation",
      commissioned: false,
    });
    expect(noDay).toMatchObject({ doneOn: null });
  });

  it("is silent when nothing was completed", () => {
    expect(progressEvents({ ...change, completedStage: null, commissioned: false })).toEqual(
      [],
    );
  });
});

describe("commissionsProject", () => {
  const steps = [
    { id: "m1", stage: "site_feasibility_survey", sort_order: 1, status: "completed" },
    { id: "m2", stage: "kseb_feasibility_clearance", sort_order: 2, status: "in_progress" },
    { id: "m3", stage: "plant_commissioning", sort_order: 3, status: "pending" },
  ] as const;

  it("is the change that completes the last open step", () => {
    const lastOpen = [steps[0], { ...steps[1], status: "completed" as const }, steps[2]];
    expect(
      commissionsProject({ milestones: lastOpen, milestoneId: "m3", status: "completed", isCompleted: false }),
    ).toBe(true);
  });

  it("is not an earlier step, or a status short of completed", () => {
    expect(
      commissionsProject({ milestones: [...steps], milestoneId: "m2", status: "completed", isCompleted: false }),
    ).toBe(false);
    const lastOpen = [steps[0], { ...steps[1], status: "completed" as const }, steps[2]];
    expect(
      commissionsProject({ milestones: lastOpen, milestoneId: "m3", status: "in_progress", isCompleted: false }),
    ).toBe(false);
  });

  it("is not a re-save on a project that is commissioned already", () => {
    const done = steps.map((m) => ({ ...m, status: "completed" as const }));
    expect(
      commissionsProject({ milestones: done, milestoneId: "m3", status: "completed", isCompleted: true }),
    ).toBe(false);
  });

  it("completes a custom plan's only step", () => {
    expect(
      commissionsProject({
        milestones: [{ id: "h", stage: "plant_commissioning", sort_order: 9, status: "in_progress" }],
        milestoneId: "h",
        status: "completed",
        isCompleted: false,
      }),
    ).toBe(true);
  });

  it("is nothing for an unknown milestone or none at all", () => {
    expect(
      commissionsProject({ milestones: [...steps], milestoneId: "gone", status: "completed", isCompleted: false }),
    ).toBe(false);
    expect(
      commissionsProject({ milestones: [], milestoneId: "m1", status: "completed", isCompleted: false }),
    ).toBe(false);
  });
});
