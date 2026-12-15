import { describe, expect, it } from "vitest";
import { buildTermView, buildTimetableModel, toEntry } from "./view.js";

const TERM = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2026-10-25",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
};
const S = (id, courseCode, kind, groupLabel, weekday, startMin, endMin) => ({
  id,
  termId: 7,
  courseCode,
  kind,
  groupLabel,
  weekday,
  startMin,
  endMin,
  weeks: null,
  room: "MW 0001",
  note: null,
  revision: 0,
});
const SESSIONS = [
  S(1, "AAA", "lecture", null, 1, 600, 720),
  S(2, "BBB", "lecture", null, 1, 660, 780),
  S(3, "BBB", "tutorial", "A", 2, 600, 660),
  S(4, "BBB", "tutorial", "B", 3, 600, 660),
];
const PLAN = [
  { course: { code: "AAA", name: "Alpha", ec: 5, span: 1 }, assignedQ: 1 },
  { course: { code: "BBB", name: "Beta", ec: 6, span: 1 }, assignedQ: 1 },
  { course: { code: "CCC", name: "Gamma", ec: 5, span: 1 }, assignedQ: 1 },
  { course: { code: "DDD", name: "Delta", ec: 5, span: 1 }, assignedQ: 2 },
];

describe("buildTermView", () => {
  it("builds entries, pending groups, missing courses, clashes and stats for one column", () => {
    const v = buildTermView({ term: TERM, period: 1, planEntries: PLAN, sessions: SESSIONS, exams: [], groups: {} });
    expect(v.entries.map((x) => x.id).sort()).toEqual([1, 2]);
    expect(v.pending.map((x) => x.id).sort()).toEqual([3, 4]);
    expect(v.needsGroup).toEqual({ BBB: ["tutorial"] });
    expect(v.missing).toEqual(["CCC"]);
    expect(v.clashes).toHaveLength(1);
    expect(v.stats.ec).toBe(16);
    expect(v.entries[0].dates).toEqual(["2026-10-12", "2026-10-19"]);
  });
  it("an exam keeps the room lookup the server attached, and adds none when there is none", () => {
    const roomInfo = { code: "5606.EG.012", buildingName: "MW" };
    const exam = (id, extra) => ({
      id,
      termId: 7,
      courseCode: "AAA",
      date: "2026-11-30",
      startMin: 480,
      endMin: 600,
      ...extra,
    });
    const v = buildTermView({
      term: TERM,
      period: 1,
      planEntries: PLAN,
      sessions: SESSIONS,
      exams: [exam(1, { room: "5606.EG.012", roomInfo }), exam(2, { room: "MW 0001" })],
      groups: {},
    });
    expect(v.exams[0].roomInfo).toEqual(roomInfo);
    expect(v.exams[1]).not.toHaveProperty("roomInfo");
  });
  it("a chosen group joins the attended entries", () => {
    const v = buildTermView({
      term: TERM,
      period: 1,
      planEntries: PLAN,
      sessions: SESSIONS,
      exams: [],
      groups: { BBB: { tutorial: "B" } },
    });
    expect(v.entries.map((x) => x.id).sort()).toEqual([1, 2, 4]);
    expect(v.needsGroup).toEqual({});
  });
});

describe("buildTimetableModel", () => {
  it("indexes clash codes across terms in the plan", () => {
    const m = buildTimetableModel({
      data: { terms: [TERM], sessions: SESSIONS, exams: [] },
      anchor: { academicYear: 2026, slot: 1, period: 1 },
      groups: {},
      planEntries: PLAN,
      slotsPerYear: 2,
      periodCount: 4,
    });
    expect(m.views).toHaveLength(1);
    expect([...m.clashCodes.keys()].sort()).toEqual(["AAA", "BBB"]);
    expect(m.clashList[0].termLabel).toBe("WiSe 2026/27");
  });
});

describe("toEntry roomInfo", () => {
  it("carries roomInfo to the block only when the session has one", () => {
    const info = { code: "5606.EG.011", navUrl: "https://nav.tum.de/room/5606.EG.011" };
    const withInfo = { ...S(1, "AAA", "lecture", null, 1, 600, 720), roomInfo: info };
    expect(toEntry(withInfo, "A", TERM).roomInfo).toEqual(info);
    expect(toEntry(S(2, "AAA", "lecture", null, 1, 600, 720), "A", TERM)).not.toHaveProperty("roomInfo");
  });
});
