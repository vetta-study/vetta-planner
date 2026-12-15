#!/usr/bin/env node
// LTI 1.3 tool (integrations spec docs/integrations/03-spec.md §I5.2) — three NEW tables.
//
//   lti_platforms     one registered LMS (Moodle, Brightspace) per row, per tenant; status 'off' | 'live'
//   lti_identities    "platform user (HMAC of sub) is Vetta user Y"
//   lti_transactions  single-use, short-lived state: login / handoff / pending / deeplink
//
// lti_transactions.pending_email_hash (amended 2026-10-20, parity with 0051's
// CTL-35 amendment) binds a pending link to the address the launch's email
// claim named, as HMAC-SHA256 under LTI_SUBJECT_KEY_V<n> — never the address.
// pending_key_version (amended the same day, parity with 0051) records the
// LTI_SUBJECT_KEY_V<n> both pending hashes were made with, so complete-link
// compares and writes under exactly that version. The two
// `alter table … add column if not exists` statements after the create add
// these columns to a table an earlier run of this file created.
// pending_subject_hashes (amended again, parity with 0051) holds the subject's
// hash under every configured key version, so complete-link refuses a subject
// linked meanwhile under another version; it gets the same idempotent add-column.
//
// WHY NOT sso_* (login S1, migration 0051): the architecture review asked to
// fold identities and transactions into sso_identities / sso_transactions where
// the shapes allow. They do not: both carry a composite FK (provider_id,
// tenant_id) → sso_providers that an LTI platform row cannot satisfy, their kind
// / protocol CHECKs exclude LTI, sso_transactions has no nonce or deep-link
// columns, and an LTI platform is keyed globally by (issuer, client_id) while
// sso_providers is keyed per tenant. Folding would mean ALTERing #210's tables
// and teaching the SAML router to skip LTI rows — coupling two auth surfaces.
// The CODE is shared instead (api/_lib/sso/{transactions,clerkHandoff,subjectHash}.js).
//
// No existing table gains a column, so this does not wait for H1.3. The same
// PR declares the three tables in db/schema.js, so this migration MUST run on
// production (and `node scripts/schema-drift.mjs` exit 0) BEFORE that PR
// merges. With no platform row every LTI endpoint answers 404 — running it
// early is inert. Number 0072 (the spec said 0071; main took 0068, I1 0069,
// I3 0070, I4 0071); renumber at merge if a parallel PR takes it.
//
// TENANT SCOPING: every table carries tenant_id. Identities and transactions
// reference lti_platforms through the composite (platform_id, tenant_id) FK
// (target: lti_platforms_id_tenant_unique), so a row pointing at another
// tenant's platform is unrepresentable. (issuer, client_id) is unique across
// ALL tenants: a launch names them before we know the tenant. The up-step
// writes no rows. Nothing secret is stored: subject_hash is HMAC-SHA256 under
// LTI_SUBJECT_KEY_V<n>, the transaction values are stored as sha256 only.
//
// TRANSACTION: db.batch() = one BEGIN/COMMIT on Neon's HTTP transaction
// endpoint (precedent 0051), opened by `set local lock_timeout = '5s'`. Every
// statement is if-not-exists, so a second run is a no-op.
//
// DOWN-STEP (--down):
//   1. prints current_database() and the row count of each table;
//   2. REFUSES while db/schema.js (read from disk) still declares any of the
//      three tables — revert the declaring commit and deploy first;
//   3. REFUSES while lti_identities has rows unless --confirm-drop-identities
//      (every Moodle/Brightspace link would be lost; students re-link once);
//   4. dumps lti_platforms (no secrets in it) to stdout as JSON so a platform
//      can be re-registered with scripts/lti-platform.mjs;
//   5. drops the three tables in one batch, then re-runs the validation (expect nothing).
// Vercel rollback reverts code, not schema. Run --down from an up-to-date main checkout.
//
// Usage (up):   node scripts/migrations/0072-lti.js
// Usage (down): node scripts/migrations/0072-lti.js --down [--confirm-drop-identities]

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0072]";
const SCHEMA_PATH = resolve("db/schema.js");

export const TABLES = ["lti_platforms", "lti_identities", "lti_transactions"];

// Named constraints plus pg's auto-names for inline FKs (`<table>_<column>_fkey`).
export const CONSTRAINTS = [
  "lti_identities_linked_via_check",
  "lti_identities_platform_fk",
  "lti_identities_platform_subject_unique",
  "lti_identities_tenant_id_fkey",
  "lti_identities_user_id_fkey",
  "lti_identities_user_platform_unique",
  "lti_platforms_id_tenant_unique",
  "lti_platforms_issuer_client_unique",
  "lti_platforms_json_check",
  "lti_platforms_status_check",
  "lti_platforms_tenant_id_fkey",
  "lti_platforms_tenant_slug_unique",
  "lti_platforms_urls_https",
  "lti_transactions_kind_check",
  "lti_transactions_pending_email_hash_check",
  "lti_transactions_pending_key_version_check",
  "lti_transactions_pending_subject_hashes_check",
  "lti_transactions_platform_fk",
  "lti_transactions_tenant_id_fkey",
  "lti_transactions_user_id_fkey",
];

export const INDEXES = ["lti_identities_tenant_idx", "lti_transactions_expires_idx"];

export const EXPECTED = { tables: 3, constraints: CONSTRAINTS.length, indexes: INDEXES.length };

const PLATFORMS_DDL = sql`
  create table if not exists lti_platforms (
    id                    serial       primary key,
    tenant_id             integer      not null references tenants(id) on delete cascade,
    slug                  varchar(48)  not null,
    status                varchar(8)   not null default 'off',
    is_test               boolean      not null default false,
    display_name          jsonb        not null default '{}'::jsonb,
    issuer                text         not null,
    client_id             varchar(255) not null,
    deployment_ids        jsonb        not null default '[]'::jsonb,
    auth_login_url        text         not null,
    jwks_url              text         not null,
    token_url             text,
    frame_origins         jsonb        not null default '[]'::jsonb,
    allowed_email_domains jsonb        not null default '[]'::jsonb,
    link_by_email         boolean      not null default false,
    created_at            timestamptz  not null default now(),
    updated_at            timestamptz  not null default now(),
    constraint lti_platforms_status_check check (status in ('off','live')),
    constraint lti_platforms_urls_https check (issuer like 'https://%' and auth_login_url like 'https://%'
      and jwks_url like 'https://%' and (token_url is null or token_url like 'https://%')),
    constraint lti_platforms_json_check check (jsonb_typeof(deployment_ids) = 'array'
      and jsonb_typeof(frame_origins) = 'array' and jsonb_typeof(allowed_email_domains) = 'array'),
    constraint lti_platforms_tenant_slug_unique unique (tenant_id, slug),
    constraint lti_platforms_issuer_client_unique unique (issuer, client_id),
    constraint lti_platforms_id_tenant_unique unique (id, tenant_id)
  )
`;

// ON DELETE NO ACTION to the platform (checked at statement end, so a tenant
// delete still cascades) — deleting a platform alone fails while links exist.
// linked_via: 'email' = auto-linked on the platform's email claim (re-checked on
// every launch: any non-student membership refuses auto sign-in); 'signin' =
// the user proved the Vetta account by signing in. Default is the cautious one.
const IDENTITIES_DDL = sql`
  create table if not exists lti_identities (
    id                  serial      primary key,
    tenant_id           integer     not null references tenants(id) on delete cascade,
    platform_id         integer     not null,
    user_id             uuid        not null references users(id) on delete cascade,
    subject_hash        varchar(64) not null,
    subject_key_version smallint    not null default 1,
    linked_via          varchar(8)  not null default 'email',
    created_at          timestamptz not null default now(),
    last_launch_at      timestamptz,
    constraint lti_identities_linked_via_check check (linked_via in ('email','signin')),
    constraint lti_identities_platform_fk foreign key (platform_id, tenant_id)
      references lti_platforms (id, tenant_id) on delete no action,
    constraint lti_identities_platform_subject_unique unique (platform_id, subject_hash),
    constraint lti_identities_user_platform_unique unique (user_id, platform_id)
  )
`;

const TRANSACTIONS_DDL = sql`
  create table if not exists lti_transactions (
    state_hash           varchar(64)  primary key,
    kind                 varchar(12)  not null,
    tenant_id            integer      not null references tenants(id) on delete cascade,
    platform_id          integer      not null,
    nonce_hash           varchar(64),
    user_id              uuid         references users(id) on delete cascade,
    pending_subject_hash varchar(64),
    pending_email_hash   varchar(64)  constraint lti_transactions_pending_email_hash_check
                           check (pending_email_hash ~ '^[0-9a-f]{64}$'),
    pending_key_version  smallint     constraint lti_transactions_pending_key_version_check
                           check (pending_key_version >= 1),
    pending_subject_hashes jsonb      constraint lti_transactions_pending_subject_hashes_check
                           check (pending_subject_hashes is null or jsonb_typeof(pending_subject_hashes) = 'array'),
    return_to            varchar(512),
    deep_link_return_url text,
    deep_link_data       varchar(2048),
    deployment_id        varchar(255),
    created_at           timestamptz  not null default now(),
    expires_at           timestamptz  not null,
    consumed_at          timestamptz,
    constraint lti_transactions_platform_fk foreign key (platform_id, tenant_id)
      references lti_platforms (id, tenant_id) on delete cascade,
    constraint lti_transactions_kind_check check (kind in ('login','handoff','pending','deeplink'))
  )
`;

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

const inList = (names) =>
  sql.join(
    names.map((n) => sql`${n}`),
    sql`, `
  );

async function regclasses(db) {
  const res = await db.execute(sql`
    select to_regclass('public.lti_platforms') as platforms,
           to_regclass('public.lti_identities') as identities,
           to_regclass('public.lti_transactions') as transactions
  `);
  return res.rows[0] ?? {};
}

async function validation(db, tag, expectation) {
  const row = await regclasses(db);
  const constraints = await db.execute(
    sql`select conname from pg_constraint where conname in (${inList(CONSTRAINTS)}) order by 1`
  );
  const indexes = await db.execute(
    sql`select indexname from pg_indexes where schemaname = 'public' and indexname in (${inList(INDEXES)}) order by 1`
  );
  const result = {
    tables: [row.platforms, row.identities, row.transactions].filter((r) => r != null),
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
    db.execute(PLATFORMS_DDL),
    db.execute(IDENTITIES_DDL),
    db.execute(sql`create index if not exists lti_identities_tenant_idx on lti_identities (tenant_id)`),
    db.execute(TRANSACTIONS_DDL),
    db.execute(sql`create index if not exists lti_transactions_expires_idx on lti_transactions (expires_at)`),
    db.execute(sql`
      alter table lti_transactions add column if not exists pending_email_hash varchar(64)
        constraint lti_transactions_pending_email_hash_check check (pending_email_hash ~ '^[0-9a-f]{64}$')
    `),
    db.execute(sql`
      alter table lti_transactions add column if not exists pending_key_version smallint
        constraint lti_transactions_pending_key_version_check check (pending_key_version >= 1)
    `),
    db.execute(sql`
      alter table lti_transactions add column if not exists pending_subject_hashes jsonb
        constraint lti_transactions_pending_subject_hashes_check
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
  /\bltiPlatforms\b/,
  /\bltiIdentities\b/,
  /\bltiTransactions\b/,
  /pgTable\(\s*["']lti_(platforms|identities|transactions)["']/,
];

/** True while db/schema.js still declares any of the three tables. */
export function declaresLtiTables(schemaSource) {
  return DECLARATIONS.some((re) => re.test(schemaSource));
}

async function rowCounts(db) {
  const r = await regclasses(db);
  const count = async (present, table) =>
    present == null ? null : Number((await db.execute(sql.raw(`select count(*)::int as n from ${table}`))).rows[0].n);
  return {
    lti_platforms: await count(r.platforms, "lti_platforms"),
    lti_identities: await count(r.identities, "lti_identities"),
    lti_transactions: await count(r.transactions, "lti_transactions"),
  };
}

async function dumpPlatforms(db, present) {
  if (present == null) return;
  const res = await db.execute(sql`
    select p.slug, t.slug as tenant, p.status, p.is_test, p.display_name, p.issuer, p.client_id,
           p.deployment_ids, p.auth_login_url, p.jwks_url, p.token_url, p.frame_origins,
           p.allowed_email_domains, p.link_by_email
    from lti_platforms p join tenants t on t.id = p.tenant_id order by t.slug, p.slug
  `);
  console.log(`${TAG} down: lti_platforms dump (re-register with scripts/lti-platform.mjs):`);
  console.log(JSON.stringify(res.rows, null, 2));
}

export async function down(db = getDb(), { schemaSource, confirmDropIdentities = false } = {}) {
  await printDatabase(db, " down");
  const counts = await rowCounts(db);
  console.log(`${TAG} down: row counts (null = table absent):`, JSON.stringify(counts));
  const source = schemaSource ?? readFileSync(SCHEMA_PATH, "utf8");
  if (declaresLtiTables(source)) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares the LTI tables. Revert the declaring commit, deploy, then re-run --down.`
    );
  }
  if ((counts.lti_identities ?? 0) > 0 && !confirmDropIdentities) {
    throw new Error(
      `${TAG} down REFUSED: lti_identities holds ${counts.lti_identities} row(s); every LMS link would be lost. ` +
        "Re-run with --confirm-drop-identities only if that is intended."
    );
  }
  await dumpPlatforms(db, (await regclasses(db)).platforms);
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`drop table if exists lti_transactions, lti_identities, lti_platforms`),
  ]);
  console.log(`${TAG} down: dropped lti_transactions, lti_identities, lti_platforms (if they existed)`);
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
