// Migration 0047 (import_runs): DDL shape, idempotency, post-check and the
// down-step's refusals. The database is a fake that records SQL text; the
// migration is never run against a real database here.

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { declaresImportRuns, down, EXPECTED, up } from "./migrations/0047-import-runs.js";

const COLUMNS = ["id", "tenant_id", "kind", "source", "dry_run", "status", "counts", "started_at", "finished_at"];
const CONSTRAINTS = ["import_runs_counts_object", "import_runs_kind_check", "import_runs_status_check"];

function textOf(q) {
  return (q.queryChunks ?? []).map((c) => (Array.isArray(c.value) ? c.value.join("") : "")).join(" ");
}

// `state.exists` flips with create/drop so the post-check reflects the batch.
function makeDb({ exists = false, refs = [], rowsInTable = [] } = {}) {
  const state = { exists, log: [], batches: [] };
  const run = async (q) => {
    const text = textOf(q).replace(/\s+/g, " ").trim();
    state.log.push(text);
    if (text.includes("current_database")) return { rows: [{ current_database: "test" }] };
    if (text.startsWith("select to_regclass")) return { rows: [{ reg: state.exists ? "import_runs" : null }] };
    if (text.includes("from information_schema.columns"))
      return { rows: state.exists ? COLUMNS.map((column_name) => ({ column_name })) : [] };
    if (text.includes("from pg_constraint where conname") || text.includes("from pg_constraint where conname in"))
      return { rows: state.exists ? CONSTRAINTS.map((conname) => ({ conname })) : [] };
    if (text.includes("confrelid")) return { rows: refs };
    if (text.includes("from pg_indexes"))
      return { rows: state.exists ? [{ indexname: "import_runs_tenant_kind_started_idx" }] : [] };
    if (text.includes("from import_runs r join tenants")) return { rows: rowsInTable };
    return { rows: [] };
  };
  return {
    state,
    execute: (q) => {
      const text = textOf(q);
      // Apply side effects eagerly: the batch collects the SQL objects, then awaits them.
      if (/create table if not exists import_runs/.test(text)) state.exists = true;
      if (/drop table if exists import_runs/.test(text)) state.exists = false;
      return run(q);
    },
    batch: vi.fn(async (statements) => {
      state.batches.push(statements);
      return Promise.all(statements);
    }),
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("0047 up", () => {
  it("creates the spec DDL in one batch, with lock_timeout first and current_database printed before it", async () => {
    const db = makeDb();
    await up(db);
    expect(db.state.log[0]).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1);
    const ddl = db.state.log.join("\n");
    expect(db.state.log[1]).toContain("set local lock_timeout");
    expect(ddl).toContain("create table if not exists import_runs");
    expect(ddl).toContain("tenant_id integer not null references tenants(id) on delete cascade");
    expect(ddl).toContain("kind varchar(16) not null");
    expect(ddl).toContain("status varchar(12) not null default 'running'");
    expect(ddl).toContain("counts jsonb not null default '{}'::jsonb");
    expect(ddl).toContain("started_at timestamp not null default now()");
    expect(ddl).toContain("finished_at timestamp,");
    expect(ddl).toContain("check (kind in ('catalogue','timetable','exams','details'))");
    expect(ddl).toContain("check (status in ('running','succeeded','failed','aborted'))");
    expect(ddl).toContain("check (jsonb_typeof(counts) = 'object')");
    expect(ddl).toContain(
      "create index if not exists import_runs_tenant_kind_started_idx on import_runs (tenant_id, kind, started_at desc)"
    );
  });

  it("is idempotent: every statement is if-not-exists, and a second run still passes the post-check", async () => {
    const db = makeDb();
    await up(db);
    await up(db);
    const creates = db.state.log.filter((t) => /^create /.test(t));
    expect(creates.length).toBeGreaterThan(0);
    for (const t of creates) expect(t).toMatch(/if not exists/);
  });

  it("throws when the post-check does not find the objects", async () => {
    const db = makeDb();
    db.execute = ((orig) => (q) => {
      const text = textOf(q);
      if (/create table if not exists import_runs/.test(text)) return Promise.resolve({ rows: [] });
      return orig(q);
    })(db.execute);
    await expect(up(db)).rejects.toThrow(/validation FAILED/);
  });

  it("expects the nine columns, three CHECKs and one index", () => {
    expect(EXPECTED).toEqual({ table: 1, columns: 9, constraints: 3, indexes: 1 });
  });
});

describe("0047 down", () => {
  it("detects a declaration in db/schema.js and refuses before touching anything", async () => {
    expect(declaresImportRuns('export const importRuns = pgTable("import_runs", {})')).toBe(true);
    expect(declaresImportRuns('pgTable( "import_runs", {})')).toBe(true);
    expect(declaresImportRuns('export const plans = pgTable("plans", {})')).toBe(false);
    const db = makeDb({ exists: true });
    await expect(down(db, { schemaSource: "export const importRuns = pgTable('import_runs', {})" })).rejects.toThrow(
      /down REFUSED: db\/schema\.js still declares importRuns/
    );
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses while a foreign key references import_runs", async () => {
    const db = makeDb({ exists: true, refs: [{ referencing_table: "course_changes", conname: "cc_run_fk" }] });
    await expect(down(db, { schemaSource: "" })).rejects.toThrow(/course_changes\.cc_run_fk/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("dumps every row with its tenant slug, then drops the table", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0047-"));
    const db = makeDb({
      exists: true,
      rowsInTable: [{ tenant_slug: "tum", row: { id: 1, kind: "catalogue", status: "succeeded", counts: {} } }],
    });
    await down(db, { schemaSource: "", backupDir: dir });
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-0047-import-runs\.json$/);
    const dump = JSON.parse(readFileSync(join(dir, files[0]), "utf8"));
    expect(dump.importRuns).toEqual([
      { tenant_slug: "tum", id: 1, kind: "catalogue", status: "succeeded", counts: {} },
    ]);
    expect(db.state.log.some((t) => /drop table if exists import_runs/.test(t))).toBe(true);
    expect(db.state.exists).toBe(false);
  });

  it("writes no backup for an empty table and still drops it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0047-"));
    const db = makeDb({ exists: true });
    await down(db, { schemaSource: "", backupDir: dir });
    expect(readdirSync(dir)).toHaveLength(0);
    expect(db.state.exists).toBe(false);
  });

  it("is a no-op on a database where the table is already gone", async () => {
    const db = makeDb({ exists: false });
    await expect(down(db, { schemaSource: "" })).resolves.toBeUndefined();
  });
});
