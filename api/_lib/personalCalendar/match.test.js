// Matcher (integrations spec §I3.3 "Matching"): code, offering, title; never
// fuzzy; only this tenant's catalogue; the courses summary.

import { describe, expect, it } from "vitest";
import { normaliseTitle } from "../../../src/lib/timetable/titleKey.js";
import { buildMatcher, localDate, summariseCourses, termForDate } from "./match.js";

const COURSES = [
  { code: "MW1420", name: "Fluid Mechanics", deName: "Strömungsmechanik" },
  { code: "IN2346", name: "Introduction to Deep Learning", deName: null },
  { code: "MW0001", name: "Seminar", deName: null },
  { code: "MW0002", name: "Seminar", deName: null },
];
const ev = (title, refs = { codes: [], lvIds: [] }) => ({ title, refs });

describe("normaliseTitle", () => {
  it("folds case and umlauts and strips type and group suffixes", () => {
    expect(normaliseTitle("Strömungsmechanik (MW1420) VO, Gruppe 3")).toBe("stromungsmechanik");
    expect(normaliseTitle("STRÖMUNGSMECHANIK UE")).toBe("stromungsmechanik");
    expect(normaliseTitle("Fluid Mechanics - Group A")).toBe("fluid mechanics");
    expect(normaliseTitle("Maße")).toBe("masse");
  });
  it("strips group suffixes only as whole words with a number", () => {
    expect(normaliseTitle("Machine Learning on Graphs")).toBe("machine learning on graphs");
    expect(normaliseTitle("Wind Energy Program")).toBe("wind energy program");
    expect(normaliseTitle("Computer Vision Group")).toBe("computer vision group");
    expect(normaliseTitle("Computer Vision Group 2")).toBe("computer vision");
    expect(normaliseTitle("Algorithms, Gr. 3")).toBe("algorithms");
    expect(normaliseTitle("Algorithms Grp 3")).toBe("algorithms");
    expect(normaliseTitle("Analysis Gruppe A")).toBe("analysis");
  });
});

describe("buildMatcher", () => {
  const match = buildMatcher({
    courses: COURSES,
    offerings: new Map([
      ["950712345", "IN2346"],
      ["950000000", "XX9999"],
    ]),
  });

  it("matches a tenant code reference first", () => {
    expect(match(ev("Whatever", { codes: ["MW1420"], lvIds: ["950712345"] }))).toEqual({
      courseCode: "MW1420",
      matchKind: "code",
    });
  });
  it("ignores code-shaped tokens that are not this tenant's codes", () => {
    expect(match(ev("Unrelated", { codes: ["CS1234"], lvIds: [] }))).toBeNull();
  });
  it("matches an LV number through external_ids offerings, only to a tenant course", () => {
    expect(match(ev("x", { codes: [], lvIds: ["950712345"] }))).toEqual({
      courseCode: "IN2346",
      matchKind: "offering",
    });
    expect(match(ev("x", { codes: [], lvIds: ["950000000"] }))).toBeNull();
  });
  it("matches an exact normalised EN or DE title", () => {
    expect(match(ev("Strömungsmechanik VO"))).toEqual({ courseCode: "MW1420", matchKind: "title" });
    expect(match(ev("introduction to deep learning, gruppe 2"))).toEqual({ courseCode: "IN2346", matchKind: "title" });
  });
  it("is never fuzzy and drops ambiguous titles", () => {
    expect(match(ev("Strömungsmechanik II"))).toBeNull();
    expect(match(ev("Fluid Mechanic"))).toBeNull();
    expect(match(ev("Seminar"))).toBeNull();
  });
});

describe("summariseCourses", () => {
  const TERMS = [
    { academicYear: 2026, catalogueSlot: 1, lectureStart: "2026-10-19", lectureEnd: "2027-02-12" },
    { academicYear: 2026, catalogueSlot: 2, lectureStart: "2027-04-19", lectureEnd: "2027-07-23" },
  ];
  const catalogue = new Map([
    ["MW1420", { name: "Fluid Mechanics", ec: 5 }],
    ["IN2346", { name: "Introduction to Deep Learning", ec: 6 }],
  ]);
  const row = (over) => ({
    courseCode: null,
    matchKind: null,
    kind: "lecture",
    status: "confirmed",
    title: "T",
    ...over,
  });

  it("groups by course with kinds, first date, terms and the strongest match", () => {
    const events = [
      row({ courseCode: "MW1420", matchKind: "title", startsAt: "2026-10-20T08:00:00Z" }),
      row({ courseCode: "MW1420", matchKind: "code", kind: "tutorial", startsAt: "2026-10-22T08:00:00Z" }),
      row({ courseCode: "MW1420", matchKind: "code", kind: "exam", startsAt: "2027-03-01T08:00:00Z" }),
      row({ courseCode: "IN2346", matchKind: "title", startsAt: "2027-04-20T08:00:00Z" }),
      row({ title: "Sprechstunde", startsAt: "2026-10-20T08:00:00Z" }),
      row({ title: "Sprechstunde", startsAt: "2026-10-27T08:00:00Z" }),
      row({ courseCode: "MW1420", status: "cancelled", startsAt: "2026-10-01T08:00:00Z", matchKind: "code" }),
    ];
    const out = summariseCourses(events, catalogue, TERMS);
    expect(out.courses).toEqual([
      {
        code: "MW1420",
        name: "Fluid Mechanics",
        ec: 5,
        kinds: ["exam", "lecture", "tutorial"],
        firstDate: "2026-10-20",
        terms: [{ academicYear: 2026, slot: 1 }],
        matchKind: "code",
      },
      {
        code: "IN2346",
        name: "Introduction to Deep Learning",
        ec: 6,
        kinds: ["lecture"],
        firstDate: "2027-04-20",
        terms: [{ academicYear: 2026, slot: 2 }],
        matchKind: "title",
      },
    ]);
    expect(out.unmatched).toEqual([{ title: "Sprechstunde", count: 2 }]);
  });

  it("caps unmatched titles at 50", () => {
    const events = Array.from({ length: 80 }, (_, i) => row({ title: `t${i}`, startsAt: "2026-10-20T08:00:00Z" }));
    expect(summariseCourses(events, catalogue, TERMS).unmatched).toHaveLength(50);
  });

  it("maps dates to terms and local dates in Berlin", () => {
    expect(termForDate("2026-09-20", TERMS)).toEqual({ academicYear: 2026, slot: 1 });
    expect(termForDate("2026-01-01", TERMS)).toBeNull();
    expect(localDate(new Date("2026-10-19T23:30:00Z"))).toBe("2026-10-20");
  });
});
