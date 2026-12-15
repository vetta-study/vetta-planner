// Migration 0069 (integration core): DDL shape, idempotency, post-check and the
// down-step's refusals and secret-free backup. The database is a fake that
// records SQL text; the migration is never run against a real database here.

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  declaresIntegrationTables,
  down,
  EXPECTED,
  PROVIDERS,
  providersInCheck,
  up,
} from "./migrations/0069-integrations-core.js";

const TABLES = ["integration_connections", "integration_runs", "external_ids", "campus_rooms"];

function textOf(q) {
  return (q.queryChunks ?? [])
    .map((c) => (Array.isArray(c.value) ? c.value.join("") : c.queryChunks ? textOf(c) : ""))
    .join(" ");
}

// What Postgres prints for the provider CHECK (pg_get_constraintdef).
const defOf = (providers) =>
  `CHECK (((provider)::text = ANY ((ARRAY[${providers.map((p) => `'${p}'::character varying`).join(", ")}])::text[])))`;

function makeDb({ exists = false, refs = [], rows = {}, providerDef = defOf(PROVIDERS) } = {}) {
  const state = { exists, log: [], batches: [] };
  const run = async (q) => {
    const text = textOf(q).replace(/\s+/g, " ").trim();
    state.log.push(text);
    if (text.includes("current_database")) return { rows: [{ current_database: "test" }] };
    if (text.includes("pg_get_constraintdef")) return { rows: state.exists ? [{ def: providerDef }] : [] };
    if (text.startsWith("select to_regclass")) return { rows: [{ reg: state.exists ? "x" : null }] };
    if (text.includes("from information_schema.columns"))
      return {
        rows: state.exists ? Array.from({ length: EXPECTED.columns }, (_, i) => ({ column_name: `c${i}` })) : [],
      };
    if (text.includes("from pg_constraint where conname"))
      return {
        rows: state.exists ? Array.from({ length: EXPECTED.constraints }, (_, i) => ({ conname: `k${i}` })) : [],
      };
    if (text.includes("confrelid")) return { rows: refs };
    if (text.includes("from pg_indexes"))
      return { rows: state.exists ? Array.from({ length: EXPECTED.indexes }, (_, i) => ({ indexname: `i${i}` })) : [] };
    for (const [key, list] of Object.entries(rows)) if (text.includes(`from ${key} `)) return { rows: list };
    return { rows: [] };
  };
  return {
    state,
    execute: (q) => {
      const text = textOf(q);
      if (/create table if not exists campus_rooms/.test(text)) state.exists = true;
      if (/drop table if exists campus_rooms/.test(text)) state.exists = false;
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

describe("0069 up", () => {
  it("prints current_database first, then one batch opening with lock_timeout", async () => {
    const db = makeDb();
    await up(db);
    expect(db.state.log[0]).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(db.state.log[1]).toContain("set local lock_timeout = '5s'");
    const ddl = db.state.log.join("\n");
    for (const t of TABLES) expect(ddl).toContain(`create table if not exists ${t}`);
    expect(ddl).toContain("constraint integration_runs_connection_fk foreign key (connection_id, tenant_id)");
    expect(ddl).toContain("references integration_connections (id, tenant_id) on delete cascade");
    expect(ddl).toContain("on integration_runs (connection_id) where status in ('queued','running','paused')");
    expect(ddl).toContain("constraint external_ids_key_unique unique (tenant_id, namespace, entity, external_id)");
    // wide enough for every derived namespace (registry.js MAX_NAMESPACE), e.g. `fixture:<48-char slug>`
    expect(ddl).toMatch(/namespace\s+varchar\(96\)\s+not null/);
    expect(ddl).toContain(
      "constraint campus_rooms_attribution_check check (source <> 'navigatum' or attribution is not null)"
    );
  });

  it("is idempotent: every create is if-not-exists and a second run passes the post-check", async () => {
    const db = makeDb();
    await up(db);
    await up(db);
    const creates = db.state.log.filter((t) => /^create /.test(t));
    expect(creates.length).toBe(18); // 9 per run
    for (const t of creates) expect(t).toMatch(/if not exists/);
  });

  it("throws when the post-check does not find the objects", async () => {
    const db = makeDb();
    const orig = db.execute;
    db.execute = (q) =>
      /create table if not exists campus_rooms/.test(textOf(q)) ? Promise.resolve({ rows: [] }) : orig(q);
    await expect(up(db)).rejects.toThrow(/validation FAILED/);
  });

  it("allows exactly the I1 providers — no 'personal-ical' (I3 uses no provider row)", async () => {
    expect(PROVIDERS).toEqual(["campusonline", "navigatum", "timetable-feed", "oeapi", "fixture"]);
    const db = makeDb();
    await up(db);
    const ddl = db.state.log.join("\n");
    expect(ddl).not.toContain("personal-ical");
    expect(ddl).toContain("check (provider in ('campusonline','navigatum','timetable-feed','oeapi','fixture'))");
  });

  it("re-asserts the provider CHECK on every run, so an earlier draft's list converges", async () => {
    const db = makeDb();
    await up(db);
    const drop = db.state.log.findIndex((t) =>
      t.includes("drop constraint if exists integration_connections_provider_check")
    );
    const add = db.state.log.findIndex((t) =>
      t.startsWith("alter table integration_connections add constraint integration_connections_provider_check")
    );
    expect(drop).toBeGreaterThan(0);
    expect(add).toBe(drop + 1);
    expect(db.batch).toHaveBeenCalledTimes(1);
  });

  it("fails the post-check while the live provider CHECK still allows 'personal-ical'", async () => {
    const db = makeDb({ providerDef: defOf([...PROVIDERS, "personal-ical"]) });
    await expect(up(db)).rejects.toThrow(/provider CHECK allows/);
  });

  it("reads the provider list out of a pg_get_constraintdef text", () => {
    expect(providersInCheck(defOf(["b", "a"]))).toEqual(["a", "b"]);
    expect(providersInCheck(null)).toEqual([]);
  });

  it("expects four tables, 65 columns, 24 named constraints and five indexes", () => {
    expect(EXPECTED).toEqual({ tables: 4, columns: 65, constraints: 24, indexes: 5 });
  });

  it("binds the IN lists as parameters (drizzle expands an array into an IN list)", async () => {
    const db = makeDb();
    const seen = [];
    const orig = db.execute;
    db.execute = (q) => {
      seen.push(q);
      return orig(q);
    };
    await up(db);
    const q = new PgDialect().sqlToQuery(seen.find((x) => textOf(x).includes("information_schema.columns")));
    expect(q.sql).toContain("table_name in ($1, $2, $3, $4)");
    expect(q.params).toEqual(TABLES);
  });
});

describe("0069 down", () => {
  it("refuses while db/schema.js declares one of the tables", async () => {
    expect(declaresIntegrationTables('export const externalIds = pgTable("external_ids", {})')).toBe(true);
    expect(declaresIntegrationTables("pgTable( 'campus_rooms', {})")).toBe(true);
    expect(declaresIntegrationTables('export const plans = pgTable("plans", {})')).toBe(false);
    const db = makeDb({ exists: true });
    await expect(down(db, { schemaSource: 'pgTable("integration_runs", {})' })).rejects.toThrow(/down REFUSED/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses while another table's foreign key references integration_connections", async () => {
    const db = makeDb({ exists: true, refs: [{ referencing_table: "later_stage_table", conname: "later_fk" }] });
    await expect(down(db, { schemaSource: "" })).rejects.toThrow(/later_stage_table\.later_fk/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("dumps rows without secret_ciphertext or preview, then drops all four tables", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0069-"));
    const db = makeDb({
      exists: true,
      rows: { integration_connections: [{ tenant_slug: "tum-sandbox", row: { id: 1, slug: "fx" } }] },
    });
    await down(db, { schemaSource: "", backupDir: dir });
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-0069-integrations-core\.json$/);
    const dump = JSON.parse(readFileSync(join(dir, files[0]), "utf8"));
    expect(dump.integrationConnections).toEqual([{ tenant_slug: "tum-sandbox", row: { id: 1, slug: "fx" } }]);
    const log = db.state.log.join("\n");
    expect(log).toContain("to_jsonb(c) - 'secret_ciphertext'");
    expect(log).toContain("to_jsonb(r) - 'preview'");
    expect(log).toContain("drop table if exists campus_rooms, external_ids, integration_runs, integration_connections");
    expect(db.state.exists).toBe(false);
  });

  it("writes no backup when every table is empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0069-"));
    const db = makeDb({ exists: true });
    await down(db, { schemaSource: "", backupDir: dir });
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it("is a no-op where the tables are already gone", async () => {
    await expect(down(makeDb({ exists: false }), { schemaSource: "" })).resolves.toBeUndefined();
  });
});
