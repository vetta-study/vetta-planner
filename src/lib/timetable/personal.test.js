// Personal TUMonline layer (integrations spec §I3.4): events → weekly blocks in
// the term's zone, clashes recomputed with them, and "Add to my plan" only
// through the planner's addToPlan (placement rules not bypassed).

import { describe, expect, it, vi } from "vitest";
import { mkPlanEntry } from "../planHelpers.js";
import { addCalendarCourses, localParts, personalEntries, plannedAdds, withPersonalOverlay } from "./personal.js";
import { buildTimetableModel } from "./view.js";

const TERM = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-19",
  lectureEnd: "2027-02-12",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
};
const ev = (id, startsAt, endsAt, over = {}) => ({
  id,
  startsAt,
  endsAt,
  allDay: false,
  title: "Thermodynamik VO",
  location: "MW 0001",
  status: "confirmed",
  kind: "lecture",
  courseCode: null,
  ...over,
});

describe("localParts", () => {
  it("reads the wall clock of the term's zone across DST", () => {
    expect(localParts("2026-10-19T08:00:00Z", "Europe/Berlin")).toEqual({ date: "2026-10-19", weekday: 1, min: 600 });
    expect(localParts("2026-11-02T09:00:00Z", "Europe/Berlin")).toEqual({ date: "2026-11-02", weekday: 1, min: 600 });
  });
});

describe("personalEntries", () => {
  it("folds weekly occurrences into one block with its dates, inside the lecture period only", () => {
    const blocks = personalEntries(
      [
        ev(1, "2026-10-19T08:00:00Z", "2026-10-19T09:30:00Z"),
        ev(2, "2026-11-02T09:00:00Z", "2026-11-02T10:30:00Z"),
        ev(3, "2026-09-01T08:00:00Z", "2026-09-01T09:30:00Z"), // before the term
        ev(4, "2026-10-25T08:00:00Z", "2026-10-25T09:00:00Z"), // a Sunday
        ev(5, "2026-10-20T00:00:00Z", "2026-10-21T00:00:00Z", { allDay: true }),
        ev(6, "2026-10-26T09:00:00Z", "2026-10-26T10:30:00Z", { status: "cancelled" }),
      ],
      TERM
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      code: "Thermodynamik VO",
      title: "Thermodynamik VO",
      weekday: 1,
      startMin: 600,
      endMin: 690,
      dates: ["2026-10-19", "2026-11-02"],
      personal: true,
      cancelled: false,
    });
    expect(blocks[1]).toMatchObject({ cancelled: true, dates: ["2026-10-26"] });
  });
});

describe("withPersonalOverlay", () => {
  const session = {
    id: 1,
    termId: 7,
    courseCode: "MW1",
    kind: "lecture",
    groupLabel: null,
    weekday: 1,
    startMin: 630,
    endMin: 720,
    weeks: null,
    room: null,
    note: null,
    revision: 0,
  };
  const model = buildTimetableModel({
    data: { terms: [TERM], sessions: [session], exams: [] },
    anchor: { academicYear: 2026, slot: 1, period: 1 },
    groups: {},
    planEntries: [{ course: { code: "MW1", name: "Planned", ec: 5, span: 1 }, assignedQ: 1 }],
    slotsPerYear: 2,
    periodCount: 4,
  });

  it("is the same model when there is nothing to lay over", () => {
    expect(withPersonalOverlay(model, [])).toBe(model);
    expect(withPersonalOverlay(model, [ev(1, "2027-06-01T08:00:00Z", "2027-06-01T09:00:00Z")])).toBe(model);
  });

  it("adds the blocks beside (not into) the plan entries and puts their clashes in the plan-wide list", () => {
    const out = withPersonalOverlay(model, [ev(1, "2026-10-19T08:00:00Z", "2026-10-19T09:30:00Z")]);
    const [view] = out.views;
    expect(view.entries).toBe(model.views[0].entries); // the .ics export and stats stay plan-only
    expect(view.personal).toHaveLength(1);
    expect(view.clashes).toEqual([
      { kind: "session", a: "MW1", b: "Thermodynamik VO", weekday: 1, startMin: 630, endMin: 690 },
    ]);
    expect(out.clashList).toHaveLength(1);
    expect(out.clashCodes.get("MW1")).toHaveLength(1);
  });

  it("does not clash a cancelled event or the same course with itself", () => {
    const cancelled = ev(1, "2026-10-19T08:00:00Z", "2026-10-19T09:30:00Z", { status: "cancelled" });
    const same = ev(2, "2026-10-19T08:00:00Z", "2026-10-19T09:30:00Z", { courseCode: "MW1", title: "X" });
    const out = withPersonalOverlay(model, [cancelled, same]);
    expect(out.views[0].clashes).toEqual([]);
    expect(out.clashList).toEqual([]);
  });
});

describe("withPersonalOverlay: two TUMonline events at the same time", () => {
  const model = buildTimetableModel({
    data: { terms: [TERM], sessions: [], exams: [] },
    anchor: { academicYear: 2026, slot: 1, period: 1 },
    groups: {},
    planEntries: [],
    slotsPerYear: 2,
    periodCount: 4,
  });

  it("are not a clash of the plan: neither is a planned course", () => {
    const out = withPersonalOverlay(model, [
      ev(1, "2026-10-19T08:00:00Z", "2026-10-19T09:30:00Z", { title: "Sprechstunde" }),
      ev(2, "2026-10-19T08:30:00Z", "2026-10-19T10:00:00Z", { title: "Registered, not planned VO" }),
    ]);
    expect(out.views[0].personal).toHaveLength(2);
    expect(out.views[0].clashes).toEqual([]);
    expect(out.views[0].stats.clashCount).toBe(0);
    expect(out.clashList).toEqual([]);
  });
});

describe("withPersonalOverlay: an unmatched event of a course that is already planned", () => {
  const session = (over) => ({
    id: 1,
    termId: 7,
    courseCode: "MW1",
    kind: "lecture",
    groupLabel: null,
    weekday: 1,
    startMin: 600,
    endMin: 690,
    weeks: null,
    room: null,
    note: null,
    revision: 0,
    ...over,
  });
  const modelWith = (name, sessions = [session()]) =>
    buildTimetableModel({
      data: { terms: [TERM], sessions, exams: [] },
      anchor: { academicYear: 2026, slot: 1, period: 1 },
      groups: {},
      planEntries: sessions
        .filter((s, i, all) => all.findIndex((o) => o.courseCode === s.courseCode) === i)
        .map((s) => ({
          course: { code: s.courseCode, name: s.courseCode === "MW1" ? name : "Other course", ec: 5, span: 1 },
          assignedQ: 1,
        })),
      slotsPerYear: 2,
      periodCount: 4,
    });
  // Monday 2026-10-19 10:00-11:30 Berlin, exactly the planned session.
  const sameSlot = (title) => [ev(1, "2026-10-19T08:00:00Z", "2026-10-19T09:30:00Z", { title })];

  it.each([
    ["Fluid Mechanics VO", "Fluid Mechanics"],
    ["FLUID MECHANICS UE Gruppe 2", "Fluid Mechanics"],
    ["Strömungsmechanik I (MW1420) VO", "Stromungsmechanik I"],
    ["Fluid Mechanics Lab Course", "Fluid Mechanics"],
  ])("does not clash %s with the planned %s", (title, planned) => {
    const out = withPersonalOverlay(modelWith(planned), sameSlot(title));
    expect(out.views[0].clashes).toEqual([]);
    expect(out.clashList).toEqual([]);
    expect(out.views[0].stats.clashCount).toBe(0);
  });

  it("still clashes with a differently named planned course in the same slot", () => {
    const out = withPersonalOverlay(modelWith("Fluid Mechanics"), sameSlot("Thermodynamik VO"));
    expect(out.views[0].clashes).toHaveLength(1);
    expect(out.clashList).toHaveLength(1);
  });

  it("does not hide a clash with another planned course because one planned course matches by name", () => {
    const sessions = [session(), session({ id: 2, courseCode: "MW2" })];
    const out = withPersonalOverlay(modelWith("Fluid Mechanics", sessions), sameSlot("Fluid Mechanics VO"));
    const pairs = out.views[0].clashes.map((c) => [c.a, c.b].sort().join("+"));
    expect(pairs).toContain("Fluid Mechanics VO+MW2");
    expect(pairs).not.toContain("Fluid Mechanics VO+MW1");
  });

  it("keeps stats.clashCount in step with the recomputed clashes", () => {
    const model = modelWith("Fluid Mechanics");
    expect(model.views[0].stats.clashCount).toBe(0);
    const out = withPersonalOverlay(model, sameSlot("Thermodynamik VO"));
    expect(out.views[0].stats.clashCount).toBe(1);
    const cancelled = withPersonalOverlay(model, [{ ...sameSlot("Thermodynamik VO")[0], status: "cancelled" }]);
    expect(cancelled.views[0].stats.clashCount).toBe(0);
  });

  it("adds the view's exam clashes to the count", () => {
    const base = modelWith("Fluid Mechanics");
    const examClash = { kind: "exam", a: "A", b: "B", date: "2026-11-02", startMin: 0, endMin: 60 };
    const view = { ...base.views[0], examClashes: [examClash] };
    const out = withPersonalOverlay({ ...base, views: [view] }, sameSlot("Thermodynamik VO"));
    expect(out.views[0].stats.clashCount).toBe(2);
  });
});

describe("adding courses to the plan", () => {
  const anchor = { academicYear: 2026, slot: 1, period: 1 };
  it("maps each course's first term to its plan column through the anchor", () => {
    const courses = [
      { code: "A", terms: [{ academicYear: 2027, slot: 2 }] },
      { code: "B", terms: [{ academicYear: 2026, slot: 2 }] },
      { code: "C", terms: [] },
      { code: "D", terms: [{ academicYear: 2030, slot: 1 }] },
    ];
    expect(plannedAdds(courses, { anchor, slotsPerYear: 2, periodCount: 4 })).toEqual([
      { code: "A", period: 4 },
      { code: "B", period: 2 },
      { code: "C", period: null },
      { code: "D", period: null },
    ]);
  });

  it("hands every course to the planner in ONE add, skipping unknown and already-planned codes", () => {
    const catalogue = [
      { code: "A", name: "A", ec: 5, quarters: [1], type: "elective" },
      { code: "B", name: "B", ec: 5, quarters: [2], type: "elective" },
    ];
    const addManyToPlan = vi.fn((items) => items.map((i) => i.course.code));
    const added = addCalendarCourses(
      [
        { code: "A", period: 3 },
        { code: "B", period: null },
        { code: "ZZ", period: 1 },
        { code: "P", period: 1 },
        { code: "A", period: 1 },
      ],
      { catalogue: [...catalogue, { code: "P" }], planCodes: new Set(["P"]), addManyToPlan }
    );
    expect(added).toEqual(["A", "B"]);
    expect(addManyToPlan.mock.calls).toEqual([
      [
        [
          { course: catalogue[0], targetQ: 3 },
          { course: catalogue[1], targetQ: undefined },
        ],
        "tumonline_calendar",
      ],
    ]);
  });

  it("does not call the planner when nothing is left to add", () => {
    const addManyToPlan = vi.fn(() => []);
    expect(
      addCalendarCourses([{ code: "P", period: 1 }], {
        catalogue: [{ code: "P" }],
        planCodes: new Set(["P"]),
        addManyToPlan,
      })
    ).toEqual([]);
    expect(addManyToPlan).not.toHaveBeenCalled();
  });

  it("the planner's placement still refuses a column the course is not offered in", () => {
    const course = { code: "A", name: "A", ec: 5, quarters: [1], type: "elective", category: null };
    const placed = [];
    addCalendarCourses([{ code: "A", period: 2 }], {
      catalogue: [course],
      planCodes: new Set(),
      addManyToPlan: (items) =>
        items.map(({ course: c, targetQ }) => placed.push(mkPlanEntry(c, { targetQ, periodCount: 4 }).assignedQ)),
    });
    expect(placed).toEqual([1]);
  });
});
