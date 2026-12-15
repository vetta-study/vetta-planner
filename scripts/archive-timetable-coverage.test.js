// Per-tenant archive-link coverage check (timetable-next spec §6.5 T5, §5.3):
// 0 terms without academic_term_id, 0 sessions/exams without offering_id.
// Synthetic data through an injected db; never a real database.

import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  checkCoverage,
  EXIT_CLEAN,
  EXIT_DEGRADED,
  EXIT_GAPS,
  formatCoverage,
  parseCoverageArgs,
} from "./archive-timetable-coverage.mjs";

const dialect = new PgDialect();
const render = (q) => {
  const { sql, params } = dialect.sqlToQuery(q);
  return { text: sql.replace(/\s+/g, " ").trim(), params };
};

const PRESENT = { academic_terms: true, course_offerings: true, link_columns: 3 };
const CLEAN_ROWS = [
  { slug: "tudelft", terms_unlinked: 0, sessions_unlinked: 0, exams_unlinked: 0, mislinked: 0 },
  { slug: "tum", terms_unlinked: 0, sessions_unlinked: 0, exams_unlinked: 0, mislinked: 0 },
];

// A fake db answering by statement; records every rendered statement.
function fakeDb({ presence = PRESENT, perTenant = CLEAN_ROWS, details = [], fail = null } = {}) {
  const seen = [];
  return {
    seen,
    async execute(q) {
      const r = render(q);
      seen.push(r);
      if (fail?.test(r.text)) throw new Error("connection refused");
      if (/current_database\(\)/.test(r.text)) return { rows: [{ current_database: "synthetic" }] };
      if (/to_regclass/.test(r.text)) return { rows: [presence] };
      if (/as terms_unlinked/.test(r.text)) return { rows: perTenant };
      if (/as problem/.test(r.text)) return { rows: details };
      throw new Error(`unexpected statement: ${r.text}`);
    },
  };
}

describe("parseCoverageArgs", () => {
  it("no arguments: every tenant", () => {
    expect(parseCoverageArgs(["node", "x"])).toEqual({ slug: null });
  });
  it("--tenant <slug> narrows to one tenant; a malformed slug is refused", () => {
    expect(parseCoverageArgs(["node", "x", "--tenant", "tum"])).toEqual({ slug: "tum" });
    expect(parseCoverageArgs(["node", "x", "--tenant", "TUM;drop"]).error).toMatch(/invalid --tenant/);
    expect(parseCoverageArgs(["node", "x", "--tenant"]).error).toMatch(/Usage/);
  });
  // Review #217: `--tenant=tum` used to be ignored, so the run silently checked every tenant.
  it("--tenant=<slug> narrows too; an unknown argument is refused, never ignored", () => {
    expect(parseCoverageArgs(["node", "x", "--tenant=tum"])).toEqual({ slug: "tum" });
    expect(parseCoverageArgs(["node", "x", "--tenant="]).error).toMatch(/Usage/);
    expect(parseCoverageArgs(["node", "x", "--tenant=TUM;x"]).error).toMatch(/invalid --tenant/);
    expect(parseCoverageArgs(["node", "x", "--tennant", "tum"]).error).toMatch(/Usage/);
    expect(parseCoverageArgs(["node", "x", "tum"]).error).toMatch(/Usage/);
  });
});

describe("checkCoverage", () => {
  it("CLEAN: every tenant 0/0/0 and nothing mislinked", async () => {
    const db = fakeDb();
    const r = await checkCoverage(db);
    expect(r.verdict).toBe("CLEAN");
    expect(r.exitCode).toBe(EXIT_CLEAN);
    expect(r.database).toBe("synthetic");
    expect(r.perTenant).toEqual(CLEAN_ROWS);
    // no detail query when there is nothing to list
    expect(db.seen.some((s) => /as problem/.test(s.text))).toBe(false);
  });

  it("accepts a driver that returns the row array itself (pg-proxy) as well as { rows }", async () => {
    const inner = fakeDb();
    const db = { execute: async (q) => (await inner.execute(q)).rows };
    expect((await checkCoverage(db)).verdict).toBe("CLEAN");
  });

  it("is read-only: every statement is a select", async () => {
    const db = fakeDb({
      perTenant: [{ slug: "tum", terms_unlinked: 1, sessions_unlinked: 0, exams_unlinked: 0, mislinked: 0 }],
    });
    await checkCoverage(db);
    for (const s of db.seen) {
      expect(s.text).toMatch(/^select /);
      expect(s.text).not.toMatch(/\b(insert|update|delete|alter|drop|create)\b/i);
    }
  });

  it("GAPS: an unlinked term, sessions or exams (e.g. exams imported before 0062) are listed", async () => {
    const details = [
      { slug: "tum", problem: "exam without offering", term: "WiSe 2026/27", course_code: "IN2346", rows: 2 },
    ];
    const r = await checkCoverage(
      fakeDb({
        perTenant: [{ slug: "tum", terms_unlinked: 0, sessions_unlinked: 0, exams_unlinked: 2, mislinked: 0 }],
        details,
      })
    );
    expect(r.verdict).toBe("GAPS");
    expect(r.exitCode).toBe(EXIT_GAPS);
    expect(r.details).toEqual(details);
  });

  // Review #217: a GAPS caused only by mislinks printed no line to fix.
  it("details list mislinked terms, sessions and exams too, each branch scoped to the tenant before grouping", async () => {
    const db = fakeDb({
      perTenant: [{ slug: "tum", terms_unlinked: 0, sessions_unlinked: 0, exams_unlinked: 0, mislinked: 3 }],
    });
    await checkCoverage(db, { slug: "tum" });
    const d = db.seen.find((s) => /as problem/.test(s.text));
    expect(d).toBeDefined();
    for (const problem of [
      "term without academic term",
      "term linked to another year/slot",
      "session without offering",
      "exam without offering",
      "session linked to another term or course",
      "exam linked to another term or course",
    ]) {
      expect(d.text).toContain(`'${problem}'`);
    }
    // the slug filter sits in every branch (6), not only around the union
    expect((d.text.match(/t\.slug = \$\d+/g) || []).length).toBe(6);
    expect(d.params.filter((p) => p === "tum")).toHaveLength(6);
  });

  it("GAPS: a row linked to another course's or another term's offering counts too", async () => {
    const r = await checkCoverage(
      fakeDb({
        perTenant: [{ slug: "tum", terms_unlinked: 0, sessions_unlinked: 0, exams_unlinked: 0, mislinked: 1 }],
      })
    );
    expect(r.verdict).toBe("GAPS");
  });

  it("every per-tenant count is scoped to its tenant; --tenant filters by slug as a parameter", async () => {
    const db = fakeDb({ perTenant: [CLEAN_ROWS[1]] });
    await checkCoverage(db, { slug: "tum" });
    const per = db.seen.find((s) => /as terms_unlinked/.test(s.text));
    expect(per.params).toEqual(["tum"]);
    expect(per.text).toMatch(/where t\.slug = \$1/);
    const scoped = per.text.match(/x\.tenant_id = t\.id/g) || [];
    expect(scoped.length).toBeGreaterThanOrEqual(5); // 3 unlinked counts + 2 session/exam mislink counts
    expect(per.text).toContain("from timetable_terms x");
    expect(per.text).toContain("from timetable_sessions x");
    expect(per.text).toContain("from timetable_exams x");
  });

  it("the mislink rule (A3): offering of another (year, slot) than the term's current one, or another course (aliases resolved)", async () => {
    const db = fakeDb();
    await checkCoverage(db);
    const per = db.seen.find((s) => /as terms_unlinked/.test(s.text)).text;
    // A3's own builders: the row's target offering from the term's CURRENT (year, slot) and its live code,
    // never the term's stored link (0062 --relink's "stale" rule)
    expect(per).toContain(
      "left join academic_terms at on at.tenant_id = tt.tenant_id and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot"
    );
    expect(per).toContain(
      "left join course_offerings o on o.tenant_id = x.tenant_id and o.course_id = c.id and o.academic_term_id = at.id"
    );
    expect(per).toContain("x.offering_id is not null and x.offering_id is distinct from o.id");
    expect(per).not.toContain("o.academic_term_id is distinct from tt.academic_term_id");
    expect(per).toContain("course_code_aliases a where a.tenant_id = x.tenant_id and a.old_code = x.course_code");
    expect(per).toContain("tt.academic_term_id is not null and tt.academic_term_id is distinct from at.id");
  });

  it("DEGRADED: link columns or archive tables missing (0060-0062 not applied) — nothing compared", async () => {
    for (const presence of [
      { ...PRESENT, link_columns: 0 },
      { ...PRESENT, link_columns: 2 },
      { ...PRESENT, course_offerings: false },
    ]) {
      const db = fakeDb({ presence });
      const r = await checkCoverage(db);
      expect(r.verdict).toBe("DEGRADED");
      expect(r.exitCode).toBe(EXIT_DEGRADED);
      expect(r.reason).toMatch(/0060|0062/);
      expect(db.seen.some((s) => /as terms_unlinked/.test(s.text))).toBe(false);
    }
  });

  it("DEGRADED: an unknown --tenant compared nothing", async () => {
    const r = await checkCoverage(fakeDb({ perTenant: [] }), { slug: "nope" });
    expect(r.verdict).toBe("DEGRADED");
    expect(r.reason).toMatch(/no tenant/);
  });

  it("DEGRADED: a failing query is never reported as clean", async () => {
    const r = await checkCoverage(fakeDb({ fail: /as terms_unlinked/ }));
    expect(r.verdict).toBe("DEGRADED");
    expect(r.reason).toMatch(/connection refused/);
  });
});

describe("formatCoverage", () => {
  it("prints one 0/0/0 line per tenant and the verdict last", () => {
    const out = formatCoverage({
      database: "synthetic",
      perTenant: [{ slug: "tum", terms_unlinked: 0, sessions_unlinked: 3, exams_unlinked: 0, mislinked: 0 }],
      details: [{ slug: "tum", problem: "session without offering", term: "WiSe 2026/27", course_code: "X1", rows: 3 }],
      verdict: "GAPS",
      exitCode: EXIT_GAPS,
    });
    const lines = out.split("\n");
    expect(lines[0]).toMatch(/current_database\(\): synthetic/);
    expect(out).toMatch(/tum\s+0\/3\/0\s+mislinked 0/);
    expect(out).toMatch(/session without offering .*WiSe 2026\/27.*X1.*3/);
    expect(out).toContain("0062-timetable-archive-links.js --relink --tenant <slug>");
    expect(lines.at(-1)).toBe("[archive-timetable-coverage] GAPS (exit 1)");
  });

  it("DEGRADED says it is not a clean result", () => {
    const out = formatCoverage({ verdict: "DEGRADED", exitCode: EXIT_DEGRADED, reason: "x", perTenant: [] });
    expect(out).toMatch(/NOT a clean result/);
  });
});
