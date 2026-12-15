import { describe, expect, it } from "vitest";
import {
  courseAsOf,
  intakeCovers,
  listYears,
  parseGuideYear,
  regulationForIntake,
  SECTION_SOURCE_KEYS,
  yearCutoffMs,
  yearLabel,
} from "./asOf.js";

const ms = (iso) => Date.parse(iso);
const H = ms("2026-09-30T00:00:00Z");
const CUT = ms("2026-08-31T23:59:59Z"); // end of 2025-26

const LIVE = {
  code: "AE4ASM003",
  name: "Aerospace Structures",
  ec: 6,
  quarters: [1],
  desc: "New description",
  "details.objectives": "New objectives",
  "details.lecturers": [{ name: "Dr. New", role: "responsible" }],
};

const change = (at, diff, source = "admin") => ({ atMs: ms(at), source, diff });

describe("parseGuideYear (§6.3)", () => {
  it("accepts YYYY-YY when the second part is (first + 1) mod 100", () => {
    expect(parseGuideYear("2025-26")).toEqual({ first: 2025, label: "2025-26" });
    expect(parseGuideYear("2099-00")).toEqual({ first: 2099, label: "2099-00" });
  });

  it.each([
    ["2025-27", "wrong second part"],
    ["2025-2026", "long form"],
    ["25-26", "short first part"],
    ["2025/26", "wrong separator"],
    ["", "empty"],
    [undefined, "missing"],
    [["2025-26"], "repeated parameter"],
    [2025, "number"],
    ["2025-26 ", "trailing space"],
  ])("rejects %j (%s)", (value) => {
    expect(parseGuideYear(value)).toBeNull();
  });
});

describe("yearLabel", () => {
  it("formats the first calendar year", () => {
    expect(yearLabel(2026)).toBe("2026-27");
    expect(yearLabel(2099)).toBe("2099-00");
  });
});

describe("yearCutoffMs (T(Y))", () => {
  it("is the end of the latest term's last day when the tenant has terms for the year", () => {
    expect(new Date(yearCutoffMs(2025, "2026-07-10")).toISOString()).toBe("2026-07-10T23:59:59.000Z");
  });

  it("falls back to 31 August of the following year", () => {
    expect(new Date(yearCutoffMs(2025, null)).toISOString()).toBe("2026-08-31T23:59:59.000Z");
    expect(new Date(yearCutoffMs(2025, "not a date")).toISOString()).toBe("2026-08-31T23:59:59.000Z");
  });
});

describe("courseAsOf (§6.3)", () => {
  it("reverses an EC change made after the cutoff", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [change("2026-10-05T10:00:00Z", { ec: { before: 5, after: 6 } })],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.status).toBe("reconstructed");
    expect(r.state.ec).toBe(5);
    expect(r.changedSince).toBe(true);
    expect(r.codeThen).toBeNull();
    expect(LIVE.ec).toBe(6); // the live object is never mutated
  });

  it("walks several changes newest first, so the oldest 'before' after the cutoff wins", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [
        change("2026-10-05T00:00:00Z", { ec: { before: 4, after: 6 } }),
        change("2026-09-10T00:00:00Z", { ec: { before: 5, after: 4 } }),
        change("2026-09-12T00:00:00Z", { name: { before: "Old name", after: "Aerospace Structures" } }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state.ec).toBe(5);
    expect(r.state.name).toBe("Old name");
  });

  it("reports the code the course had then (rename)", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [change("2026-10-01T00:00:00Z", { code: { before: "AE4005", after: "AE4ASM003" } })],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.codeThen).toBe("AE4005");
    expect(r.state.code).toBe("AE4005");
    expect(r.changedSince).toBe(true);
  });

  it("does not report codeThen when the code was renamed and renamed back", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [
        change("2026-10-01T00:00:00Z", { code: { before: "AE4005", after: "AE4ASM003" } }),
        change("2026-09-20T00:00:00Z", { code: { before: "AE4ASM003", after: "AE4005" } }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.codeThen).toBeNull();
    expect(r.changedSince).toBe(false);
  });

  it("reverses a details text change and names the reversed keys", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [
        change("2026-10-05T00:00:00Z", {
          "details.objectives": { before: "Old objectives", after: "New objectives" },
          "details.lecturers": { before: [{ name: "Dr. Old", role: null }], after: LIVE["details.lecturers"] },
        }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state["details.objectives"]).toBe("Old objectives");
    expect(r.state["details.lecturers"]).toEqual([{ name: "Dr. Old", role: null }]);
    expect([...r.reversed].sort()).toEqual(["details.lecturers", "details.objectives"]);
  });

  it("is not_in_catalogue when the creating change is after the cutoff", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [
        change("2026-11-01T00:00:00Z", {
          code: { before: null, after: "AE4ASM003" },
          name: { before: null, after: "Aerospace Structures" },
        }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.status).toBe("not_in_catalogue");
    expect(r.state).toBeNull();
  });

  it("is no_record when the cutoff is before the history start", () => {
    const r = courseAsOf({ live: LIVE, changes: [], cutoffMs: CUT, historyStartMs: H });
    expect(r.status).toBe("no_record");
    expect(r.state).toBeNull();
    expect(r.changedSince).toBe(false);
  });

  it("is no_record when the tenant has no baseline at all", () => {
    const r = courseAsOf({ live: LIVE, changes: [], cutoffMs: CUT, historyStartMs: null });
    expect(r.status).toBe("no_record");
  });

  it("a cutoff exactly at the history start is recorded", () => {
    const r = courseAsOf({ live: LIVE, changes: [], cutoffMs: H, historyStartMs: H });
    expect(r.status).toBe("reconstructed");
  });

  it("ignores meta, actor and every field outside the whitelist, even in a diff", () => {
    const r = courseAsOf({
      live: { ...LIVE, meta: "live-meta", actor: "live-actor", tags: ["A"] },
      changes: [
        change("2026-10-05T00:00:00Z", {
          meta: { before: "old-meta", after: "live-meta" },
          actor: { before: "x", after: "y" },
          tags: { before: [], after: ["A"] },
          "details.blocks": { before: {}, after: { a: 1 } },
          ec: { before: 5, after: 6 },
        }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state.meta).toBeUndefined();
    expect(r.state.actor).toBeUndefined();
    expect(r.state.tags).toBeUndefined();
    expect(r.state["details.blocks"]).toBeUndefined();
    expect(r.state.ec).toBe(5);
    expect([...r.reversed]).toEqual(["ec"]);
  });

  // Review #253: the course page shows prerequisites, "Registration
  // required" and the official link (from externalId) — a past year must not
  // show today's values for them.
  it("reverses prereqs, regRequired and externalId, which the course page shows", () => {
    const r = courseAsOf({
      live: { ...LIVE, prereqs: ["AE1110"], regRequired: true, externalId: "new-id" },
      changes: [
        change("2026-10-05T00:00:00Z", {
          prereqs: { before: [], after: ["AE1110"] },
          regRequired: { before: false, after: true },
          externalId: { before: "old-id", after: "new-id" },
        }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state.prereqs).toEqual([]);
    expect(r.state.regRequired).toBe(false);
    expect(r.state.externalId).toBe("old-id");
    expect(r.changedSince).toBe(true);
  });

  it("only reverses changes after the cutoff", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [change("2026-05-01T00:00:00Z", { ec: { before: 3, after: 6 } })],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state.ec).toBe(6);
    expect(r.changedSince).toBe(false);
    expect(r.status).toBe("reconstructed");
  });

  it("an empty 'before' on a nullable field restores the empty value, not the live one", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [change("2026-10-05T00:00:00Z", { "details.objectives": { before: null, after: "New objectives" } })],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state["details.objectives"]).toBeNull();
  });
});

// Archive A3 (PR #215 finding 4): the courses import logs a text longer than
// 256 characters as a digest { length, sha256, head }, never the text. Such a
// `before` says the text changed but not what it was: never show the digest.
describe("courseAsOf — texts logged as digests (bulk import)", () => {
  const digest = { length: 900, sha256: "a".repeat(64), head: "Old description, first 120 characters" };

  it("a digest `before` leaves the field unknown (null), marked unrecorded, never the digest object", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [
        change("2026-10-05T00:00:00Z", { desc: { before: digest, after: { ...digest, sha256: "b".repeat(64) } } }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.status).toBe("reconstructed");
    expect(r.state.desc).toBeNull();
    expect([...r.unrecorded]).toEqual(["desc"]);
    expect(r.reversed.has("desc")).toBe(true);
    expect(r.changedSince).toBe(true);
  });

  it("an older change with the full text wins over a newer digest (oldest after the cutoff is the year's value)", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [
        change("2026-11-01T00:00:00Z", { desc: { before: digest, after: "New description" } }),
        change("2026-10-01T00:00:00Z", { desc: { before: "The 2025-26 text", after: "x".repeat(300) } }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state.desc).toBe("The 2025-26 text");
    expect([...r.unrecorded]).toEqual([]);
  });

  it("a newer full text does not hide an older digest", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [
        change("2026-11-01T00:00:00Z", { "details.objectives": { before: "short", after: "New objectives" } }),
        change("2026-10-01T00:00:00Z", { "details.objectives": { before: digest, after: "short" } }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state["details.objectives"]).toBeNull();
    expect([...r.unrecorded]).toEqual(["details.objectives"]);
  });

  it("a non-text field with an object value (i18n, lecturers) is not mistaken for a digest", () => {
    const r = courseAsOf({
      live: LIVE,
      changes: [
        change("2026-10-05T00:00:00Z", {
          "details.lecturers": { before: [{ name: "Dr. Old" }], after: LIVE["details.lecturers"] },
          i18n: { before: { de: { name: "Alt" } }, after: null },
        }),
      ],
      cutoffMs: CUT,
      historyStartMs: ms("2025-09-30T00:00:00Z"),
    });
    expect(r.state["details.lecturers"]).toEqual([{ name: "Dr. Old" }]);
    expect(r.state.i18n).toEqual({ de: { name: "Alt" } });
    expect([...r.unrecorded]).toEqual([]);
  });
});

describe("SECTION_SOURCE_KEYS", () => {
  it("maps each guide section to the logged field it is written from", () => {
    expect(SECTION_SOURCE_KEYS.description).toBe("desc");
    expect(SECTION_SOURCE_KEYS.objectives).toBe("details.objectives");
    expect(SECTION_SOURCE_KEYS.teaching).toBe("details.teachingMethod");
  });
});

describe("regulation by intake year", () => {
  const regs = [
    { code: "OLD", status: "retired", intakes: { from: null, to: { academicYear: 2025, slot: 1, label: "x" } } },
    {
      code: "MID",
      status: "retired",
      intakes: { from: { academicYear: 2023, slot: 1 }, to: { academicYear: 2025, slot: 1 } },
    },
    { code: "NEW", status: "active", intakes: { from: { academicYear: 2026, slot: 1 }, to: null } },
  ];

  it("intakeCovers treats null bounds as open and bounds as inclusive", () => {
    expect(intakeCovers(regs[2].intakes, 2026, 1)).toBe(true);
    expect(intakeCovers(regs[2].intakes, 2025, 1)).toBe(false);
    expect(intakeCovers(regs[1].intakes, 2025, 1)).toBe(true);
    expect(intakeCovers(regs[1].intakes, 2025, 2)).toBe(false);
    expect(intakeCovers(regs[0].intakes, 1999, 1)).toBe(true);
  });

  it("picks the regulation whose window contains (Y, 1), preferring the newest start", () => {
    expect(regulationForIntake(regs, 2026)?.code).toBe("NEW");
    expect(regulationForIntake(regs, 2024)?.code).toBe("MID");
  });

  it("is null when no regulation covers the year", () => {
    expect(regulationForIntake([regs[2]], 2020)).toBeNull();
    expect(regulationForIntake([], 2026)).toBeNull();
  });
});

describe("listYears (§6.3)", () => {
  it("covers the baseline year onward, offering years, and the current year; newest first", () => {
    const years = listYears({
      currentFirst: 2026,
      historyStartMs: ms("2025-01-15T00:00:00Z"),
      termEnds: new Map([[2024, "2025-08-31"]]),
      offeringYears: new Set([2022]),
    });
    expect(years).toEqual(["2026-27", "2025-26", "2024-25", "2022-23"]);
  });

  it("is just the current year without a baseline or offerings", () => {
    expect(
      listYears({ currentFirst: 2026, historyStartMs: null, termEnds: new Map(), offeringYears: new Set() })
    ).toEqual(["2026-27"]);
  });

  it("never lists a future year, and keeps at most 10", () => {
    const years = listYears({
      currentFirst: 2026,
      historyStartMs: ms("2010-01-01T00:00:00Z"),
      termEnds: new Map(),
      offeringYears: new Set([2030]),
    });
    expect(years).toHaveLength(10);
    expect(years[0]).toBe("2026-27");
    expect(years).not.toContain("2030-31");
  });
});
