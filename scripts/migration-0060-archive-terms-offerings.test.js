// Migration 0060 (academic_terms, course_offerings, course_changes): DDL shape,
// idempotency, preconditions, post-check and the down-step's refusals. The
// database is a fake that renders drizzle SQL to text; nothing runs against a
// real database here (the up/up/down/up rehearsal on a throwaway local
// Postgres is described in the A3 report).

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { declaredArchiveTables, down, EXPECTED, restore, up } from "./migrations/0060-archive-terms-offerings.js";

const dialect = new PgDialect();
const textOf = (q) => dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim();

const COLUMNS = 31;
const CONSTRAINTS = 12;
const INDEXES = 6;

// `state.exists` flips with create/drop so the post-check reflects the batch.
function makeDb({ exists = false, prereqs = true, links = [], rows = {} } = {}) {
  const state = { exists, log: [], batches: 0 };
  const respond = (text) => {
    if (text.includes("current_database")) return { rows: [{ current_database: "test" }] };
    if (text.includes("to_regclass('public.import_runs') as import_runs"))
      return { rows: [{ import_runs: prereqs ? "import_runs" : null, courses_id_tenant_idx: prereqs ? "x" : null }] };
    if (text.startsWith("select table_name from information_schema.tables"))
      return {
        rows: state.exists
          ? ["academic_terms", "course_offerings", "course_changes"].map((table_name) => ({ table_name }))
          : [],
      };
    if (text.includes("from information_schema.columns") && text.includes("academic_term_id")) return { rows: links };
    if (text.includes("from information_schema.columns"))
      return { rows: state.exists ? Array.from({ length: COLUMNS }, (_, i) => ({ column_name: `c${i}` })) : [] };
    if (text.includes("from pg_constraint where conname in"))
      return { rows: state.exists ? Array.from({ length: CONSTRAINTS }, (_, i) => ({ conname: `k${i}` })) : [] };
    if (text.includes("from pg_indexes"))
      return { rows: state.exists ? Array.from({ length: INDEXES }, (_, i) => ({ indexname: `i${i}` })) : [] };
    if (text.includes("contype = 'f'")) return { rows: state.exists ? [{ conname: "fk", confdeltype: "n" }] : [] };
    if (text.includes("from academic_terms a join tenants")) return { rows: rows.terms ?? [] };
    if (text.includes("from course_offerings o join tenants")) return { rows: rows.offerings ?? [] };
    if (text.includes("from course_changes x join tenants")) return { rows: rows.changes ?? [] };
    return { rows: [] };
  };
  const execute = (q) => {
    const text = textOf(q);
    state.log.push(text);
    if (/create table if not exists course_changes/.test(text)) state.exists = true;
    if (/drop table if exists academic_terms/.test(text)) state.exists = false;
    return Promise.resolve(respond(text));
  };
  return {
    state,
    execute,
    batch: vi.fn(async (statements) => {
      state.batches++;
      return Promise.all(statements);
    }),
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("0060 up", () => {
  it("prints current_database first, then one batch opening with lock_timeout", async () => {
    const db = makeDb();
    await up(db);
    expect(db.state.log[0]).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1);
    const lockAt = db.state.log.findIndex((t) => t.includes("set local lock_timeout"));
    const firstCreate = db.state.log.findIndex((t) => t.startsWith("create "));
    expect(lockAt).toBeGreaterThan(0);
    expect(lockAt).toBeLessThan(firstCreate);
  });

  it("creates the spec DDL: tenant cascade, composite FKs, CHECKs, indexes", async () => {
    const db = makeDb();
    await up(db);
    const ddl = db.state.log.join("\n");
    for (const t of ["academic_terms", "course_offerings", "course_changes"]) {
      expect(ddl).toContain(`create table if not exists ${t}`);
    }
    expect(ddl.match(/tenant_id \w* ?integer not null references tenants\(id\) on delete cascade/g)).toHaveLength(3);
    expect(ddl).toContain(
      "constraint course_offerings_course_fk foreign key (course_id, tenant_id) references courses (id, tenant_id) on delete cascade"
    );
    expect(ddl).toContain(
      "constraint course_offerings_term_fk foreign key (academic_term_id, tenant_id) references academic_terms (id, tenant_id) on delete cascade"
    );
    expect(ddl).toContain(
      "constraint course_offerings_lecturers_no_email check (position('@' in lecturers::text) = 0)"
    );
    expect(ddl).toContain("check (status in ('planned','confirmed','cancelled'))");
    expect(ddl).toContain("check (source in ('catalogue_pattern','timetable','tumonline','studyguide','manual'))");
    expect(ddl).toContain("check (source in ('baseline','admin','import','catalogue-patch','migration','seed'))");
    expect(ddl).toContain("import_run_id integer references import_runs(id) on delete set null");
    expect(ddl).toMatch(/course_id integer, course_code varchar\(64\) not null/); // no FK on course_id (D3)
    expect(ddl).toContain("starts_on date, ends_on date"); // nullable (D5)
    expect(ddl).toContain(
      "create unique index if not exists academic_terms_tenant_year_slot_idx on academic_terms (tenant_id, academic_year, slot)"
    );
    expect(ddl).toContain(
      "create unique index if not exists course_offerings_course_term_idx on course_offerings (course_id, academic_term_id)"
    );
    expect(ddl).toContain(
      "create index if not exists course_changes_tenant_code_idx on course_changes (tenant_id, course_code, changed_at desc)"
    );
  });

  // Review round 4, item 1: who confirmed an offering, so the timetable can
  // undo exactly its own confirmation of a manual/tumonline/studyguide row.
  it("course_offerings.confirmed_by: nullable, only 'timetable', also added to a table created before it", async () => {
    const db = makeDb();
    await up(db);
    const ddl = db.state.log.join("\n");
    expect(ddl).toMatch(/source varchar\(24\) not null, confirmed_by varchar\(16\), fetched_at timestamp/);
    expect(ddl).toContain(
      "constraint course_offerings_confirmed_by_check check (confirmed_by is null or confirmed_by = 'timetable')"
    );
    expect(ddl).toContain("alter table course_offerings add column if not exists confirmed_by varchar(16)");
    const drop = db.state.log.indexOf(
      "alter table course_offerings drop constraint if exists course_offerings_confirmed_by_check"
    );
    expect(drop).toBeGreaterThan(0);
    expect(db.state.log[drop + 1]).toBe(
      "alter table course_offerings add constraint course_offerings_confirmed_by_check check (confirmed_by is null or confirmed_by = 'timetable')"
    );
  });

  it("is idempotent: every create is if-not-exists, a second run passes the post-check", async () => {
    const db = makeDb();
    await up(db);
    await up(db);
    const creates = db.state.log.filter((t) => t.startsWith("create "));
    expect(creates.length).toBe(18); // 9 per run
    for (const t of creates) expect(t).toMatch(/if not exists/);
  });

  it("refuses before any write when import_runs (0047) or courses_id_tenant_idx (0042) is missing", async () => {
    const db = makeDb({ prereqs: false });
    await expect(up(db)).rejects.toThrow(
      /REFUSED before any write — missing: import_runs .*0047.*courses_id_tenant_idx/
    );
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("throws when the post-check does not find the objects", async () => {
    const db = makeDb();
    const exec = db.execute;
    db.execute = (q) =>
      /create table if not exists course_changes/.test(textOf(q)) ? Promise.resolve({ rows: [] }) : exec(q);
    await expect(up(db)).rejects.toThrow(/validation FAILED/);
  });

  it("expects 3 tables, 31 columns, 12 constraints, 6 indexes and the SET NULL import-run FK", () => {
    expect(EXPECTED).toEqual({ tables: 3, columns: 31, constraints: 12, indexes: 6, importRunFk: 1 });
  });
});

describe("0060 down", () => {
  it("detects declarations — and the real db/schema.js declares course_changes on this branch", () => {
    expect(declaredArchiveTables('export const courseChanges = pgTable("course_changes", {})')).toEqual([
      "course_changes",
    ]);
    expect(declaredArchiveTables('pgTable( "academic_terms", {})')).toEqual(["academic_terms"]);
    expect(declaredArchiveTables("export const courseOfferingsX = 1")).toEqual([]);
    expect(declaredArchiveTables(readFileSync("db/schema.js", "utf8"))).toEqual(["course_changes"]);
  });

  it("refuses while declared, before touching anything", async () => {
    const db = makeDb({ exists: true });
    await expect(down(db, { schemaSource: 'export const courseChanges = pgTable("course_changes")' })).rejects.toThrow(
      /down REFUSED: db\/schema\.js still declares course_changes/
    );
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses while the 0062 link columns exist", async () => {
    const db = makeDb({ exists: true, links: [{ table_name: "timetable_sessions", column_name: "offering_id" }] });
    await expect(down(db, { schemaSource: "" })).rejects.toThrow(/timetable_sessions\.offering_id.*0062/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("dumps the three tables by natural key, then drops them in one batch", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0060-"));
    const db = makeDb({
      exists: true,
      rows: {
        terms: [{ tenant_slug: "tum", academic_year: 2026, slot: 1, label: "WiSe 2026/27" }],
        offerings: [{ tenant_slug: "tum", course_code: "IN1", academic_year: 2026, slot: 1, status: "confirmed" }],
        changes: [{ tenant_slug: "tum", course_code: "IN1", source: "admin", diff: {} }],
      },
    });
    await down(db, { schemaSource: "", backupDir: dir });
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-0060-archive-terms-offerings\.json$/);
    const dump = JSON.parse(readFileSync(join(dir, files[0]), "utf8"));
    expect(dump.courseOfferings[0]).toMatchObject({ tenant_slug: "tum", course_code: "IN1" });
    const drops = db.state.log.filter((t) => t.startsWith("drop table"));
    expect(drops).toEqual([
      "drop table if exists course_changes",
      "drop table if exists course_offerings",
      "drop table if exists academic_terms",
    ]);
    expect(db.state.exists).toBe(false);
  });

  it("is a no-op (no backup) on a database without the tables", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0060-"));
    const db = makeDb({ exists: false });
    await expect(down(db, { schemaSource: "", backupDir: dir })).resolves.toBeUndefined();
    expect(readdirSync(dir)).toHaveLength(0);
  });
});

describe("0060 dump/restore carry confirmed_by (round 4, item 1)", () => {
  it("the down dump selects it and the restore writes it", async () => {
    const src = readFileSync("scripts/migrations/0060-archive-terms-offerings.js", "utf8");
    expect(src).toMatch(/o\.source, o\.confirmed_by, o\.fetched_at/);
    expect(src).toMatch(/source, confirmed_by, fetched_at, created_at, updated_at\)/);
    expect(src).toMatch(/source text, confirmed_by text, fetched_at timestamp/);
  });
});

describe("0060 restore", () => {
  it("refuses without the tables, and re-inserts by natural key, tenant by slug", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0060-"));
    const file = join(dir, "x.json");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      file,
      JSON.stringify({ migration: "0060", academicTerms: [], courseOfferings: [], courseChanges: [] })
    );
    await expect(restore(makeDb({ exists: false }), file)).rejects.toThrow(/re-run the up-step first/);
    const db = makeDb({ exists: true });
    await restore(db, file);
    const text = db.state.log.join("\n");
    expect(text).toContain("join tenants t on t.slug = r.tenant_slug");
    expect(text).toContain("join courses c on c.tenant_id = t.id and c.code = r.course_code");
    expect(text).toContain("on conflict (tenant_id, academic_year, slot) do nothing");
    expect(text).toContain("on conflict (course_id, academic_term_id) do nothing");
    expect(text).toMatch(/where not exists \( select 1 from course_changes x where x\.tenant_id = t\.id/);
  });
});
