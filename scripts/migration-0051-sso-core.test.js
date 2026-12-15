// Migration 0051 (sso_providers, sso_identities, sso_transactions): DDL shape,
// idempotency, post-check and the down-step's refusals. The database is a fake
// that records SQL text; the migration is never run against a real database here.

import { getTableConfig } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ssoIdentities, ssoProviders, ssoTransactions } from "../db/schema.js";
import { CONSTRAINTS, declaresSsoTables, down, EXPECTED, INDEXES, up } from "./migrations/0051-sso-core.js";

function textOf(q) {
  return (q.queryChunks ?? []).map((c) => (Array.isArray(c.value) ? c.value.join("") : "")).join(" ");
}

function makeDb({ exists = false, identities = 0 } = {}) {
  const state = { exists, log: [], batches: [] };
  const run = async (q) => {
    const text = textOf(q).replace(/\s+/g, " ").trim();
    state.log.push(text);
    if (text.includes("current_database")) return { rows: [{ current_database: "test" }] };
    if (text.startsWith("select to_regclass")) {
      const v = (name) => (state.exists ? name : null);
      return {
        rows: [{ providers: v("sso_providers"), identities: v("sso_identities"), transactions: v("sso_transactions") }],
      };
    }
    if (text.includes("from pg_constraint"))
      return { rows: state.exists ? CONSTRAINTS.map((conname) => ({ conname })) : [] };
    if (text.includes("from pg_indexes"))
      return { rows: state.exists ? INDEXES.map((indexname) => ({ indexname })) : [] };
    if (text.includes("count(*)::int as n from sso_identities")) return { rows: [{ n: identities }] };
    if (text.includes("count(*)::int as n from")) return { rows: [{ n: 0 }] };
    return { rows: [] };
  };
  return {
    state,
    execute: (q) => {
      const text = textOf(q);
      if (/create table if not exists sso_transactions/.test(text)) state.exists = true;
      if (/drop table if exists sso_transactions, sso_identities, sso_providers/.test(text)) state.exists = false;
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

describe("0051 up", () => {
  it("prints current_database first, then creates the spec DDL in one batch opened by lock_timeout", async () => {
    const db = makeDb();
    await up(db);
    expect(db.state.log[0]).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1);
    expect(db.state.log[1]).toContain("set local lock_timeout");
    const ddl = db.state.log.join("\n");
    for (const t of ["sso_providers", "sso_identities", "sso_transactions"]) {
      expect(ddl).toContain(`create table if not exists ${t}`);
    }
    // Composite FKs make a cross-tenant provider reference unrepresentable.
    expect(ddl).toContain(
      "constraint sso_identities_provider_fk foreign key (provider_id, tenant_id) references sso_providers (id, tenant_id) on delete no action"
    );
    expect(ddl).toContain(
      "constraint sso_transactions_provider_fk foreign key (provider_id, tenant_id) references sso_providers (id, tenant_id) on delete cascade"
    );
    expect(ddl).toContain("constraint sso_providers_id_tenant_unique unique (id, tenant_id)");
    expect(ddl).toContain("constraint sso_identities_provider_subject_unique unique (provider_id, subject_hash)");
    expect(ddl).toContain("constraint sso_identities_user_provider_unique unique (user_id, provider_id)");
    expect(ddl).toContain("status varchar(8) not null default 'off' check (status in ('off','live'))");
    expect(ddl).toContain("is_test_idp boolean not null default false");
    expect(ddl).toContain("check (kind in ('link_intent','login','handoff','pending_link'))");
    expect(ddl).toContain("granted_role varchar(16) check (granted_role in ('staff'))");
    // How the link was made; an unwritten value fails closed to 'email' (re-checked at every login).
    expect(ddl).toContain(
      "linked_via varchar(8) not null default 'email' constraint sso_identities_linked_via_check check (linked_via in ('created','email','signin'))"
    );
    // timestamptz everywhere, and no column for any secret value.
    expect(ddl).not.toMatch(/timestamp(?!tz)\b/);
    expect(ddl).toContain("oidc_secret_env varchar(64)");
    // A pending link is bound to the address the university sent — as an HMAC, never the address.
    expect(ddl).toContain(
      "pending_email_hash varchar(64) constraint sso_transactions_pending_email_hash_check check (pending_email_hash ~ '^[0-9a-f]{64}$')"
    );
    expect(ddl).not.toMatch(/pending_email\b(?!_)/);
    // The key version both pending hashes were made with (complete-link uses exactly it).
    expect(ddl).toContain(
      "pending_key_version smallint constraint sso_transactions_pending_key_version_check check (pending_key_version >= 1)"
    );
    // The subject's hash under every configured key version (cross-version duplicate check).
    expect(ddl).toContain(
      "pending_subject_hashes jsonb constraint sso_transactions_pending_subject_hashes_check check (pending_subject_hashes is null or jsonb_typeof(pending_subject_hashes) = 'array')"
    );
  });

  it("adds pending_email_hash to an sso_transactions table created by an earlier run of 0051 (idempotent)", async () => {
    const db = makeDb();
    await up(db);
    expect(db.state.log.join("\n")).toContain(
      "alter table sso_transactions add column if not exists pending_email_hash varchar(64) constraint sso_transactions_pending_email_hash_check"
    );
    expect(db.state.log.join("\n")).toContain(
      "alter table sso_transactions add column if not exists pending_key_version smallint constraint sso_transactions_pending_key_version_check"
    );
    expect(db.state.log.join("\n")).toContain(
      "alter table sso_transactions add column if not exists pending_subject_hashes jsonb constraint sso_transactions_pending_subject_hashes_check"
    );
  });

  it("is idempotent: every create is if-not-exists, and a second run passes the post-check", async () => {
    const db = makeDb();
    await up(db);
    await up(db);
    const creates = db.state.log.filter((t) => /^create /.test(t));
    expect(creates.length).toBe(12); // 3 tables + 3 indexes, twice
    for (const t of creates) expect(t).toMatch(/if not exists/);
  });

  it("throws when the post-check does not find the objects", async () => {
    const db = makeDb();
    const orig = db.execute;
    db.execute = (q) =>
      /create table if not exists sso_transactions/.test(textOf(q)) ? Promise.resolve({ rows: [] }) : orig(q);
    await expect(up(db)).rejects.toThrow(/validation FAILED/);
  });

  it("expects three tables, every named constraint and three indexes", () => {
    expect(EXPECTED).toEqual({ tables: 3, constraints: 24, indexes: 3 });
    expect(CONSTRAINTS).toContain("sso_transactions_pending_subject_hashes_check");
    expect(CONSTRAINTS).toContain("sso_transactions_pending_key_version_check");
    expect(CONSTRAINTS).toContain("sso_transactions_pending_email_hash_check");
    expect(CONSTRAINTS).toContain("sso_identities_linked_via_check");
  });
});

describe("0051 down", () => {
  it("detects a declaration in db/schema.js and refuses before dropping", async () => {
    expect(declaresSsoTables('export const ssoProviders = pgTable("sso_providers", {})')).toBe(true);
    expect(declaresSsoTables('pgTable( "sso_transactions", {})')).toBe(true);
    expect(declaresSsoTables('export const plans = pgTable("plans", {})')).toBe(false);
    const db = makeDb({ exists: true });
    await expect(down(db, { schemaSource: "export const ssoIdentities = 1" })).rejects.toThrow(/still declares/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses while sso_identities has rows, unless --confirm-drop-identities", async () => {
    const db = makeDb({ exists: true, identities: 2 });
    await expect(down(db, { schemaSource: "" })).rejects.toThrow(/sso_identities holds 2 row\(s\).*no personal key/);
    expect(db.batch).not.toHaveBeenCalled();
    await down(db, { schemaSource: "", confirmDropIdentities: true });
    expect(db.state.exists).toBe(false);
  });

  it("prints the database and row counts, drops all three tables in one batch, and post-checks empty", async () => {
    const db = makeDb({ exists: true });
    await down(db, { schemaSource: "" });
    expect(db.state.log[0]).toContain("current_database");
    expect(db.state.log.some((t) => t.includes("count(*)::int as n from sso_identities"))).toBe(true);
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
    for (const table of [ssoProviders, ssoIdentities, ssoTransactions]) {
      const cfg = getTableConfig(table);
      constraints.push(...cfg.foreignKeys.map((fk) => fk.getName()));
      constraints.push(...cfg.uniqueConstraints.map((u) => u.name));
      constraints.push(...cfg.checks.map((c) => c.name));
      indexes.push(...cfg.indexes.map((i) => i.config.name));
    }
    // Single-column FKs included: Postgres names them <table>_<column>_fkey.
    expect([...constraints].sort()).toEqual([...CONSTRAINTS].sort());
    expect([...indexes].sort()).toEqual([...INDEXES].sort());
  });
});
