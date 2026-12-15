import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildPlanIcs } from "./ics.js";
import { buildTermView } from "./view.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TERM = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2026-11-06",
  holidays: [{ from: "2026-10-12", to: "2026-10-12" }], // removes the FIRST Monday
  timezone: "Europe/Berlin",
  status: "published",
};
const SESSIONS = [
  {
    id: 11,
    termId: 7,
    courseCode: "IN2346",
    kind: "lecture",
    groupLabel: null,
    weekday: 1,
    startMin: 600,
    endMin: 720,
    weeks: [1, 2, 3],
    room: "MI HS 1, Garching",
    note: null,
    revision: 2,
  },
];
const EXAMS = [
  {
    id: 5,
    termId: 7,
    courseCode: "IN2346",
    date: "2027-02-10",
    startMin: 480,
    endMin: 600,
    room: "MW 2001",
    label: null,
    revision: 0,
  },
];
const PLAN = [{ course: { code: "IN2346", name: "Introduction to Deep Learning", ec: 6, span: 1 }, assignedQ: 1 }];

function build(extra) {
  const view = buildTermView({
    term: TERM,
    period: 1,
    planEntries: PLAN,
    sessions: SESSIONS,
    exams: EXAMS,
    groups: {},
  });
  return buildPlanIcs({
    calName: "TUM · My plan",
    views: [view],
    planKey: "p-test",
    now: new Date(Date.UTC(2026, 8, 27, 12, 0, 0)),
    ...extra,
  });
}

describe("buildPlanIcs", () => {
  const ics = build();
  it("uses CRLF, folds nothing past 75 octets, and wraps one VCALENDAR", () => {
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    for (const line of ics.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });
  it("starts on the first REAL date and ends on the last one (holiday and weeks filter trim both ends)", () => {
    expect(ics).toContain("DTSTART;TZID=Europe/Berlin:20261019T100000\r\n");
    expect(ics).toContain("RRULE:FREQ=WEEKLY;UNTIL=20261026T235959Z\r\n");
    expect(ics).not.toContain("EXDATE");
  });
  it("uses stable UIDs and SEQUENCE = revision", () => {
    expect(ics).toContain("UID:s11-p-test@vetta.study\r\n");
    expect(ics).toContain("SEQUENCE:2\r\n");
    expect(ics).toContain("UID:e5-p-test@vetta.study\r\n");
  });
  it("escapes commas in text", () => {
    expect(ics).toContain("LOCATION:MI HS 1\\, Garching\r\n");
  });
  it("emits EXDATE in the same TZID and local time as DTSTART", () => {
    const view = buildTermView({
      term: { ...TERM, holidays: [{ from: "2026-10-19", to: "2026-10-19" }] },
      period: 1,
      planEntries: PLAN,
      sessions: [{ ...SESSIONS[0], weeks: null }],
      exams: [],
      groups: {},
    });
    const out = buildPlanIcs({ calName: "x", views: [view], planKey: "k", now: new Date(0) });
    expect(out).toContain("EXDATE;TZID=Europe/Berlin:20261019T100000\r\n");
  });
  it("folds long lines and unfolds to restore original content", () => {
    const longRoom = "Hörsaal ".repeat(12); // Long string requiring folding
    const view = buildTermView({
      term: TERM,
      period: 1,
      planEntries: PLAN,
      sessions: [{ ...SESSIONS[0], room: longRoom }],
      exams: [],
      groups: {},
    });
    const out = buildPlanIcs({ calName: "x", views: [view], planKey: "k", now: new Date(0) });
    const lines = out.split("\r\n");
    // Check that some line is a continuation (starts with single space)
    const hasContinuation = lines.some((l) => l.startsWith(" "));
    expect(hasContinuation).toBe(true);
    // Check every line is within 75 octets
    for (const line of lines) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    // Unfold and verify location is restored
    const unfolded = out.replace(/\r\n /g, "");
    expect(unfolded).toContain(`LOCATION:${longRoom.replace(/\\/g, "\\\\").replace(/,/g, "\\,")}`);
  });
  it("takes its words from labels, keeping English for any left out", () => {
    const view = buildTermView({
      term: TERM,
      period: 1,
      planEntries: PLAN,
      sessions: [{ ...SESSIONS[0], kind: "tutorial", groupLabel: "A" }],
      exams: EXAMS,
      groups: { IN2346: { tutorial: "A" } },
    });
    const build = (labels) =>
      buildPlanIcs({ calName: "x", views: [view], planKey: "k", now: new Date(0), labels }).replace(/\r\n /g, "");
    const de = build({ tutorial: "Übung", group: "Gruppe", exam: "Prüfung", via: "über vetta.study" });
    expect(de).toContain("SUMMARY:IN2346 Übung · Introduction to Deep Learning\r\n");
    expect(de).toContain("DESCRIPTION:Gruppe A · über vetta.study\r\n");
    expect(de).toContain("SUMMARY:IN2346 Prüfung · Introduction to Deep Learning\r\n");
    expect(de).toContain("DESCRIPTION:über vetta.study\r\n");
    const partial = build({ group: "Gruppe" });
    expect(partial).toContain("SUMMARY:IN2346 Tutorial · Introduction to Deep Learning\r\n");
    expect(partial).toContain("DESCRIPTION:Gruppe A · via vetta.study\r\n");
  });
  it("matches the golden file", () => {
    expect(ics).toBe(readFileSync(join(HERE, "__fixtures__", "plan.ics"), "utf8"));
  });
});

// Subscription feed (timetable-next spec §6.2 step 8, §10 T2 "Pure").
describe("buildPlanIcs refreshInterval (feed only)", () => {
  it("adds REFRESH-INTERVAL and X-PUBLISHED-TTL after the calendar name, and matches the feed golden file", () => {
    const feed = build({ calName: "Vetta · TUM", refreshInterval: "PT1H" });
    expect(feed).toContain(
      "X-WR-CALNAME:Vetta · TUM\r\nREFRESH-INTERVAL;VALUE=DURATION:PT1H\r\nX-PUBLISHED-TTL:PT1H\r\n"
    );
    expect(feed).toBe(readFileSync(join(HERE, "__fixtures__", "plan-feed.ics"), "utf8"));
  });
  it("differs from the download only by the calendar name and the two refresh lines", () => {
    const strip = (s) =>
      s
        .split("\r\n")
        .filter((l) => !/^(X-WR-CALNAME|REFRESH-INTERVAL|X-PUBLISHED-TTL)/.test(l))
        .join("\r\n");
    expect(strip(build({ calName: "Vetta · TUM", refreshInterval: "PT1H" }))).toBe(strip(build()));
  });
  it.each([undefined, null, "", "1h", "PT0H", "PT1H\r\nX-EVIL:1", "P1D"])("ignores %j", (refreshInterval) => {
    expect(build({ refreshInterval })).toBe(build());
  });
});
