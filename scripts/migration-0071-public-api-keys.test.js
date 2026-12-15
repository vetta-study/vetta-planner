// Migration 0071 (public API keys): DDL shape, idempotency, post-check and the
// down-step's refusal and hash-free backup. The database is a fake that records
// SQL text; the migration is never run against a real database here.

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { declaresApiKeyTables, down, EXPECTED, up } from "./migrations/0071-public-api-keys.js";

function textOf(q) {
  return (q.queryChunks ?? []).map((c) => (Array.isArray(c.value) ? c.value.join("") : "")).join(" ");
}

function makeDb({ exists = false, rows = {} } = {}) {
  const state = { exists, log: [] };
  const fill = (n, prefix, key) =>
    state.exists ? Array.from({ length: n }, (_, i) => ({ [key]: `${prefix}${i}` })) : [];
  const run = async (text) => {
    if (text.includes("current_database")) return { rows: [{ current_database: "test" }] };
    if (text.startsWith("select to_regclass")) return { rows: [{ reg: state.exists ? "x" : null }] };
    if (text.includes("from information_schema.columns")) return { rows: fill(EXPECTED.columns, "c", "column_name") };
    if (text.includes("from pg_constraint")) return { rows: fill(EXPECTED.constraints, "k", "conname") };
    if (text.includes("from pg_indexes")) return { rows: fill(EXPECTED.indexes, "i", "indexname") };
    for (const [key, list] of Object.entries(rows)) if (text.includes(`from ${key} `)) return { rows: list };
    return { rows: [] };
  };
  return {
    state,
    execute: (q) => {
      const text = textOf(q).replace(/\s+/g, " ").trim();
      state.log.push(text);
      if (/create table if not exists api_key_usage_daily/.test(text)) state.exists = true;
      if (/drop table if exists api_key_usage_daily/.test(text)) state.exists = false;
      return run(text);
    },
    batch: vi.fn(async (statements) => Promise.all(statements)),
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("0071 up", () => {
  it("prints current_database first, then one batch opening with lock_timeout", async () => {
    const db = makeDb();
    await up(db);
    expect(db.state.log[0]).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(db.state.log[1]).toContain("set local lock_timeout = '5s'");
    const ddl = db.state.log.join("\n");
    expect(ddl).toContain("create table if not exists api_keys");
    expect(ddl).toContain("create table if not exists api_key_usage_daily");
    expect(ddl).toContain("check (key_prefix ~ '^vk_(live|test)_[a-z2-7]{10}$')");
    expect(ddl).toContain('\'["catalogue:read","timetable:read","rooms:read","scheduling:read"]\'::jsonb');
    expect(ddl).toContain("foreign key (key_id, tenant_id) references api_keys (id, tenant_id) on delete cascade");
    expect(ddl).not.toMatch(/\bkey text\b|plaintext/);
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
      /create table if not exists api_key_usage_daily/.test(textOf(q)) ? Promise.resolve({ rows: [] }) : orig(q);
    await expect(up(db)).rejects.toThrow(/validation FAILED/);
  });

  it("expects two tables, 18 columns, 11 named constraints and two indexes", () => {
    expect(EXPECTED).toEqual({ tables: 2, columns: 18, constraints: 11, indexes: 2 });
  });
});

describe("0071 down", () => {
  it("refuses while db/schema.js declares one of the tables", async () => {
    expect(declaresApiKeyTables('export const apiKeys = pgTable("api_keys", {})')).toBe(true);
    expect(declaresApiKeyTables("pgTable( 'api_key_usage_daily', {})")).toBe(true);
    expect(declaresApiKeyTables('export const plans = pgTable("plans", {})')).toBe(false);
    const db = makeDb({ exists: true });
    await expect(down(db, { schemaSource: 'pgTable("api_keys", {})' })).rejects.toThrow(/down REFUSED/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses while api_keys has rows, unless --confirm-revoke-keys: nothing written, nothing dropped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0071-"));
    const key = { tenant_slug: "tum-sandbox", row: { id: 1, key_prefix: "vk_live_abcdefghij" } };
    const db = makeDb({ exists: true, rows: { api_keys: [key] } });
    await expect(down(db, { schemaSource: "", backupDir: dir })).rejects.toThrow(/--confirm-revoke-keys/);
    expect(db.batch).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(0);
    expect(db.state.exists).toBe(true);
  });

  it("does not ask for --confirm-revoke-keys when every key is revoked or expired", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0071-"));
    const revoked = { tenant_slug: "tum", row: { id: 1, revoked_at: "2026-10-01T00:00:00Z", expires_at: null } };
    const expired = { tenant_slug: "tum", row: { id: 2, revoked_at: null, expires_at: "2020-01-01T00:00:00Z" } };
    const db = makeDb({ exists: true, rows: { api_keys: [revoked, expired] } });
    await down(db, { schemaSource: "", backupDir: dir });
    expect(db.state.exists).toBe(false);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("re-checks for live keys inside the dropping transaction when not confirmed", async () => {
    const db = makeDb({ exists: true, rows: { api_keys: [] } });
    await down(db, { schemaSource: "", backupDir: mkdtempSync(join(tmpdir(), "mig0071-")) });
    const log = db.state.log.join("\n");
    expect(log).toContain("lock table api_keys, api_key_usage_daily in access exclusive mode");
    expect(log).toMatch(/select 1 \/ \(case when exists \(select 1 from api_keys where revoked_at is null/);
  });

  it("dumps keys without key_hash, then drops both tables", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0071-"));
    const key = { tenant_slug: "tum-sandbox", row: { id: 1, key_prefix: "vk_live_abcdefghij" } };
    const db = makeDb({ exists: true, rows: { api_keys: [key] } });
    await down(db, { schemaSource: "", backupDir: dir, confirmRevokeKeys: true });
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-0071-public-api-keys\.json$/);
    const dump = JSON.parse(readFileSync(join(dir, files[0]), "utf8"));
    expect(dump.apiKeys).toEqual([key]);
    const log = db.state.log.join("\n");
    expect(log).toContain("to_jsonb(k) - 'key_hash'");
    expect(log).toContain("drop table if exists api_key_usage_daily, api_keys");
    expect(db.state.exists).toBe(false);
  });

  it("writes no backup when both tables are empty, and is a no-op once they are gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0071-"));
    await down(makeDb({ exists: true }), { schemaSource: "", backupDir: dir });
    expect(readdirSync(dir)).toHaveLength(0);
    await expect(down(makeDb({ exists: false }), { schemaSource: "" })).resolves.toBeUndefined();
  });
});
