import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { loadCourseYear, parseYearParam, withRegulationYear, yearEnvelope, yearsOn } from "./yearData.js";

const tenant = (flags, displayConfig = { studyguide: { academicYear: "2026-27" } }) => ({
  id: 7,
  featureFlags: flags,
  displayConfig,
});
const ON = { studyguideYears: true, archiveOfferings: true };

describe("yearsOn (S3 gate)", () => {
  it("needs studyguideYears and archiveOfferings, both strictly true", () => {
    expect(yearsOn(tenant(ON))).toBe(true);
    for (const flags of [
      {},
      { studyguideYears: true },
      { archiveOfferings: true },
      { studyguideYears: "true", archiveOfferings: true },
      { studyguideYears: 1, archiveOfferings: true },
      { studyguideYears: false, archiveOfferings: true },
    ]) {
      expect(yearsOn(tenant(flags)), JSON.stringify(flags)).toBe(false);
    }
    expect(yearsOn(null)).toBe(false);
  });
});

describe("parseYearParam", () => {
  it("is off (ignore the parameter) while the gate is closed", () => {
    expect(parseYearParam(tenant({}), "garbage")).toEqual({ on: false });
    expect(parseYearParam(tenant({ studyguideYears: true }), "2025-26")).toEqual({ on: false });
  });

  it("defaults to the tenant's guide year when absent", () => {
    expect(parseYearParam(tenant(ON), undefined)).toEqual({
      on: true,
      ok: true,
      sel: { first: 2026, label: "2026-27", currentFirst: 2026, isCurrent: true },
    });
  });

  it("flags a past year as not current and keeps the current year for comparison", () => {
    expect(parseYearParam(tenant(ON), "2024-25").sel).toEqual({
      first: 2024,
      label: "2024-25",
      currentFirst: 2026,
      isCurrent: false,
    });
  });

  it("rejects anything malformed, including an empty string and a repeated parameter", () => {
    for (const raw of ["2025-27", "", "2025", ["2025-26"], null, 2025]) {
      expect(parseYearParam(tenant(ON), raw), JSON.stringify(raw)).toEqual({ on: true, ok: false });
    }
  });

  it("rejects a well-formed year later than the current one, accepts the current and a past one", () => {
    expect(parseYearParam(tenant(ON), "2027-28")).toEqual({ on: true, ok: false });
    expect(parseYearParam(tenant(ON), "2030-31")).toEqual({ on: true, ok: false });
    expect(parseYearParam(tenant(ON), "2026-27").ok).toBe(true);
    expect(parseYearParam(tenant(ON), "2025-26").ok).toBe(true);
  });

  it("uses the clock rule when the tenant pins no year", () => {
    const r = parseYearParam(tenant(ON, {}), undefined, new Date("2026-03-01T12:00:00Z"));
    expect(r.sel.label).toBe("2025-26");
  });
});

describe("yearEnvelope", () => {
  const coverage = {
    historyStartMs: Date.parse("2026-01-10T00:00:00Z"),
    termEnds: new Map([[2025, "2026-07-10"]]),
    offeringYears: new Set([2025]),
  };
  const sel = { first: 2025, label: "2025-26", currentFirst: 2026, isCurrent: false };

  it("builds asOf with the cutoff and coverage, and the newest-first years list", () => {
    expect(yearEnvelope(sel, coverage, { status: "reconstructed", changedSince: true, codeThen: "X1" })).toEqual({
      asOf: {
        year: "2025-26",
        cutoff: "2026-07-10T23:59:59.000Z",
        status: "reconstructed",
        changedSince: true,
        codeThen: "X1",
        coverage: { texts: true, offerings: true, regulations: false },
      },
      years: ["2026-27", "2025-26"],
    });
  });

  it("merges extra keys such as the programme's regulation", () => {
    const env = yearEnvelope(sel, coverage, { status: "no_record", regulation: null });
    expect(env.asOf).toMatchObject({ status: "no_record", regulation: null, changedSince: false, codeThen: null });
  });
});

// A db whose execute() answers by the table the query reads.
function fakeDb({ changes = [], offerings = [] } = {}) {
  const dialect = new PgDialect();
  const seen = [];
  return {
    seen,
    execute: async (q) => {
      const { sql: text, params } = dialect.sqlToQuery(q);
      seen.push({ text, params });
      if (text.includes("history_start_ms")) {
        return {
          rows: [
            {
              history_start_ms: Date.parse("2025-01-01T00:00:00Z"),
              term_ends: { 2025: "2026-07-15" },
              offering_years: [],
            },
          ],
        };
      }
      if (text.includes("cc.course_id")) return { rows: changes };
      return { rows: offerings };
    },
  };
}

describe("loadCourseYear (past year)", () => {
  const sel = { first: 2025, label: "2025-26", currentFirst: 2026, isCurrent: false };
  const live = () => ({
    course: {
      id: 9,
      code: "AE4010",
      name: "Neuer Name",
      ec: 6,
      desc: "now",
      i18n: { de: { name: "Neuer Name", desc: "jetzt", assessment: "Klausur" } },
    },
    details: null,
  });
  const change = { at_ms: Date.parse("2026-09-10T00:00:00Z"), diff: { name: { before: "Old", after: "Neuer Name" } } };

  it("scopes every query by tenant and course, and never reads actor or meta", async () => {
    const db = fakeDb({ changes: [change] });
    await loadCourseYear(db, { id: 7 }, live(), sel);
    for (const { text, params } of db.seen) {
      expect(text).not.toMatch(/\bactor\b|\bmeta\b/);
      expect(params).toContain(7);
    }
    const log = db.seen.find((q) => q.text.includes("cc.course_id"));
    expect(log.text).toMatch(/cc\.tenant_id = \$\d+ and cc\.course_id = \$\d+/);
    expect(log.params).toContain(9);
  });

  it("drops the locale copy of a reversed text so a past year never mixes today's German with its English", async () => {
    const r = await loadCourseYear(fakeDb({ changes: [change] }), { id: 7 }, live(), sel);
    expect(r.asOf.status).toBe("reconstructed");
    expect(r.row.course.name).toBe("Old");
    expect(r.row.course.i18n.de).toEqual({ desc: "jetzt", assessment: "Klausur" });
  });

  it("leaves the locale copies alone when nothing text-like was reversed", async () => {
    const ec = { at_ms: change.at_ms, diff: { ec: { before: 5, after: 6 } } };
    const r = await loadCourseYear(fakeDb({ changes: [ec] }), { id: 7 }, live(), sel);
    expect(r.row.course.ec).toBe(5);
    expect(r.row.course.i18n).toEqual(live().course.i18n);
  });

  it("keeps the restored copies when i18n itself was reversed", async () => {
    const both = {
      at_ms: change.at_ms,
      diff: { name: change.diff.name, i18n: { before: { de: { name: "Alt" } }, after: live().course.i18n } },
    };
    const r = await loadCourseYear(fakeDb({ changes: [both] }), { id: 7 }, live(), sel);
    expect(r.row.course.i18n).toEqual({ de: { name: "Alt" } });
  });

  // Archive A3: a long text reversed only to its digest (bulk import log)
  // is not shown — the section is left out and asOf.unrecorded names it.
  it("a description logged only as a digest: no text, no digest object, asOf.unrecorded names the section", async () => {
    const digest = { length: 900, sha256: "c".repeat(64), head: "Old text" };
    const imported = { at_ms: change.at_ms, diff: { desc: { before: digest, after: "now" } } };
    const r = await loadCourseYear(fakeDb({ changes: [imported] }), { id: 7 }, live(), sel);
    expect(r.row.course.desc).toBeNull();
    expect(JSON.stringify(r.row)).not.toContain("sha256");
    expect(r.asOf.unrecorded).toEqual(["description"]);
    expect(r.row.course.i18n.de).toEqual({ name: "Neuer Name", assessment: "Klausur" });
  });

  it("asOf carries no `unrecorded` key when every reversed text was logged in full", async () => {
    const r = await loadCourseYear(fakeDb({ changes: [change] }), { id: 7 }, live(), sel);
    expect(r.asOf).not.toHaveProperty("unrecorded");
  });
});

// Review #253: a regulation viewed for an intake year it does not cover was
// still "reconstructed" — it never applied to students starting that year.
describe("withRegulationYear", () => {
  const data = {
    v: "1",
    regulation: { code: "TER-2025-26", intakes: { from: { academicYear: 2025, slot: 1 }, to: null } },
    groups: [],
  };
  const past = (first) => ({
    first,
    label: `${first}-${String((first + 1) % 100).padStart(2, "0")}`,
    currentFirst: 2026,
    isCurrent: false,
  });

  it("a covered intake year is reconstructed", async () => {
    const r = await withRegulationYear(fakeDb(), { id: 7 }, data, past(2025));
    expect(r.asOf.status).toBe("reconstructed");
  });

  it("a year before the regulation's intake window is no_record", async () => {
    const r = await withRegulationYear(fakeDb(), { id: 7 }, data, past(2018));
    expect(r.asOf.status).toBe("no_record");
    expect(r.groups).toEqual([]);
  });

  it("the current year stays current whatever the window", async () => {
    const r = await withRegulationYear(fakeDb(), { id: 7 }, data, { ...past(2026), isCurrent: true });
    expect(r.asOf.status).toBe("current");
  });
});
