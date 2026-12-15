#!/usr/bin/env node
// University login (SSO) core — three NEW tables
// (docs/plans/2026-10-04-university-login-spec.md §7, stage S1).
//
//   sso_providers     one row per university login, per tenant; status 'off' | 'live'
//   sso_identities    "university login X is Vetta user Y" (subject as an HMAC, never raw)
//   sso_transactions  single-use, short-lived state for login / hand-off / link / pending
//
// No existing table gains a column and no enum changes, so this does not wait
// for H1.3. The same PR declares the three tables in db/schema.js and the SSO
// router reads them, so this migration MUST run on production (and
// `node scripts/schema-drift.mjs` exit 0) BEFORE that PR merges. With no
// provider row, every SSO endpoint answers 404 — running it early is inert.
//
// TENANT SCOPING: every table carries tenant_id. Identities and transactions
// reference sso_providers through the composite (provider_id, tenant_id) FK
// (target: sso_providers_id_tenant_unique), so a row pointing at another
// tenant's provider is unrepresentable. The up-step writes no rows.
//
// sso_identities.linked_via records how the link was made: 'created' (the
// account was made by this login), 'signin' (the Vetta account was proven by an
// interactive sign-in: link intent or complete-link) or 'email' (auto-linked on
// the IdP-asserted address). Only 'email' links are re-checked at every login
// and redeem (staff/admin/owner → one sign-in confirms). The default is 'email'
// so a row written without it fails closed into that re-check.
//
// ON DELETE NO ACTION on sso_identities -> sso_providers: deleting a provider
// alone fails while identities exist, but a tenant delete still cascades (NO
// ACTION is checked at the end of the statement; RESTRICT would fire mid-cascade).
//
// Nothing secret is stored: subject_hash is HMAC-SHA256 under SSO_SUBJECT_KEY_V<n>
// (the env var, never the value), oidc_secret_env holds an env var NAME.
// sso_transactions.pending_email_hash (amended 2026-10-20, before 0051 ever ran
// on production) binds a pending link to the address the university sent, as
// an HMAC under the same key — never the address (register CTL-35). The
// pending_key_version (amended the same day, also before any run) records the
// SSO_SUBJECT_KEY_V<n> both pending hashes were made with, so complete-link
// compares and writes under exactly that version. The two
// `alter table … add column if not exists` statements after the create add
// these columns to a table an earlier run of this file created on a preview or
// local database. pending_subject_hashes (amended again, still before any run)
// holds the subject's hash under every configured key version, so complete-link
// can refuse a subject linked meanwhile under another version; it gets the same
// idempotent add-column.
//
// TRANSACTION: db.batch() wraps the array in one BEGIN/COMMIT on Neon's HTTP
// transaction endpoint (precedent: 0019, 0040, 0041, 0042). Every statement is
// if-not-exists, so a second run is a no-op. The batch opens with
// `set local lock_timeout = '5s'`: the FKs to tenants and users take brief
// locks, and failing fast beats queueing reads behind a long transaction.
//
// DOWN-STEP (--down):
//   1. prints current_database() and the row count of each table;
//   2. REFUSES while db/schema.js (read from disk) still declares any of the
//      three tables — dropping a declared table 500s whatever reads it. Revert
//      the declaring commit and deploy first;
//   3. REFUSES while sso_identities has rows unless --confirm-drop-identities is
//      passed: accounts created through SSO in pseudonymous mode have no
//      personal key, so after the drop they can never sign in again;
//   4. drops the three tables in one batch (indexes and constraints go with them);
//   5. runs the validation query again (expect nothing).
// Vercel rollback reverts code, not schema. The guard reads db/schema.js
// relative to the working directory, so run --down from an up-to-date main
// checkout (the code production runs).
//
// Usage (up):   node scripts/migrations/0051-sso-core.js
// Usage (down): node scripts/migrations/0051-sso-core.js --down [--confirm-drop-identities]

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0051]";
const SCHEMA_PATH = resolve("db/schema.js");

export const TABLES = ["sso_providers", "sso_identities", "sso_transactions"];

// Every named or auto-named constraint the up-step creates (pg names inline
// column CHECKs `<table>_<column>_check` and inline FKs `<table>_<column>_fkey`).
export const CONSTRAINTS = [
  "sso_identities_granted_role_check",
  "sso_identities_linked_via_check",
  "sso_identities_provider_fk",
  "sso_identities_provider_subject_unique",
  "sso_identities_tenant_id_fkey",
  "sso_identities_user_id_fkey",
  "sso_identities_user_provider_unique",
  "sso_providers_id_tenant_unique",
  "sso_providers_identity_mode_check",
  "sso_providers_protocol_check",
  "sso_providers_signature_mode_check",
  "sso_providers_status_check",
  "sso_providers_subject_source_check",
  "sso_providers_tenant_id_fkey",
  "sso_providers_tenant_idp_unique",
  "sso_providers_tenant_slug_unique",
  "sso_transactions_kind_check",
  "sso_transactions_link_user_id_fkey",
  "sso_transactions_pending_email_hash_check",
  "sso_transactions_pending_key_version_check",
  "sso_transactions_pending_subject_hashes_check",
  "sso_transactions_provider_fk",
  "sso_transactions_tenant_id_fkey",
  "sso_transactions_user_id_fkey",
];

export const INDEXES = ["sso_identities_tenant_idx", "sso_identities_user_idx", "sso_transactions_expires_idx"];

export const EXPECTED = { tables: 3, constraints: CONSTRAINTS.length, indexes: INDEXES.length };

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

async function validation(db, tag, expectation) {
  const tables = await db.execute(sql`
    select to_regclass('public.sso_providers') as providers,
           to_regclass('public.sso_identities') as identities,
           to_regclass('public.sso_transactions') as transactions
  `);
  const constraints = await db.execute(sql`
    select conname from pg_constraint
    where conname in (${sql.join(
      CONSTRAINTS.map((c) => sql`${c}`),
      sql`, `
    )})
    order by 1
  `);
  const indexes = await db.execute(sql`
    select indexname from pg_indexes
    where schemaname = 'public' and indexname in (${sql.join(
      INDEXES.map((i) => sql`${i}`),
      sql`, `
    )})
    order by 1
  `);
  const row = tables.rows[0] ?? {};
  const result = {
    tables: [row.providers, row.identities, row.transactions].filter((r) => r != null),
    constraints: constraints.rows.map((r) => r.conname),
    indexes: indexes.rows.map((r) => r.indexname),
  };
  console.log(`${TAG}${tag} post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(result, null, 2));
  return { tables: result.tables.length, constraints: result.constraints.length, indexes: result.indexes.length };
}

export async function up(db = getDb()) {
  await printDatabase(db, "");
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`
      create table if not exists sso_providers (
        id                    serial       primary key,
        tenant_id             integer      not null references tenants(id) on delete cascade,
        slug                  varchar(64)  not null,
        protocol              varchar(8)   not null check (protocol in ('saml','oidc')),
        status                varchar(8)   not null default 'off' check (status in ('off','live')),
        is_test_idp           boolean      not null default false,
        display_name          jsonb        not null default '{}'::jsonb,
        idp_entity_id         text         not null,
        sp_key                varchar(32)  not null,
        metadata_url          text,
        idp_metadata          jsonb        not null default '{}'::jsonb,
        metadata_valid_until  timestamptz,
        metadata_fetched_at   timestamptz,
        subject_source        varchar(24)  not null check (subject_source in
                                ('pairwise-id','subject-id','persistent-nameid','eptid','eppn','oidc-sub')),
        identity_mode         varchar(16)  not null check (identity_mode in ('email','pseudonymous')),
        allowed_email_domains jsonb        not null default '[]'::jsonb,
        link_by_email         boolean      not null default false,
        staff_rule            jsonb        not null default '{}'::jsonb,
        signature_mode        varchar(10)  not null default 'response'
                                check (signature_mode in ('response','assertion','both')),
        oidc_secret_env       varchar(64),
        created_at            timestamptz  not null default now(),
        updated_at            timestamptz  not null default now(),
        constraint sso_providers_tenant_slug_unique unique (tenant_id, slug),
        constraint sso_providers_tenant_idp_unique  unique (tenant_id, idp_entity_id),
        constraint sso_providers_id_tenant_unique   unique (id, tenant_id)
      )
    `),
    db.execute(sql`
      create table if not exists sso_identities (
        id                   serial      primary key,
        tenant_id            integer     not null references tenants(id) on delete cascade,
        provider_id          integer     not null,
        user_id              uuid        not null references users(id) on delete cascade,
        subject_hash         varchar(64) not null,
        subject_key_version  smallint    not null default 1,
        affiliations         jsonb       not null default '[]'::jsonb,
        granted_role         varchar(16) check (granted_role in ('staff')),
        linked_via           varchar(8)  not null default 'email'
                               constraint sso_identities_linked_via_check
                               check (linked_via in ('created','email','signin')),
        created_at           timestamptz not null default now(),
        last_login_at        timestamptz,
        constraint sso_identities_provider_fk foreign key (provider_id, tenant_id)
          references sso_providers (id, tenant_id) on delete no action,
        constraint sso_identities_provider_subject_unique unique (provider_id, subject_hash),
        constraint sso_identities_user_provider_unique    unique (user_id, provider_id)
      )
    `),
    db.execute(sql`create index if not exists sso_identities_tenant_idx on sso_identities (tenant_id)`),
    db.execute(sql`create index if not exists sso_identities_user_idx on sso_identities (user_id)`),
    db.execute(sql`
      create table if not exists sso_transactions (
        state_hash            varchar(64) primary key,
        kind                  varchar(12) not null check (kind in ('link_intent','login','handoff','pending_link')),
        tenant_id             integer     not null references tenants(id) on delete cascade,
        provider_id           integer     not null,
        request_id            varchar(128),
        oidc_verifier         varchar(128),
        link_user_id          uuid        references users(id) on delete cascade,
        user_id               uuid        references users(id) on delete cascade,
        pending_subject_hash  varchar(64),
        pending_affiliations  jsonb,
        pending_email_taken   boolean,
        pending_email_hash    varchar(64) constraint sso_transactions_pending_email_hash_check
                                check (pending_email_hash ~ '^[0-9a-f]{64}$'),
        pending_key_version   smallint constraint sso_transactions_pending_key_version_check
                                check (pending_key_version >= 1),
        pending_subject_hashes jsonb constraint sso_transactions_pending_subject_hashes_check
                                check (pending_subject_hashes is null or jsonb_typeof(pending_subject_hashes) = 'array'),
        return_to             varchar(512),
        created_at            timestamptz not null default now(),
        expires_at            timestamptz not null,
        consumed_at           timestamptz,
        constraint sso_transactions_provider_fk foreign key (provider_id, tenant_id)
          references sso_providers (id, tenant_id) on delete cascade
      )
    `),
    db.execute(sql`create index if not exists sso_transactions_expires_idx on sso_transactions (expires_at)`),
    db.execute(sql`
      alter table sso_transactions add column if not exists pending_email_hash varchar(64)
        constraint sso_transactions_pending_email_hash_check check (pending_email_hash ~ '^[0-9a-f]{64}$')
    `),
    db.execute(sql`
      alter table sso_transactions add column if not exists pending_key_version smallint
        constraint sso_transactions_pending_key_version_check check (pending_key_version >= 1)
    `),
    db.execute(sql`
      alter table sso_transactions add column if not exists pending_subject_hashes jsonb
        constraint sso_transactions_pending_subject_hashes_check
        check (pending_subject_hashes is null or jsonb_typeof(pending_subject_hashes) = 'array')
    `),
  ]);
  console.log(`${TAG} applied (or already present)`);
  const got = await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
}

const DECLARATIONS = [
  /\bssoProviders\b/,
  /\bssoIdentities\b/,
  /\bssoTransactions\b/,
  /pgTable\(\s*["']sso_(providers|identities|transactions)["']/,
];

// True while db/schema.js still declares any of the three tables.
export function declaresSsoTables(schemaSource) {
  return DECLARATIONS.some((re) => re.test(schemaSource));
}

async function rowCounts(db) {
  const reg = await db.execute(sql`
    select to_regclass('public.sso_providers') as providers,
           to_regclass('public.sso_identities') as identities,
           to_regclass('public.sso_transactions') as transactions
  `);
  const r = reg.rows[0] ?? {};
  const counts = { sso_providers: null, sso_identities: null, sso_transactions: null };
  if (r.providers != null) {
    counts.sso_providers = Number((await db.execute(sql`select count(*)::int as n from sso_providers`)).rows[0].n);
  }
  if (r.identities != null) {
    counts.sso_identities = Number((await db.execute(sql`select count(*)::int as n from sso_identities`)).rows[0].n);
  }
  if (r.transactions != null) {
    counts.sso_transactions = Number(
      (await db.execute(sql`select count(*)::int as n from sso_transactions`)).rows[0].n
    );
  }
  return counts;
}

export async function down(db = getDb(), { schemaSource, confirmDropIdentities = false } = {}) {
  await printDatabase(db, " down");
  const counts = await rowCounts(db);
  console.log(`${TAG} down: row counts (null = table absent):`, JSON.stringify(counts));

  const source = schemaSource ?? readFileSync(SCHEMA_PATH, "utf8");
  if (declaresSsoTables(source)) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares the SSO tables. ` +
        "Revert the declaring commit, deploy, then re-run --down."
    );
  }
  if ((counts.sso_identities ?? 0) > 0 && !confirmDropIdentities) {
    throw new Error(
      `${TAG} down REFUSED: sso_identities holds ${counts.sso_identities} row(s). Every university-login link ` +
        "would be lost, and ID accounts created through SSO (pseudonymous mode) have no personal key, so they " +
        "could never sign in again. Re-run with --confirm-drop-identities only if that is intended."
    );
  }

  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`drop table if exists sso_transactions, sso_identities, sso_providers`),
  ]);
  console.log(`${TAG} down: dropped sso_transactions, sso_identities, sso_providers (if they existed)`);
  const got = await validation(db, " down", "should be empty");
  if (Object.values(got).some((n) => n > 0)) {
    throw new Error(`${TAG} down validation FAILED — objects remain: ${JSON.stringify(got)}`);
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const run = process.argv.includes("--down")
    ? () => down(undefined, { confirmDropIdentities: process.argv.includes("--confirm-drop-identities") })
    : () => up();
  run()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
