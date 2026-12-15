// Migration 0072 (lti_platforms, lti_identities, lti_transactions): DDL shape,
// idempotency, post-check and the down-step's refusals. The database is a fake
// that records SQL text; the migration is never run against a real database here.

import { getTableConfig } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ltiIdentities, ltiPlatforms, ltiTransactions } from "../db/schema.js";
import { CONSTRAINTS, declaresLtiTables, down, EXPECTED, INDEXES, up } from "./migrations/0072-lti.js";

function textOf(q) {
  return (q.queryChunks ?? []).map((c) => (Array.isArray(c.value) ? c.value.join("") : "")).join(" ");
}

function makeDb({ exists = false, identities = 0 } = {}) {
  const state = { exists, log: [] };
  const run = async (q) => {
    const text = textOf(q).replace(/\s+/g, " ").trim();
    state.log.push(text);
    if (text.includes("current_database")) return { rows: [{ current_database: "test" }] };
    if (text.startsWith("select to_regclass")) {
      const v = (name) => (state.exists ? name : null);
      return {
        rows: [{ platforms: v("lti_platforms"), identities: v("lti_identities"), transactions: v("lti_transactions") }],
      };
    }
    if (text.includes("from pg_constraint"))
      return { rows: state.exists ? CONSTRAINTS.map((conname) => ({ conname })) : [] };
    if (text.includes("from pg_indexes"))
      return { rows: state.exists ? INDEXES.map((indexname) => ({ indexname })) : [] };
    if (text.includes("count(*)::int as n from lti_identities")) return { rows: [{ n: identities }] };
    if (text.includes("count(*)::int as n from")) return { rows: [{ n: 0 }] };
    if (text.includes("from lti_platforms p join tenants t")) return { rows: [{ slug: "tum-moodle", tenant: "tum" }] };
    return { rows: [] };
  };
  return {
    state,
    execute: (q) => {
      const text = textOf(q);
      if (/create table if not exists lti_transactions/.test(text)) state.exists = true;
      if (/drop table if exists lti_transactions, lti_identities, lti_platforms/.test(text)) state.exists = false;
      return run(q);
    },
    batch: vi.fn(async (statements) => Promise.all(statements)),
  };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("0072 up", () => {
  it("prints current_database first, then creates the spec DDL in one batch opened by lock_timeout", async () => {
    const db = makeDb();
    await up(db);
    expect(db.state.log[0]).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(db.state.log[1]).toContain("set local lock_timeout = '5s'");
    const ddl = db.state.log.join("\n");
    for (const t of ["lti_platforms", "lti_identities", "lti_transactions"]) {
      expect(ddl).toContain(`create table if not exists ${t}`);
    }
    // Composite FKs make a cross-tenant platform reference unrepresentable.
    expect(ddl).toContain(
      "constraint lti_identities_platform_fk foreign key (platform_id, tenant_id) references lti_platforms (id, tenant_id) on delete no action"
    );
    expect(ddl).toContain(
      "constraint lti_transactions_platform_fk foreign key (platform_id, tenant_id) references lti_platforms (id, tenant_id) on delete cascade"
    );
    expect(ddl).toContain("constraint lti_platforms_issuer_client_unique unique (issuer, client_id)");
    expect(ddl).toContain("constraint lti_platforms_id_tenant_unique unique (id, tenant_id)");
    expect(ddl).toContain("constraint lti_identities_platform_subject_unique unique (platform_id, subject_hash)");
    expect(ddl).toContain("constraint lti_identities_user_platform_unique unique (user_id, platform_id)");
    expect(ddl).toContain("check (kind in ('login','handoff','pending','deeplink'))");
    // How a link was made decides whether each launch re-checks the account's roles.
    expect(ddl).toContain("linked_via varchar(8) not null default 'email'");
    expect(ddl).toContain("constraint lti_identities_linked_via_check check (linked_via in ('email','signin'))");
    expect(ddl).toContain("issuer like 'https://%' and auth_login_url like 'https://%'");
    expect(ddl).not.toMatch(/timestamp(?!tz)\b/);
    // The pending binding is a 64-hex HMAC, and an earlier run's table gains it idempotently.
    expect(ddl).toContain(
      "pending_email_hash varchar(64) constraint lti_transactions_pending_email_hash_check check (pending_email_hash ~ '^[0-9a-f]{64}$')"
    );
    expect(ddl).toContain("alter table lti_transactions add column if not exists pending_email_hash varchar(64)");
    // The one key version both pending hashes were made with.
    expect(ddl).toContain(
      "pending_key_version smallint constraint lti_transactions_pending_key_version_check check (pending_key_version >= 1)"
    );
    expect(ddl).toContain(
      "alter table lti_transactions add column if not exists pending_key_version smallint constraint lti_transactions_pending_key_version_check check (pending_key_version >= 1)"
    );
    // The subject's hash under every configured version (cross-version duplicate check).
    expect(ddl).toContain(
      "pending_subject_hashes jsonb constraint lti_transactions_pending_subject_hashes_check check (pending_subject_hashes is null or jsonb_typeof(pending_subject_hashes) = 'array')"
    );
    expect(ddl).toContain(
      "alter table lti_transactions add column if not exists pending_subject_hashes jsonb constraint lti_transactions_pending_subject_hashes_check check (pending_subject_hashes is null or jsonb_typeof(pending_subject_hashes) = 'array')"
    );
    // No raw subject, email, nonce or state column.
    expect(ddl).not.toMatch(/\b(email|sub|nonce|state)\s+(text|varchar)/);
  });

  it("is idempotent: every create is if-not-exists, and a second run passes the post-check", async () => {
    const db = makeDb();
    await up(db);
    await up(db);
    const creates = db.state.log.filter((t) => /^create /.test(t));
    expect(creates.length).toBe(10); // 3 tables + 2 indexes, twice
    for (const t of creates) expect(t).toMatch(/if not exists/);
    const alters = db.state.log.filter((x) => /^alter /.test(x));
    expect(alters.length).toBe(6); // pending_email_hash, pending_key_version, pending_subject_hashes — twice
    for (const t of alters) expect(t).toMatch(/add column if not exists/);
  });

  it("throws when the post-check does not find the objects", async () => {
    const db = makeDb();
    const orig = db.execute;
    db.execute = (q) =>
      /create table if not exists lti_transactions/.test(textOf(q)) ? Promise.resolve({ rows: [] }) : orig(q);
    await expect(up(db)).rejects.toThrow(/validation FAILED/);
  });

  it("expects three tables, every named constraint and two indexes", () => {
    expect(EXPECTED).toEqual({ tables: 3, constraints: 20, indexes: 2 });
  });
});

describe("0072 down", () => {
  it("detects a declaration in db/schema.js and refuses before dropping", async () => {
    expect(declaresLtiTables('export const ltiPlatforms = pgTable("lti_platforms", {})')).toBe(true);
    expect(declaresLtiTables('pgTable( "lti_transactions", {})')).toBe(true);
    expect(declaresLtiTables('export const ssoProviders = pgTable("sso_providers", {})')).toBe(false);
    const db = makeDb({ exists: true });
    await expect(down(db, { schemaSource: "export const ltiIdentities = 1" })).rejects.toThrow(/still declares/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("the real db/schema.js declares the tables, so --down refuses until the declaring commit is reverted", async () => {
    const { readFileSync } = await import("node:fs");
    expect(declaresLtiTables(readFileSync(new URL("../db/schema.js", import.meta.url), "utf8"))).toBe(true);
  });

  it("refuses while lti_identities has rows, unless --confirm-drop-identities", async () => {
    const db = makeDb({ exists: true, identities: 2 });
    await expect(down(db, { schemaSource: "" })).rejects.toThrow(/lti_identities holds 2 row\(s\)/);
    expect(db.batch).not.toHaveBeenCalled();
    await down(db, { schemaSource: "", confirmDropIdentities: true });
    expect(db.state.exists).toBe(false);
  });

  it("prints the database and row counts, dumps the platforms, drops all three tables in one batch, post-checks empty", async () => {
    const db = makeDb({ exists: true });
    await down(db, { schemaSource: "" });
    expect(db.state.log[0]).toContain("current_database");
    expect(db.state.log.some((t) => t.includes("count(*)::int as n from lti_identities"))).toBe(true);
    expect(db.state.log.some((t) => t.includes("from lti_platforms p join tenants t"))).toBe(true);
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(db.state.exists).toBe(false);
  });

  it("is a no-op on a database where the tables are already gone", async () => {
    const db = makeDb({ exists: false });
    await expect(down(db, { schemaSource: "" })).resolves.toBeUndefined();
  });
});

describe("db/schema.js declares the migration's constraint names", () => {
  it("every FK, unique, check and index name in the three tables is one the up-step creates", () => {
    const constraints = [];
    const indexes = [];
    for (const table of [ltiPlatforms, ltiIdentities, ltiTransactions]) {
      const cfg = getTableConfig(table);
      constraints.push(...cfg.foreignKeys.map((fk) => fk.getName()));
      constraints.push(...cfg.uniqueConstraints.map((u) => u.name));
      constraints.push(...cfg.checks.map((c) => c.name));
      indexes.push(...cfg.indexes.map((i) => i.config.name));
    }
    // Single-column FKs included: Postgres names them <table>_<column>_fkey, not drizzle's .references() default.
    expect([...constraints].sort()).toEqual([...CONSTRAINTS].sort());
    expect([...indexes].sort()).toEqual([...INDEXES].sort());
  });
});
