// Migration 0070 (personal calendar): DDL shape, idempotency, post-check and the
// down-step's refusals. The database is a fake that records the rendered SQL;
// the migration is never run against a real database here.

import { getTableName } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema.js";
import {
  declaresPersonalCalendarTables,
  down,
  EXPECTED,
  LAST_ERROR_CODES,
  up,
} from "./migrations/0070-personal-calendar.js";

const dialect = new PgDialect();
const render = (q) => dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim();

function makeDb({ exists = false, sources = 0 } = {}) {
  const state = { exists, log: [] };
  const run = async (text) => {
    state.log.push(text);
    if (text.includes("current_database")) return { rows: [{ current_database: "test" }] };
    if (text.startsWith("select to_regclass")) return { rows: [{ reg: state.exists ? "x" : null }] };
    if (text.startsWith("select count(*)")) return { rows: [{ n: text.includes("sources") ? sources : 0 }] };
    const many = (n) => (state.exists ? Array.from({ length: n }, (_, i) => ({ x: i })) : []);
    if (text.includes("from information_schema.columns")) return { rows: many(EXPECTED.columns) };
    if (text.includes("from pg_constraint")) return { rows: many(EXPECTED.constraints) };
    if (text.includes("from pg_indexes")) return { rows: many(EXPECTED.indexes) };
    return { rows: [] };
  };
  return {
    state,
    execute: (q) => {
      const text = render(q);
      if (text.startsWith("create table if not exists personal_calendar_events")) state.exists = true;
      if (text.startsWith("drop table if exists personal_calendar_events")) state.exists = false;
      return run(text);
    },
    batch: vi.fn(async (statements) => Promise.all(statements)),
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("0070 up", () => {
  it("prints current_database first, then one batch opening with lock_timeout", async () => {
    const db = makeDb();
    await up(db);
    expect(db.state.log[0]).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(db.state.log[1]).toBe("set local lock_timeout = '5s'");
    const ddl = db.state.log.join("\n");
    expect(ddl).toContain("create table if not exists personal_calendar_sources");
    expect(ddl).toContain("create table if not exists personal_calendar_events");
    // Personal data: erased with the user (delete-account) and with the tenant.
    expect(ddl.match(/user_id uuid not null references users\(id\) on delete cascade/g)).toHaveLength(2);
    expect(ddl.match(/tenant_id integer not null references tenants\(id\) on delete cascade/g)).toHaveLength(2);
    // An event's source is bound to the event's own tenant and user (composite FK).
    expect(ddl).toContain("constraint personal_calendar_sources_owner_unique unique (id, tenant_id, user_id)");
    expect(ddl).toContain(
      "constraint personal_calendar_events_source_owner_fk foreign key (source_id, tenant_id, user_id) references personal_calendar_sources (id, tenant_id, user_id) on delete cascade"
    );
    expect(ddl).not.toContain("references personal_calendar_sources(id)");
    expect(ddl).toContain("constraint personal_calendar_sources_user_tenant_unique unique (user_id, tenant_id)");
    expect(ddl).toContain("constraint personal_calendar_events_uid_unique unique (source_id, uid_hash)");
    for (const code of LAST_ERROR_CODES) expect(ddl).toContain(`'${code}'`);
    // Review change: no connection_id, no reference to integration_connections.
    expect(ddl).not.toContain("connection_id");
    expect(ddl).not.toContain("integration_connections");
  });

  it("is idempotent: every create is if-not-exists and a second run passes the post-check", async () => {
    const db = makeDb();
    await up(db);
    await up(db);
    const creates = db.state.log.filter((t) => /^create /.test(t));
    expect(creates.length).toBe(8); // 4 per run
    for (const t of creates) expect(t).toMatch(/if not exists/);
  });

  it("throws when the post-check does not find the objects", async () => {
    const db = makeDb();
    const orig = db.execute;
    db.execute = (q) =>
      render(q).startsWith("create table if not exists personal_calendar_events")
        ? Promise.resolve({ rows: [] })
        : orig(q);
    await expect(up(db)).rejects.toThrow(/validation FAILED/);
  });

  it("expects two tables, 30 columns, 13 named constraints and two indexes", () => {
    expect(EXPECTED).toEqual({ tables: 2, columns: 30, constraints: 13, indexes: 2 });
  });
});

describe("db/schema.js mirrors 0070's ownership constraints", () => {
  it("declares the composite source FK and its unique target, and no single-column source FK", () => {
    const events = getTableConfig(schema.personalCalendarEvents);
    const fks = events.foreignKeys.map((fk) => {
      const r = fk.reference();
      return {
        name: fk.getName(),
        columns: r.columns.map((c) => c.name),
        target: getTableName(r.foreignTable),
        foreignColumns: r.foreignColumns.map((c) => c.name),
        onDelete: fk.onDelete,
      };
    });
    expect(fks).toContainEqual({
      name: "personal_calendar_events_source_owner_fk",
      columns: ["source_id", "tenant_id", "user_id"],
      target: "personal_calendar_sources",
      foreignColumns: ["id", "tenant_id", "user_id"],
      onDelete: "cascade",
    });
    expect(fks.filter((fk) => fk.target === "personal_calendar_sources")).toHaveLength(1);
    const sources = getTableConfig(schema.personalCalendarSources);
    // 0070's personal_calendar_sources_tenant_idx, so schema and DB agree on every index.
    expect(sources.indexes.map((i) => [i.config.name, i.config.columns.map((c) => c.name)])).toContainEqual([
      "personal_calendar_sources_tenant_idx",
      ["tenant_id"],
    ]);
    expect(sources.uniqueConstraints.map((u) => [u.name, u.columns.map((c) => c.name)])).toContainEqual([
      "personal_calendar_sources_owner_unique",
      ["id", "tenant_id", "user_id"],
    ]);
  });
});

describe("0070 down", () => {
  it("refuses while db/schema.js declares one of the tables", async () => {
    expect(declaresPersonalCalendarTables('pgTable("personal_calendar_events", {})')).toBe(true);
    expect(declaresPersonalCalendarTables('pgTable("plans", {})')).toBe(false);
    const db = makeDb({ exists: true });
    await expect(down(db, { schemaSource: 'pgTable( "personal_calendar_sources", {})' })).rejects.toThrow(
      /down REFUSED/
    );
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses while students have a connected calendar, unless confirmed", async () => {
    const db = makeDb({ exists: true, sources: 3 });
    await expect(down(db, { schemaSource: "" })).rejects.toThrow(/--confirm-drop-personal/);
    expect(db.batch).not.toHaveBeenCalled();
    await down(db, { schemaSource: "", confirmDropPersonal: true });
    expect(db.state.log.join("\n")).toContain(
      "drop table if exists personal_calendar_events, personal_calendar_sources"
    );
    expect(db.state.exists).toBe(false);
  });

  it("never dumps a row (no select of the URL ciphertext or the events)", async () => {
    const db = makeDb({ exists: true });
    await down(db, { schemaSource: "" });
    const log = db.state.log.join("\n");
    expect(log).not.toMatch(/url_ciphertext|select \* from|to_jsonb/);
  });

  it("is a no-op where the tables are already gone", async () => {
    await expect(down(makeDb({ exists: false }), { schemaSource: "" })).resolves.toBeUndefined();
  });
});
