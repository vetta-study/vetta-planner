// Migration 0061 (academic terms + offerings backfill, change-log baseline):
// statement shape, tenant scoping, refusals, manifest and the down-step. The
// database is a fake that renders drizzle SQL to text; the real up/up/down/up
// rehearsal ran against a throwaway local Postgres (see the A3 report).

import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  backfillStatements,
  baseline,
  baselineDown,
  down,
  manifestEntry,
  patternSlots,
  up,
} from "./migrations/0061-archive-offerings-backfill.js";

const dialect = new PgDialect();
const render = (q) => {
  const { sql, params } = dialect.sqlToQuery(q);
  return { text: sql.replace(/\s+/g, " ").trim(), params };
};

const TENANTS = [
  { id: 1, slug: "tum", rules_config: { timetable: { slotsPerYear: 2 } } },
  { id: 2, slug: "nos", rules_config: {} },
];
const DOC = { terms: [{ tenant: "tum", academicYear: 2027, slot: 1, label: "WiSe 2027/28" }] };

function makeDb({ tables = true, links = [], ttCount = 1, batchFails = false, database = "test" } = {}) {
  const state = { log: [], batches: [] };
  const respond = (text) => {
    if (text.includes("current_database")) return { rows: [{ current_database: database }] };
    if (text.startsWith("select table_name from information_schema.tables"))
      return {
        rows: tables
          ? ["import_runs", "academic_terms", "course_offerings", "course_changes"].map((table_name) => ({
              table_name,
            }))
          : [],
      };
    if (text.includes("from information_schema.columns")) return { rows: links };
    if (text.startsWith("select id, slug, rules_config from tenants")) return { rows: TENANTS };
    if (text.startsWith("select id, slug from tenants")) return { rows: TENANTS };
    if (text.includes("count(*)::int as n from timetable_terms")) return { rows: [{ n: ttCount }] };
    if (text.startsWith("select distinct quarters")) return { rows: [{ quarters: [1, 3] }, { quarters: [2, 4] }] };
    if (text.startsWith("insert into import_runs")) return { rows: [{ id: 41 }] };
    if (text.includes("timetable_terms_without_academic_term"))
      return {
        rows: [
          {
            timetable_terms_without_academic_term: 0,
            timetabled_pairs_without_offering: 0,
            dates_from_label_only_drafts: 0,
          },
        ],
      };
    if (text.includes("offerings_left")) return { rows: [{ offerings_left: 0, terms_kept_referenced: 0 }] };
    if (text.includes("count(*)::int as n from course_changes")) return { rows: [{ n: 0 }] };
    return { rows: [] };
  };
  return {
    state,
    execute: (q) => {
      const r = render(q);
      state.log.push(r);
      return Promise.resolve(respond(r.text));
    },
    batch: vi.fn(async (statements) => {
      state.batches.push(statements.length);
      if (batchFails) throw new Error("boom: constraint violated");
      const results = await Promise.all(statements);
      // step 1 creates one term, step 2 fills one, steps 3/4 create offerings
      return results.map((r, i) =>
        i === 1
          ? { rows: [{ id: 7, inserted: true }] }
          : i === 2
            ? { rows: [{ id: 8, inserted: false }] }
            : i >= 3
              ? { rows: [{ id: 100 + i }] }
              : r
      );
    }),
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("patternSlots", () => {
  it("maps each distinct pattern to its slots and drops unusable ones", () => {
    expect(patternSlots([[1, 3], [2, 4], [1, 2, 3, 4], []], 2)).toEqual([
      { quarters: [1, 3], slots: [1] },
      { quarters: [2, 4], slots: [2] },
      { quarters: [1, 2, 3, 4], slots: [1, 2] },
    ]);
  });
});

describe("backfillStatements", () => {
  const db = { execute: (q) => q };
  const stmts = backfillStatements(db, {
    tenantId: 5,
    terms: [{ academicYear: 2027, slot: 1, label: "WiSe 2027/28", startsOn: null, endsOn: null }],
    patterns: [{ quarters: [1, 3], slots: [1] }],
  }).map(render);

  it("opens with lock_timeout, then steps 1, 2, 3+6, 4", () => {
    expect(stmts[0].text).toBe("set local lock_timeout = '5s'");
    expect(stmts[1].text).toMatch(
      /^insert into academic_terms .* from timetable_terms tt where tt\.tenant_id = \$\d+ on conflict/
    );
    expect(stmts[2].text).toMatch(/^insert into academic_terms .* from jsonb_to_recordset/);
    expect(stmts[3].text).toMatch(
      /^insert into course_offerings .* 'confirmed', 'timetable', 'timetable', max\(x\.updated_at\)/
    );
    // round 4, item 1: the backfill's timetable confirmations carry the marker the writers set
    expect(stmts[3].text).toMatch(
      /^insert into course_offerings \(tenant_id, course_id, academic_term_id, status, source, confirmed_by, fetched_at\) select c\.tenant_id, c\.id, at\.id, 'confirmed', 'timetable', 'timetable', max/
    );
    expect(stmts[4].text).toMatch(/^insert into course_offerings .* 'planned', 'catalogue_pattern'/);
  });

  it("step 1 copies dates only from a published or timetabled term, and fills only NULL dates", () => {
    expect(stmts[1].text).toContain(
      "case when (tt.status = 'published' or exists ( select 1 from timetable_sessions s where s.tenant_id = tt.tenant_id and s.term_id = tt.id)) then tt.lecture_start end"
    );
    for (const s of [stmts[1], stmts[2]]) {
      expect(s.text).toContain("academic_terms.starts_on is null and academic_terms.ends_on is null");
      expect(s.text).not.toMatch(/set label/);
      expect(s.text).toContain("returning id, (xmax = 0) as inserted");
    }
  });

  it("steps 3+6 take sessions and exams, codes through aliases; 4 skips discontinued courses", () => {
    expect(stmts[3].text).toContain(
      "from timetable_sessions where tenant_id = $1 union all select term_id, course_code, updated_at from timetable_exams where tenant_id = $2"
    );
    expect(stmts[3].text).toContain("select a.new_code from course_code_aliases a where a.tenant_id = ");
    expect(stmts[3].text).toContain("on conflict (course_id, academic_term_id) do nothing");
    expect(stmts[4].text).toContain("where c.tenant_id = $");
    expect(stmts[4].text).toContain("and not c.discontinued");
    expect(stmts[4].text).toContain("on conflict (course_id, academic_term_id) do nothing");
  });

  it("every statement carries the tenant id", () => {
    for (const s of stmts.slice(1)) expect(s.params).toContain(5);
  });

  it("no planned-offering statement for a tenant without patterns", () => {
    expect(backfillStatements(db, { tenantId: 5, terms: [], patterns: [] })).toHaveLength(4);
  });
});

describe("manifestEntry", () => {
  it("splits created terms from filled dates and collects created offerings", () => {
    const e = manifestEntry("tum", 1, 41, [
      { rows: [] },
      {
        rows: [
          { id: 1, inserted: true },
          { id: 2, inserted: false },
        ],
      },
      { rows: [{ id: 3, inserted: true }] },
      { rows: [{ id: 10 }] },
      { rows: [{ id: 11 }, { id: 12 }] },
    ]);
    expect(e).toMatchObject({
      academicTermsCreated: [1, 3],
      academicTermDatesFilled: [2],
      offeringsCreated: [10, 11, 12],
      counts: { academicTermsFromTimetable: 1, academicTermsFromFile: 1, confirmedOfferings: 1, plannedOfferings: 2 },
    });
  });
});

describe("0061 up", () => {
  it("refuses before any write when 0060/0047 tables are missing", async () => {
    const db = makeDb({ tables: false });
    await expect(up(db, { termsDoc: DOC, backupDir: mkdtempSync(join(tmpdir(), "m61-")) })).rejects.toThrow(
      /REFUSED before any write — missing/
    );
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses an invalid academic-terms document before any write", async () => {
    const db = makeDb();
    const bad = { terms: [{ tenant: "tum", academicYear: 2027, slot: 3, label: "x" }] };
    await expect(up(db, { termsDoc: bad, backupDir: mkdtempSync(join(tmpdir(), "m61-")) })).rejects.toThrow(
      /slot must be between 1 and 2/
    );
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("per tenant with work: import run running -> batch -> succeeded; manifest written; idle tenants skipped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m61-"));
    const db = makeDb({ ttCount: 0 });
    const manifest = await up(db, { termsDoc: DOC, backupDir: dir });
    expect(db.state.log[0].text).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1); // tum only: nos has no S, no terms, no file terms
    const run = db.state.log.find((l) => l.text.startsWith("insert into import_runs"));
    expect(run.text).toContain("'catalogue'");
    expect(run.params).toContain(1);
    const done = db.state.log.find((l) => l.text.includes("set status = 'succeeded'"));
    expect(done.params).toEqual(expect.arrayContaining([41, 1]));
    expect(manifest.tenants).toHaveLength(1);
    expect(manifest.tenants[0]).toMatchObject({ slug: "tum", importRunId: 41, academicTermsCreated: [7] });
    const files = readdirSync(dir).filter((f) => f.endsWith("-0061-archive-offerings-backfill.up.json"));
    expect(files).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, files[0]), "utf8")).database).toBe("test");
  });

  // Review finding 6 (PR #215): an academic term whose dates came from
  // academic-terms.json is not a "label-only draft" even when a draft timetable
  // term at that (year, slot) carries the same dates.
  it("the label-only-draft post-check skips academic terms whose dates the academic-terms file gave", async () => {
    const dated = {
      terms: [
        {
          tenant: "tum",
          academicYear: 2027,
          slot: 1,
          label: "WiSe 2027/28",
          startsOn: "2027-10-18",
          endsOn: "2028-02-11",
        },
      ],
    };
    const db = makeDb({ ttCount: 0 });
    await up(db, { termsDoc: dated, backupDir: mkdtempSync(join(tmpdir(), "m61-")) });
    const checks = db.state.log.filter((l) => l.text.includes("dates_from_label_only_drafts"));
    expect(checks).toHaveLength(2); // one per tenant
    for (const c of checks) {
      expect(c.text).toContain("and at.starts_on = tt.lecture_start and at.ends_on = tt.lecture_end");
      expect(c.text).toMatch(
        /and not exists \(select 1 from jsonb_to_recordset\(\$\d+::jsonb\) as f\("academicYear" smallint, slot smallint, "startsOn" date, "endsOn" date\) where f\."academicYear" = at\.academic_year and f\.slot = at\.slot and f\."startsOn" = at\.starts_on and f\."endsOn" = at\.ends_on\)/
      );
    }
    const fileOf = (c) => JSON.parse(c.params.find((p) => typeof p === "string" && p.startsWith("[")));
    const [tum, nos] = checks; // tenants are checked in TENANTS order: tum (1), nos (2)
    expect(fileOf(tum)).toEqual([{ academicYear: 2027, slot: 1, startsOn: "2027-10-18", endsOn: "2028-02-11" }]);
    expect(fileOf(nos)).toEqual([]);
    expect(tum.params).toContain(1);
  });

  it("a failed batch marks its import run failed and the run fails loudly at the end", async () => {
    const db = makeDb({ batchFails: true, ttCount: 0 });
    await expect(up(db, { termsDoc: DOC, backupDir: mkdtempSync(join(tmpdir(), "m61-")) })).rejects.toThrow(
      /validation FAILED — batch failed: \[tum\]/
    );
    const failed = db.state.log.find((l) => l.text.includes("set status = 'failed'"));
    expect(failed.params.some((p) => typeof p === "string" && p.includes("boom"))).toBe(true);
  });
});

describe("0061 down", () => {
  it("refuses while the 0062 link columns exist", async () => {
    const db = makeDb({ links: [{ table_name: "timetable_terms", column_name: "academic_term_id" }] });
    await expect(down(db, { backupDir: mkdtempSync(join(tmpdir(), "m61-")) })).rejects.toThrow(/0062.*--down first/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses without an up manifest, or with one for another database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m61-"));
    await expect(down(makeDb(), { backupDir: dir })).rejects.toThrow(/no up manifest/);
    writeFileSync(
      join(dir, "2026-01-01-0061-archive-offerings-backfill.up.json"),
      JSON.stringify({ migration: "0061", database: "prod", tenants: [] })
    );
    await expect(down(makeDb(), { backupDir: dir })).rejects.toThrow(/another database/);
  });

  it("deletes exactly the created rows, tenant-scoped, keeps terms a later offering references", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m61-"));
    for (const [n, e] of [
      ["a", { academicTermsCreated: [1], academicTermDatesFilled: [], offeringsCreated: [10] }],
      ["b", { academicTermsCreated: [2], academicTermDatesFilled: [3], offeringsCreated: [11] }],
    ]) {
      writeFileSync(
        join(dir, `2026-01-0${n === "a" ? 1 : 2}-0061-archive-offerings-backfill.up.json`),
        JSON.stringify({ migration: "0061", database: "test", tenants: [{ slug: "tum", tenantId: 1, ...e }] })
      );
    }
    const db = makeDb();
    await down(db, { backupDir: dir });
    expect(db.batch).toHaveBeenCalledTimes(1);
    const del = db.state.log.find((l) => l.text.startsWith("delete from course_offerings"));
    expect(del.text).toMatch(/where tenant_id = \$1 and id in/);
    expect(del.params).toEqual([1, "[10,11]"]);
    const reset = db.state.log.find((l) => l.text.startsWith("update academic_terms set starts_on = null"));
    expect(reset.params).toEqual([1, "[3]"]);
    const delTerms = db.state.log.find((l) => l.text.startsWith("delete from academic_terms"));
    expect(delTerms.params).toEqual([1, "[1,2]"]);
    expect(delTerms.text).toContain(
      "and not exists (select 1 from course_offerings o where o.tenant_id = a.tenant_id and o.academic_term_id = a.id)"
    );
    expect(readdirSync(dir).some((f) => f.endsWith("-0061-archive-offerings-backfill.down.json"))).toBe(true);
  });
});

describe("0061 --baseline", () => {
  it("one baseline row per course, every field after-only, skipping tenants that have one", async () => {
    const db = makeDb();
    await baseline(db);
    const inserts = db.state.log.filter((l) => l.text.startsWith("insert into course_changes"));
    expect(inserts).toHaveLength(2);
    for (const i of inserts) {
      expect(i.text).toContain("'baseline'");
      expect(i.text).toContain("jsonb_build_object('before', null, 'after', f.value)");
      expect(i.text).toMatch(/\$\d+::text, to_jsonb\(c\.code\)/);
      // changed fields only: NULL (or empty details) fields are left out
      expect(i.text).toContain("where f.value <> 'null'::jsonb");
      expect(i.text).toContain("left join course_details d on d.course_id = c.id and d.tenant_id = c.tenant_id");
      expect(i.text).toMatch(
        /and not exists \(select 1 from course_changes x where x\.tenant_id = \$\d+ and x\.source = 'baseline'\)/
      );
      expect(i.params).toContain("migration:0061");
    }
  });

  it("--baseline --down deletes only this migration's baseline rows", async () => {
    const db = makeDb();
    await baselineDown(db, { backupDir: mkdtempSync(join(tmpdir(), "m61-")) });
    const del = db.state.log.find((l) => l.text.startsWith("delete from course_changes"));
    expect(del.text).toBe("delete from course_changes where source = 'baseline' and actor = $1");
    expect(del.params).toEqual(["migration:0061"]);
  });
});
