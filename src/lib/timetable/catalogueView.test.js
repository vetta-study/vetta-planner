import { describe, expect, it } from "vitest";
import { applyCatalogueFilters, buildCatalogueItems, buildCatalogueView, fitsTimetable } from "./catalogueView.js";
import { toEntry } from "./view.js";

const TERM = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2026-11-08",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
};
let nextId = 1;
const S = (code, kind, g, wd, s, e, over = {}) => ({
  id: nextId++,
  termId: 7,
  courseCode: code,
  kind,
  groupLabel: g,
  weekday: wd,
  startMin: s,
  endMin: e,
  weeks: null,
  room: null,
  note: null,
  revision: 0,
  ...over,
});
const block = (s) => toEntry(s, s.courseCode, TERM);
const COURSES = [
  { code: "PLAN1", name: "In plan", category: "mastermodule", tracks: ["FLUID"] },
  { code: "FREE1", name: "Free", category: "mastermodule", tracks: ["FLUID"] },
  { code: "CLASH", name: "Clashing", category: "mastermodule", tracks: ["STRUKT"] },
  { code: "GRP", name: "Grouped", category: "core", tracks: [] },
  { code: "NOTIMES", name: "No times", category: "core", tracks: [] },
];
const groupOf = (c) =>
  c.category === "mastermodule"
    ? { key: c.tracks[0], label: `Col ${c.tracks[0]}` }
    : { key: `cat:${c.category}`, label: c.category };

describe("fitsTimetable", () => {
  const attended = [block(S("PLAN1", "lecture", null, 1, 600, 720))];
  it("an ungrouped clash does not fit; touching ends fit", () => {
    expect(fitsTimetable("X", [block(S("X", "lecture", null, 1, 660, 700))], attended)).toBe(false);
    expect(fitsTimetable("X", [block(S("X", "lecture", null, 1, 720, 800))], attended)).toBe(true);
  });
  it("a grouped kind fits when at least one group is free, not when every group clashes", () => {
    const oneFree = [block(S("X", "tutorial", "A", 1, 600, 660)), block(S("X", "tutorial", "B", 2, 600, 660))];
    expect(fitsTimetable("X", oneFree, attended)).toBe(true);
    const noneFree = [block(S("X", "tutorial", "A", 1, 600, 660)), block(S("X", "tutorial", "B", 1, 630, 690))];
    expect(fitsTimetable("X", noneFree, attended)).toBe(false);
  });
  it("disjoint weeks never clash", () => {
    const att = [block(S("PLAN1", "lecture", null, 1, 600, 720, { weeks: [1, 3] }))];
    expect(fitsTimetable("X", [block(S("X", "lecture", null, 1, 600, 720, { weeks: [2, 4] }))], att)).toBe(true);
  });
  it("an existing clash inside the plan does not make every course 'not fitting'", () => {
    const att = [block(S("PLAN1", "lecture", null, 1, 600, 720)), block(S("PLAN2", "lecture", null, 1, 600, 720))];
    expect(fitsTimetable("X", [block(S("X", "lecture", null, 3, 600, 720))], att)).toBe(true);
  });
});

describe("fitsTimetable and exams", () => {
  const blocks = [block(S("X", "lecture", null, 3, 600, 720))];
  const exam = (code, date, s, e) => ({ code, date, startMin: s, endMin: e });
  it("does not fit when an exam overlaps one already in the plan", () => {
    const plan = [exam("PLAN1", "2027-02-10", 540, 660)];
    expect(fitsTimetable("X", blocks, [], [exam("X", "2027-02-10", 600, 720)], plan)).toBe(false);
  });
  it("fits when the exams are on another day or only touch", () => {
    const plan = [exam("PLAN1", "2027-02-10", 540, 660)];
    expect(fitsTimetable("X", blocks, [], [exam("X", "2027-02-11", 540, 660)], plan)).toBe(true);
    expect(fitsTimetable("X", blocks, [], [exam("X", "2027-02-10", 660, 720)], plan)).toBe(true);
  });
  it("two exams already clashing inside the plan do not block an unrelated course", () => {
    const plan = [exam("PLAN1", "2027-02-10", 540, 660), exam("PLAN2", "2027-02-10", 540, 660)];
    expect(fitsTimetable("X", blocks, [], [exam("X", "2027-02-12", 540, 660)], plan)).toBe(true);
  });
});

describe("buildCatalogueItems / applyCatalogueFilters", () => {
  it("builds the unfiltered list once and filters it separately, same as buildCatalogueView", () => {
    const data = {
      sessions: [S("FREE1", "lecture", null, 2, 600, 720), S("GRP", "tutorial", "A", 3, 600, 660)],
      exams: [],
    };
    const args = { term: TERM, data, courses: COURSES, planCodes: new Set(), attended: [], groupOf };
    const all = buildCatalogueItems(args);
    expect(all.map((i) => i.code)).toEqual(["FREE1", "GRP"]);
    expect(applyCatalogueFilters(all, { weekday: 3 }).items.map((i) => i.code)).toEqual(["GRP"]);
    expect(applyCatalogueFilters(all, { weekday: 3 })).toEqual(
      buildCatalogueView({ ...args, filters: { weekday: 3 } })
    );
  });
  it("an exam clash with the plan's exams makes a course not fit", () => {
    const data = {
      sessions: [S("FREE1", "lecture", null, 2, 600, 720)],
      exams: [{ id: 1, termId: 7, courseCode: "FREE1", date: "2027-02-10", startMin: 540, endMin: 660 }],
    };
    const attendedExams = [{ code: "PLAN1", date: "2027-02-10", startMin: 600, endMin: 700 }];
    const all = buildCatalogueItems({
      term: TERM,
      data,
      courses: COURSES,
      planCodes: new Set(),
      attended: [],
      attendedExams,
      groupOf,
    });
    expect(all[0].fits).toBe(false);
    expect(applyCatalogueFilters(all, { fits: true }).items).toEqual([]);
  });
});

describe("buildCatalogueView", () => {
  const data = {
    sessions: [
      S("PLAN1", "lecture", null, 1, 600, 720),
      S("FREE1", "lecture", null, 2, 600, 720),
      S("CLASH", "lecture", null, 1, 660, 760),
      S("GRP", "tutorial", "B", 3, 600, 660),
      S("GRP", "tutorial", "A", 1, 600, 660),
      S("GONE", "lecture", null, 2, 480, 540), // not in the catalogue: never shown
      S("FREE1", "lecture", null, 4, 600, 720, { termId: 8 }), // other term
    ],
    exams: [
      {
        id: 1,
        termId: 7,
        courseCode: "FREE1",
        date: "2027-02-10",
        startMin: 540,
        endMin: 660,
        room: null,
        label: null,
      },
      {
        id: 2,
        termId: 8,
        courseCode: "FREE1",
        date: "2027-07-10",
        startMin: 540,
        endMin: 660,
        room: null,
        label: null,
      },
    ],
  };
  const attended = [block(data.sessions[0])];
  const build = (filters) =>
    buildCatalogueView({
      term: TERM,
      data,
      courses: COURSES,
      planCodes: new Set(["PLAN1"]),
      attended,
      groupOf,
      filters,
    });

  it("lists every catalogue course with sessions in the term, sorted, with sorted blocks and the term's exams", () => {
    const v = build();
    expect(v.items.map((i) => i.code)).toEqual(["CLASH", "FREE1", "GRP", "PLAN1"]);
    expect(v.total).toBe(4);
    const grp = v.items.find((i) => i.code === "GRP");
    expect(grp.blocks.map((b) => b.groupLabel)).toEqual(["A", "B"]);
    expect(grp.blocks[0].dates.length).toBeGreaterThan(0);
    expect(v.items.find((i) => i.code === "FREE1").exams.map((x) => x.id)).toEqual([1]);
  });

  it("marks plan courses and computes fits for the rest", () => {
    const by = Object.fromEntries(build().items.map((i) => [i.code, i]));
    expect(by.PLAN1).toMatchObject({ inPlan: true, fits: null });
    expect(by.FREE1.fits).toBe(true);
    expect(by.CLASH.fits).toBe(false);
    expect(by.GRP.fits).toBe(true); // group B on Wednesday is free
  });

  it("filters by group, weekday and fits", () => {
    expect(build({ group: "FLUID" }).items.map((i) => i.code)).toEqual(["FREE1", "PLAN1"]);
    expect(build({ weekday: 3 }).items.map((i) => i.code)).toEqual(["GRP"]);
    expect(build({ fits: true }).items.map((i) => i.code)).toEqual(["FREE1", "GRP"]);
  });

  it("offers each group once, sorted by label", () => {
    expect(build().groups.map((g) => g.key)).toEqual(["FLUID", "STRUKT", "cat:core"]);
  });

  it("a term with no sessions is empty", () => {
    const v = buildCatalogueView({
      term: { ...TERM, id: 99 },
      data,
      courses: COURSES,
      planCodes: new Set(),
      attended: [],
      groupOf,
    });
    expect(v).toEqual({ items: [], total: 0, groups: [] });
  });
});
