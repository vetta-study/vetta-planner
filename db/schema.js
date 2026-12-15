// Drizzle schema for the multi-tenant study planner.
// All tenant-scoped tables include `tenant_id` and MUST be filtered by it on
// every read/write path to prevent cross-tenant data leaks.

import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  serial,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

// ── Enums ────────────────────────────────────────────────────────────────────

export const roleEnum = pgEnum("role", ["student", "advisor", "admin"]);
export const courseTypeEnum = pgEnum("course_type", ["core", "profile", "elective"]);
export const variantEnum = pgEnum("plan_variant", ["A", "B"]);
export const submissionStatusEnum = pgEnum("submission_status", ["pending", "approved", "rejected"]);
export const messageTypeEnum = pgEnum("message_type", ["decision", "reply", "nudge"]);
export const incidentStatusEnum = pgEnum("incident_status", [
  "open",
  "diagnosing",
  "healing",
  "monitoring",
  "resolved",
  "escalated",
]);
export const incidentSeverityEnum = pgEnum("incident_severity", ["low", "medium", "high", "critical"]);
export const incidentScopeEnum = pgEnum("incident_scope", ["ai", "backend", "frontend", "deploy"]);
export const leadStageEnum = pgEnum("lead_stage", [
  "prospect",
  "contacted",
  "demo",
  "pilot",
  "negotiation",
  "won",
  "lost",
]);
// 'prospect' added by migration 0012 — agent-proposed candidate universities,
// same human-approval gate as email/linkedin drafts.
export const growthDraftKindEnum = pgEnum("growth_draft_kind", ["email", "linkedin", "experiment", "prospect"]);
export const growthDraftStatusEnum = pgEnum("growth_draft_status", ["proposed", "approved", "dismissed"]);
// SIS import (docs/archive/sis-integration-plan.md Phase 1) — a student_records row's
// lifecycle status and its data provenance; see the studentRecords table below.
export const studentRecordStatusEnum = pgEnum("student_record_status", ["passed", "planned", "failed"]);
export const studentRecordSourceEnum = pgEnum("student_record_source", ["upload", "tum-wbservices", "mytimetable"]);

// ── Tenancy ──────────────────────────────────────────────────────────────────

export const tenants = pgTable(
  "tenants",
  {
    id: serial("id").primaryKey(),
    slug: varchar("slug", { length: 64 }).notNull().unique(),
    name: text("name").notNull(),
    branding: jsonb("branding").default({}).notNull(),
    // Per-tenant config (docs/archive/multitenant-plan.md Phase 1) — EC/workload rules,
    // UI feature toggles, and display/branding-adjacent config, moved out of
    // scattered `slug === "tum"/"tudelft"` checks into DB rows. Empty {} default
    // means "no override configured yet"; consumers (Phase 2+) fall back to
    // generic defaults when a block is empty.
    rulesConfig: jsonb("rules_config").default({}).notNull(),
    featureFlags: jsonb("feature_flags").default({}).notNull(),
    displayConfig: jsonb("display_config").default({}).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // Coordinator dashboard (institutional, token-gated, read-only aggregate view).
    coordinatorEnabled: boolean("coordinator_enabled").default(false).notNull(),
    coordinatorTokenHash: varchar("coordinator_token_hash", { length: 64 }),
    coordinatorTokenPrevHash: varchar("coordinator_token_prev_hash", { length: 64 }),
    coordinatorTokenExpiresAt: timestamp("coordinator_token_expires_at"),
    coordinatorTokenPrevExpiresAt: timestamp("coordinator_token_prev_expires_at"),
    coordinatorCacheJson: jsonb("coordinator_cache_json").default({}).notNull(),
    coordinatorCacheAt: timestamp("coordinator_cache_at"),
    // Coordinator cohort dashboard — semester reference date for the
    // "no submission within 4 weeks" at-risk flag. Nullable: null means the
    // flag is suppressed (semester start not configured for this tenant).
    semesterStartAt: timestamp("semester_start_at"),
    // Admin AI cohort digest (Phase D) — cached narrative brief, same TTL
    // pattern as the coordinator stats cache above (see api/admin/[action].js
    // handleDigest, CACHE_TTL_MS).
    digestCacheText: text("digest_cache_text"),
    digestCacheAt: timestamp("digest_cache_at"),
    // Agent-facing (MCP) exposure gate — migration 0024. Two jobs, one column
    // (docs/mcp-server-plan.md §3.1, §6.7 Change 3):
    //   1. Tenant directory gate. Nothing enumerates tenants today (getTenant
    //      requires a slug), so an MCP list_institutions tool would turn a
    //      404/200 guessing game into a published directory of every
    //      university being onboarded — visible to competitors, and to those
    //      universities' own comms offices, before a pilot is announced.
    //   2. Controller kill switch, so a university governs agent access to its
    //      own tenant rather than having to accept it.
    // Default false and stays false: per §11, TU Delft is not flipped until the
    // SSA catalogue licence is EXECUTED, not merely drafted.
    // NEVER return this to a client. It is an internal gate, and api/tenants.js
    // selects explicit fields precisely so a new column cannot leak by default
    // (§12) — api/tenants.test.js asserts that.
    mcpPublic: boolean("mcp_public").default(false).notNull(),
  },
  (t) => ({
    slugIdx: uniqueIndex("tenants_slug_idx").on(t.slug),
  })
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clerkId: varchar("clerk_id", { length: 64 }).notNull().unique(),
    email: varchar("email", { length: 255 }).notNull(),
    name: text("name"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    clerkIdx: uniqueIndex("users_clerk_idx").on(t.clerkId),
  })
);

export const memberships = pgTable(
  "memberships",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    role: roleEnum("role").default("student").notNull(),
    trackCode: text("track_code"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // Autumn/spring intake (migration 0027, see
    // docs/superpowers/specs/2026-09-08-intake-autumn-spring-design.md).
    // 'autumn' | 'spring'. A spring student's plan column 1 is half a year
    // later in the calendar than an autumn student's, so every placement-
    // legality check re-anchors by rulesConfig.intake.springOffset. Default
    // 'autumn' is offset 0, i.e. exactly the behaviour that predates this
    // column — every existing membership backfilled to it and nothing moved.
    intake: varchar("intake", { length: 8 }).default("autumn").notNull(),
    // NOT redundant with `intake`. This is the only thing that records whether
    // the student has ever been ASKED: `intake` defaults to 'autumn', so a
    // student who chose autumn and one who was never asked are identical by
    // value. The first-run picker keys off this being null.
    intakeSetAt: timestamp("intake_set_at"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.tenantId] }),
  })
);

// ── ID accounts (no name, no email; tenant-scoped) ───────────────────────────
// docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S3. Created by
// scripts/migrations/0040-pseudonymous-accounts.js, which must run on
// production BEFORE these declarations ship: drizzle's select() enumerates
// every declared column. Both tables are new, so no existing query changes.
// Only hashes are stored; the cohort code and the personal key themselves
// exist nowhere on our side.

// One row per faculty cohort code. `uses` is claimed atomically by
// api/pseudonymous.js (uses < max_uses in the UPDATE's WHERE). `starts_on` is
// the cohort's first day; the faculty demand report maps plan periods to
// calendar semesters with it (docs/plans/2026-09-23-ide-tenant.md S12).
// `expires_at` is timestamp WITHOUT time zone holding a UTC wall-clock value
// (scripts/cohort-codes.mjs converts the Amsterdam end of day before storing).
export const pseudonymousCohortCodes = pgTable(
  "pseudonymous_cohort_codes",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    codeHash: varchar("code_hash", { length: 64 }).notNull().unique(),
    label: text("label").notNull(),
    maxUses: integer("max_uses").notNull(),
    uses: integer("uses").default(0).notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantIdx: index("pseudonymous_cohort_codes_tenant_idx").on(t.tenantId),
  })
);

// One row per ID account: the sha256 of its personal key. A lost key cannot
// be recovered (founder decision D1); the student joins again.
export const pseudonymousCredentials = pgTable(
  "pseudonymous_credentials",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    keyHash: varchar("key_hash", { length: 64 }).notNull().unique(),
    cohortCodeId: integer("cohort_code_id").references(() => pseudonymousCohortCodes.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    lastUsedAt: timestamp("last_used_at"),
  },
  (t) => ({
    tenantIdx: index("pseudonymous_credentials_tenant_idx").on(t.tenantId),
  })
);

// ── University login (SSO, tenant-scoped) ────────────────────────────────────
// docs/plans/2026-10-04-university-login-spec.md §7. Created by
// scripts/migrations/0051-sso-core.js, which must run on production BEFORE these
// declarations ship: drizzle's select() enumerates every declared column. All
// three tables are new, so no existing query changes. Every reader uses an
// explicit column map (api/_lib/sso/*). Constraint names match the migration,
// single-column FKs included: they are declared with foreignKey({ name }) in
// Postgres's own spelling (<table>_<column>_fkey), not drizzle's .references()
// default (<table>_<column>_<ref>_<col>_fk) — scripts/migration-0051-sso-core.test.js.
// Nothing secret is stored: subject_hash is an HMAC, oidc_secret_env an env-var NAME.

export const ssoProviders = pgTable(
  "sso_providers",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull(),
    slug: varchar("slug", { length: 64 }).notNull(),
    protocol: varchar("protocol", { length: 8 }).notNull(),
    status: varchar("status", { length: 8 }).default("off").notNull(),
    isTestIdp: boolean("is_test_idp").default(false).notNull(),
    displayName: jsonb("display_name").default({}).notNull(),
    idpEntityId: text("idp_entity_id").notNull(),
    spKey: varchar("sp_key", { length: 32 }).notNull(),
    metadataUrl: text("metadata_url"),
    idpMetadata: jsonb("idp_metadata").default({}).notNull(),
    metadataValidUntil: timestamp("metadata_valid_until", { withTimezone: true }),
    metadataFetchedAt: timestamp("metadata_fetched_at", { withTimezone: true }),
    subjectSource: varchar("subject_source", { length: 24 }).notNull(),
    identityMode: varchar("identity_mode", { length: 16 }).notNull(),
    allowedEmailDomains: jsonb("allowed_email_domains").default([]).notNull(),
    linkByEmail: boolean("link_by_email").default(false).notNull(),
    staffRule: jsonb("staff_rule").default({}).notNull(),
    signatureMode: varchar("signature_mode", { length: 10 }).default("response").notNull(),
    oidcSecretEnv: varchar("oidc_secret_env", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    tenantFk: foreignKey({
      name: "sso_providers_tenant_id_fkey",
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete("cascade"),
    tenantSlugUnique: unique("sso_providers_tenant_slug_unique").on(t.tenantId, t.slug),
    tenantIdpUnique: unique("sso_providers_tenant_idp_unique").on(t.tenantId, t.idpEntityId),
    // Target of the composite FKs below (guarantees matching tenant_id).
    idTenantUnique: unique("sso_providers_id_tenant_unique").on(t.id, t.tenantId),
    protocolCheck: check("sso_providers_protocol_check", sql`${t.protocol} in ('saml','oidc')`),
    statusCheck: check("sso_providers_status_check", sql`${t.status} in ('off','live')`),
    subjectSourceCheck: check(
      "sso_providers_subject_source_check",
      sql`${t.subjectSource} in ('pairwise-id','subject-id','persistent-nameid','eptid','eppn','oidc-sub')`
    ),
    identityModeCheck: check("sso_providers_identity_mode_check", sql`${t.identityMode} in ('email','pseudonymous')`),
    signatureModeCheck: check(
      "sso_providers_signature_mode_check",
      sql`${t.signatureMode} in ('response','assertion','both')`
    ),
  })
);

export const ssoIdentities = pgTable(
  "sso_identities",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull(),
    providerId: integer("provider_id").notNull(),
    userId: uuid("user_id").notNull(),
    subjectHash: varchar("subject_hash", { length: 64 }).notNull(),
    subjectKeyVersion: smallint("subject_key_version").default(1).notNull(),
    affiliations: jsonb("affiliations").default([]).notNull(),
    grantedRole: varchar("granted_role", { length: 16 }),
    // 'created' | 'email' | 'signin' — only 'email' links are re-checked for privilege (migration 0051).
    linkedVia: varchar("linked_via", { length: 8 }).default("email").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  },
  (t) => ({
    tenantFk: foreignKey({
      name: "sso_identities_tenant_id_fkey",
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete("cascade"),
    userFk: foreignKey({
      name: "sso_identities_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    providerFk: foreignKey({
      name: "sso_identities_provider_fk",
      columns: [t.providerId, t.tenantId],
      foreignColumns: [ssoProviders.id, ssoProviders.tenantId],
    }).onDelete("no action"),
    providerSubjectUnique: unique("sso_identities_provider_subject_unique").on(t.providerId, t.subjectHash),
    userProviderUnique: unique("sso_identities_user_provider_unique").on(t.userId, t.providerId),
    grantedRoleCheck: check("sso_identities_granted_role_check", sql`${t.grantedRole} in ('staff')`),
    linkedViaCheck: check("sso_identities_linked_via_check", sql`${t.linkedVia} in ('created','email','signin')`),
    tenantIdx: index("sso_identities_tenant_idx").on(t.tenantId),
    userIdx: index("sso_identities_user_idx").on(t.userId),
  })
);

export const ssoTransactions = pgTable(
  "sso_transactions",
  {
    stateHash: varchar("state_hash", { length: 64 }).primaryKey(),
    kind: varchar("kind", { length: 12 }).notNull(),
    tenantId: integer("tenant_id").notNull(),
    providerId: integer("provider_id").notNull(),
    requestId: varchar("request_id", { length: 128 }),
    oidcVerifier: varchar("oidc_verifier", { length: 128 }),
    linkUserId: uuid("link_user_id"),
    userId: uuid("user_id"),
    pendingSubjectHash: varchar("pending_subject_hash", { length: 64 }),
    pendingAffiliations: jsonb("pending_affiliations"),
    pendingEmailTaken: boolean("pending_email_taken"),
    // HMAC of the address the university sent, never the address (register CTL-35).
    pendingEmailHash: varchar("pending_email_hash", { length: 64 }),
    // The key version both pending hashes were made with (complete-link uses exactly it).
    pendingKeyVersion: smallint("pending_key_version"),
    // The subject's hash under every configured key version (cross-version duplicate check).
    pendingSubjectHashes: jsonb("pending_subject_hashes"),
    returnTo: varchar("return_to", { length: 512 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => ({
    tenantFk: foreignKey({
      name: "sso_transactions_tenant_id_fkey",
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete("cascade"),
    linkUserFk: foreignKey({
      name: "sso_transactions_link_user_id_fkey",
      columns: [t.linkUserId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    userFk: foreignKey({
      name: "sso_transactions_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    providerFk: foreignKey({
      name: "sso_transactions_provider_fk",
      columns: [t.providerId, t.tenantId],
      foreignColumns: [ssoProviders.id, ssoProviders.tenantId],
    }).onDelete("cascade"),
    kindCheck: check("sso_transactions_kind_check", sql`${t.kind} in ('link_intent','login','handoff','pending_link')`),
    pendingKeyVersionCheck: check("sso_transactions_pending_key_version_check", sql`${t.pendingKeyVersion} >= 1`),
    pendingSubjectHashesCheck: check(
      "sso_transactions_pending_subject_hashes_check",
      sql`${t.pendingSubjectHashes} is null or jsonb_typeof(${t.pendingSubjectHashes}) = 'array'`
    ),
    pendingEmailHashCheck: check(
      "sso_transactions_pending_email_hash_check",
      sql`${t.pendingEmailHash} ~ '^[0-9a-f]{64}$'`
    ),
    expiresIdx: index("sso_transactions_expires_idx").on(t.expiresAt),
  })
);

// ── LTI 1.3 tool (tenant-scoped) ─────────────────────────────────────────────
// docs/integrations/03-spec.md §I5.2. Created by scripts/migrations/0072-lti.js,
// which must run on production BEFORE these declarations ship (drizzle's
// select() enumerates every declared column). All three tables are new; every
// reader uses an explicit column list (api/_lib/lti/*). Constraint names match
// the migration, single-column FKs included: declared with foreignKey({ name })
// in Postgres's own spelling (<table>_<column>_fkey), not drizzle's
// .references() default — scripts/migration-0072-lti.test.js. Nothing secret is stored: subject_hash is an HMAC, transaction
// values are sha256 only.

export const ltiPlatforms = pgTable(
  "lti_platforms",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull(),
    slug: varchar("slug", { length: 48 }).notNull(),
    status: varchar("status", { length: 8 }).default("off").notNull(),
    isTest: boolean("is_test").default(false).notNull(),
    displayName: jsonb("display_name").default({}).notNull(),
    issuer: text("issuer").notNull(),
    clientId: varchar("client_id", { length: 255 }).notNull(),
    deploymentIds: jsonb("deployment_ids").default([]).notNull(),
    authLoginUrl: text("auth_login_url").notNull(),
    jwksUrl: text("jwks_url").notNull(),
    tokenUrl: text("token_url"),
    frameOrigins: jsonb("frame_origins").default([]).notNull(),
    allowedEmailDomains: jsonb("allowed_email_domains").default([]).notNull(),
    linkByEmail: boolean("link_by_email").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    tenantFk: foreignKey({
      name: "lti_platforms_tenant_id_fkey",
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete("cascade"),
    statusCheck: check("lti_platforms_status_check", sql`${t.status} in ('off','live')`),
    urlsHttps: check(
      "lti_platforms_urls_https",
      sql`${t.issuer} like 'https://%' and ${t.authLoginUrl} like 'https://%' and ${t.jwksUrl} like 'https://%' and (${t.tokenUrl} is null or ${t.tokenUrl} like 'https://%')`
    ),
    jsonCheck: check(
      "lti_platforms_json_check",
      sql`jsonb_typeof(${t.deploymentIds}) = 'array' and jsonb_typeof(${t.frameOrigins}) = 'array' and jsonb_typeof(${t.allowedEmailDomains}) = 'array'`
    ),
    tenantSlugUnique: unique("lti_platforms_tenant_slug_unique").on(t.tenantId, t.slug),
    // A launch names (issuer, client_id) before we know the tenant: unique across tenants.
    issuerClientUnique: unique("lti_platforms_issuer_client_unique").on(t.issuer, t.clientId),
    // Target of the composite FKs below (guarantees matching tenant_id).
    idTenantUnique: unique("lti_platforms_id_tenant_unique").on(t.id, t.tenantId),
  })
);

export const ltiIdentities = pgTable(
  "lti_identities",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull(),
    platformId: integer("platform_id").notNull(),
    userId: uuid("user_id").notNull(),
    subjectHash: varchar("subject_hash", { length: 64 }).notNull(),
    subjectKeyVersion: smallint("subject_key_version").default(1).notNull(),
    // 'email' (auto-linked on the platform's email claim; roles re-checked every launch) | 'signin'
    linkedVia: varchar("linked_via", { length: 8 }).default("email").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    lastLaunchAt: timestamp("last_launch_at", { withTimezone: true }),
  },
  (t) => ({
    linkedViaCheck: check("lti_identities_linked_via_check", sql`${t.linkedVia} in ('email','signin')`),
    tenantFk: foreignKey({
      name: "lti_identities_tenant_id_fkey",
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete("cascade"),
    userFk: foreignKey({
      name: "lti_identities_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    platformFk: foreignKey({
      name: "lti_identities_platform_fk",
      columns: [t.platformId, t.tenantId],
      foreignColumns: [ltiPlatforms.id, ltiPlatforms.tenantId],
    }).onDelete("no action"),
    platformSubjectUnique: unique("lti_identities_platform_subject_unique").on(t.platformId, t.subjectHash),
    userPlatformUnique: unique("lti_identities_user_platform_unique").on(t.userId, t.platformId),
    tenantIdx: index("lti_identities_tenant_idx").on(t.tenantId),
  })
);

export const ltiTransactions = pgTable(
  "lti_transactions",
  {
    stateHash: varchar("state_hash", { length: 64 }).primaryKey(),
    kind: varchar("kind", { length: 12 }).notNull(),
    tenantId: integer("tenant_id").notNull(),
    platformId: integer("platform_id").notNull(),
    nonceHash: varchar("nonce_hash", { length: 64 }),
    userId: uuid("user_id"),
    pendingSubjectHash: varchar("pending_subject_hash", { length: 64 }),
    // HMAC of the launch's email claim: complete-link's proof of who signs in (CTL-35 parity).
    pendingEmailHash: varchar("pending_email_hash", { length: 64 }),
    // The key version both pending hashes were made with (complete-link uses exactly it).
    pendingKeyVersion: smallint("pending_key_version"),
    // The subject's hash under every configured key version (cross-version duplicate check).
    pendingSubjectHashes: jsonb("pending_subject_hashes"),
    returnTo: varchar("return_to", { length: 512 }),
    deepLinkReturnUrl: text("deep_link_return_url"),
    deepLinkData: varchar("deep_link_data", { length: 2048 }),
    deploymentId: varchar("deployment_id", { length: 255 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => ({
    tenantFk: foreignKey({
      name: "lti_transactions_tenant_id_fkey",
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }).onDelete("cascade"),
    userFk: foreignKey({
      name: "lti_transactions_user_id_fkey",
      columns: [t.userId],
      foreignColumns: [users.id],
    }).onDelete("cascade"),
    platformFk: foreignKey({
      name: "lti_transactions_platform_fk",
      columns: [t.platformId, t.tenantId],
      foreignColumns: [ltiPlatforms.id, ltiPlatforms.tenantId],
    }).onDelete("cascade"),
    kindCheck: check("lti_transactions_kind_check", sql`${t.kind} in ('login','handoff','pending','deeplink')`),
    pendingEmailHashCheck: check(
      "lti_transactions_pending_email_hash_check",
      sql`${t.pendingEmailHash} ~ '^[0-9a-f]{64}$'`
    ),
    pendingKeyVersionCheck: check("lti_transactions_pending_key_version_check", sql`${t.pendingKeyVersion} >= 1`),
    pendingSubjectHashesCheck: check(
      "lti_transactions_pending_subject_hashes_check",
      sql`${t.pendingSubjectHashes} is null or jsonb_typeof(${t.pendingSubjectHashes}) = 'array'`
    ),
    expiresIdx: index("lti_transactions_expires_idx").on(t.expiresAt),
  })
);

// ── Catalogue (tenant-scoped) ────────────────────────────────────────────────

export const professions = pgTable(
  "professions",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    name: text("name").notNull(),
    category: varchar("category", { length: 32 }),
    desc: text("desc"),
    skills: jsonb("skills").default([]).notNull(),
    // 'seed' (src/data/professions.js) | 'agent_verified' (professionAgent.js
    // confirmed >=1 skill against ESCO/postings evidence + a real citation) |
    // 'agent_estimate' (agent ran but nothing survived validation) |
    // legacy 'ai_grounded'/'ai_ungrounded' (pre-agent rows, kept for old data)
    // — see api/professions-lookup.js / api/_lib/professionAgent.js.
    // NOTE: 'agent_verified' is 15 chars, 'agent_estimate' 14 — one char of
    // headroom in this varchar(16); widen before adding a longer value.
    source: varchar("source", { length: 16 }).notNull().default("seed"),
    sourceUrls: jsonb("source_urls"),
    // Bilingual EN/DE toggle (TUM-only in effect, see docs plan "Bilingual
    // EN/DE Toggle — TUM Tenant" Phase 1) — {"de": {"name": "...", "desc":
    // "...", "skills": [...]}}. Nullable, no default: rows on tenants without
    // a translation simply stay NULL and src/lib/i18n.js's localizeEntity()
    // no-ops (skills are localized directly by ProfessionSkillsCard instead,
    // since localizeEntity only handles flat string fields).
    i18n: jsonb("i18n"),
    // Per-skill provenance tags from professionAgent.js's validateAndTagProfile
    // — [{name, nameDe, provenance: "taxonomy"|"postings"|"ai_estimate", evidence}].
    // Null for seed rows and legacy pre-agent ai_grounded/ai_ungrounded rows.
    skillsMeta: jsonb("skills_meta"),
    // The ESCO occupation URI this row was matched against (if any) — lets a
    // repeat off-list lookup that resolves to the same ESCO occupation
    // (e.g. "astronaut" / "spacecraft pilot") reuse this row instead of
    // re-running the agent. Not unique: several tenant codes can share one URI.
    escoUri: text("esco_uri"),
    // Live posting count from Arbeitsagentur Jobsuche at postingsCheckedAt.
    // Null when the agent never got a postings hit. Treated as stale (hidden
    // in the UI) after 30 days — see shapeRow() in api/professions-lookup.js.
    postingsCount: integer("postings_count"),
    postingsCheckedAt: timestamp("postings_checked_at", { withTimezone: true }),
  },
  (t) => ({
    tenantCodeIdx: uniqueIndex("professions_tenant_code_idx").on(t.tenantId, t.code),
    // Non-unique — a free ESCO-URI dedupe pre-flight in professions-lookup.js
    // looks up "has this tenant already resolved this ESCO occupation under a
    // different code" before spending an agent run on a near-duplicate ambition.
    tenantEscoIdx: index("professions_tenant_esco_idx").on(t.tenantId, t.escoUri),
  })
);

export const tracks = pgTable(
  "tracks",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    name: text("name").notNull(),
    // See professions.i18n above — same nullable bilingual-overrides column,
    // same tenant-scoped no-op default.
    i18n: jsonb("i18n"),
  },
  (t) => ({
    tenantCodeIdx: uniqueIndex("tracks_tenant_code_idx").on(t.tenantId, t.code),
  })
);

export const profiles = pgTable(
  "profiles",
  {
    id: serial("id").primaryKey(),
    trackId: integer("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 32 }).notNull(),
    name: text("name").notNull(),
    // See professions.i18n above.
    i18n: jsonb("i18n"),
  },
  (t) => ({
    trackCodeIdx: uniqueIndex("profiles_track_code_idx").on(t.trackId, t.code),
  })
);

export const courses = pgTable(
  "courses",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 64 }).notNull(),
    name: text("name").notNull(),
    ec: real("ec").notNull(),
    quarters: jsonb("quarters").notNull(), // int[] e.g. [1,3]
    span: integer("span").default(1).notNull(),
    type: courseTypeEnum("type").notNull(),
    category: varchar("category", { length: 32 }), // "ppd" | "me" | null
    tracksCodes: jsonb("tracks_codes").default([]).notNull(), // string[] (denormalised for fast read)
    profileCodes: jsonb("profile_codes").default([]).notNull(), // string[]
    tags: jsonb("tags").default([]).notNull(), // string[]
    prereqs: jsonb("prereqs").default([]).notNull(), // course code string[]
    externalId: integer("external_id"), // TU Delft StudyGuide id
    desc: text("desc"),
    assessment: text("assessment"),
    expectedKnowledge: text("expected_knowledge"),
    regRequired: boolean("reg_required").default(false).notNull(),
    // Retired by the university but kept as a row on purpose: plans holding it
    // must still resolve to a real name and EC (enrichPlanCourses degrades a
    // missing row to 0 EC). Gated out of the candidate pools instead — see
    // src/lib/coursePool.js and src/lib/browse/filterPredicate.js.
    discontinued: boolean("discontinued").default(false).notNull(),
    // Codes this course was built out of, e.g. AE4ASM010 -> the three 2025-2026
    // ASM cores it merges. Drives the "replaces …" note on the card and, read
    // backwards over the catalogue, the "replaced by …" line on the retired one.
    replaces: jsonb("replaces").default([]).notNull(), // course code string[]
    meta: jsonb("meta").default({}).notNull(),
    // See professions.i18n above — {"de": {"name","desc","assessment",
    // "expectedKnowledge"}}, per-field EN fallback via localizeEntity().
    i18n: jsonb("i18n"),
    // Migration 0042. updated_at is maintained by the courses_touch_updated_at
    // trigger (a no-op update does not bump it), so writers never set it.
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantCodeIdx: uniqueIndex("courses_tenant_code_idx").on(t.tenantId, t.code),
    tenantTypeIdx: index("courses_tenant_type_idx").on(t.tenantId, t.type),
    tenantUpdatedIdx: index("courses_tenant_updated_idx").on(t.tenantId, t.updatedAt),
    // Target of course_details' composite FK (guarantees matching tenant_id).
    idTenantIdx: uniqueIndex("courses_id_tenant_idx").on(t.id, t.tenantId),
  })
);

// ── Course details (study guide, migration 0042) ─────────────────────────────
// One row per course: the fields the planner does not need (objectives,
// teaching method, lecturers, …), the structured rich-text blocks every writer
// produces (api/_lib/studyguide/richText.js) and provenance. The plain columns
// on `courses` (desc/assessment/expected_knowledge) keep the plain-text
// derivation, so the planner, search and the AI read exactly what they did.
// The composite FK makes a cross-tenant row unrepresentable. Constraint names
// match the migration's DDL.
export const courseDetails = pgTable(
  "course_details",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    courseId: integer("course_id").notNull().unique("course_details_course_id_key"),
    objectives: text("objectives"),
    teachingMethod: text("teaching_method"),
    contactHours: text("contact_hours"), // prose, never numeric ("In Q1: 8 uur")
    languages: jsonb("languages").default([]).notNull(), // ISO 639-1 string[]
    assessmentTypes: jsonb("assessment_types").default([]).notNull(), // enum string[]
    // [{ name, role: "responsible"|"lecturer"|null }] — NAMES ONLY. The
    // no_email check refuses any "@" (D3: emails are never stored or shown).
    lecturers: jsonb("lecturers").default([]).notNull(),
    literature: text("literature"),
    exclusions: text("exclusions"),
    registration: text("registration"),
    blocks: jsonb("blocks").default({}).notNull(), // { fieldKey: Block[] }
    i18n: jsonb("i18n"),
    sourceUrl: text("source_url"),
    sourceKind: varchar("source_kind", { length: 16 }).default("manual").notNull(),
    retrievedAt: timestamp("retrieved_at"),
    fieldSources: jsonb("field_sources").default({}).notNull(),
    contentHash: varchar("content_hash", { length: 64 }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantIdx: index("course_details_tenant_idx").on(t.tenantId),
    courseTenantFk: foreignKey({
      name: "course_details_course_tenant_fk",
      columns: [t.courseId, t.tenantId],
      foreignColumns: [courses.id, courses.tenantId],
    }).onDelete("cascade"),
    sourceKindCheck: check(
      "course_details_source_kind_check",
      sql`${t.sourceKind} in ('official', 'manual', 'ai_extracted')`
    ),
    lecturersArray: check("course_details_lecturers_array", sql`jsonb_typeof(${t.lecturers}) = 'array'`),
    lecturersNoEmail: check("course_details_lecturers_no_email", sql`position('@' in ${t.lecturers}::text) = 0`),
  })
);

// ── Course code aliases (migration 0042) ─────────────────────────────────────
// old code -> new code, so study-guide URLs survive a rename. Written only by
// api/_lib/admin/courseWrites.js (renameCourseBatch); the live code always wins.
export const courseCodeAliases = pgTable(
  "course_code_aliases",
  {
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    oldCode: varchar("old_code", { length: 64 }).notNull(),
    newCode: varchar("new_code", { length: 64 }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    pk: primaryKey({ name: "course_code_aliases_pkey", columns: [t.tenantId, t.oldCode] }),
    targetIdx: index("course_code_aliases_target_idx").on(t.tenantId, t.newCode),
    distinct: check("course_code_aliases_distinct", sql`${t.oldCode} <> ${t.newCode}`),
  })
);

// ── Course change log (migration 0060, docs/plans/2026-10-04-course-archive-spec.md §5.3) ──
// One row per write to a course or its details: who (actor = users.id as text,
// "cli:<name>" or "migration:<nnnn>"), how (source) and what (diff: changed
// fields only, { "<field>": { before, after } }, COURSE_COLUMNS keys and
// "details.<field>"). course_id has no FK on purpose: history outlives a course
// delete, course_code keeps it findable. import_run_id references import_runs
// (migration 0047) in the database; declared here as a plain integer because
// import_runs itself is not declared yet. Written by every admin course/details
// write whatever featureFlags.catalogueDbMaster says (§6 A3) — so this
// declaration may only reach production after migration 0060 has run there.
// academic_terms and course_offerings (same migration) are not declared: no
// code reads them yet, the flag-gated timetable link writers use raw SQL.
export const courseChanges = pgTable(
  "course_changes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    courseId: integer("course_id"),
    courseCode: varchar("course_code", { length: 64 }).notNull(),
    changedAt: timestamp("changed_at").defaultNow().notNull(),
    actor: varchar("actor", { length: 64 }).notNull(),
    source: varchar("source", { length: 24 }).notNull(),
    importRunId: integer("import_run_id"),
    diff: jsonb("diff").notNull(),
  },
  (t) => ({
    tenantCodeIdx: index("course_changes_tenant_code_idx").on(t.tenantId, t.courseCode, t.changedAt.desc()),
    sourceCheck: check(
      "course_changes_source_check",
      sql`${t.source} in ('baseline', 'admin', 'import', 'catalogue-patch', 'migration', 'seed')`
    ),
    diffObject: check("course_changes_diff_object", sql`jsonb_typeof(${t.diff}) = 'object'`),
  })
);

// ── Plans (per-student) ──────────────────────────────────────────────────────

export const plans = pgTable(
  "plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    trackCode: varchar("track_code", { length: 32 }),
    profileCode: varchar("profile_code", { length: 32 }),
    ambitionCode: varchar("ambition_code", { length: 32 }),
    ambitionDetail: text("ambition_detail"),
    name: text("name").default("My plan").notNull(),
    activeVariant: variantEnum("active_variant").default("A").notNull(),
    interests: text("interests"),
    ambitions: text("ambitions"),
    skills: text("skills"),
    state: jsonb("state").default({}).notNull(), // arbitrary UI state (yv, filters, etc.)
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    userTenantIdx: index("plans_user_tenant_idx").on(t.userId, t.tenantId),
    tenantVariantIdx: index("plans_tenant_variant_idx").on(t.tenantId, t.activeVariant),
  })
);

export const planCourses = pgTable(
  "plan_courses",
  {
    id: serial("id").primaryKey(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    courseCode: varchar("course_code", { length: 64 }).notNull(),
    variant: variantEnum("variant").notNull(),
    assignedQ: integer("assigned_q").notNull(),
    displayType: varchar("display_type", { length: 32 }).notNull(),
    note: text("note"),
    // Custom course (displayType "custom") — a module from another Master's
    // programme that the student typed in themselves. Null on every catalogue
    // row, which is all of them except these.
    //
    // They exist because the four fields above identify a course only by CODE,
    // and enrichPlanCourses() resolves the rest from the tenant `courses`
    // table. A custom course has no row there, so without somewhere to keep the
    // name and the EC it came back from the server as "Unknown course, 0 EC" —
    // which is exactly what the pre-0b2c8c7 version of this feature did, and
    // why it was removed. See scripts/migrations/0037-plan-courses-custom-metadata.js.
    customName: varchar("custom_name", { length: 128 }),
    customEc: real("custom_ec"),
    customLink: text("custom_link"),
    customSpan: integer("custom_span"),
  },
  (t) => ({
    planVariantIdx: index("plan_courses_plan_variant_idx").on(t.planId, t.variant),
  })
);

// ── Timetable (docs/superpowers/specs/2026-09-27-timetable-design.md §4) ────
// Created by scripts/migrations/0041-timetable.js, which also creates
// timetable_trials (Phase 2, declared here only when read) and calendar_feeds
// (declared below for the T2 subscription feed).

export const timetableTerms = pgTable(
  "timetable_terms",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    label: varchar("label", { length: 64 }).notNull(),
    academicYear: integer("academic_year").notNull(),
    catalogueSlot: integer("catalogue_slot").notNull(),
    lectureStart: date("lecture_start", { mode: "string" }).notNull(),
    lectureEnd: date("lecture_end", { mode: "string" }).notNull(),
    holidays: jsonb("holidays").default([]).notNull(),
    timezone: varchar("timezone", { length: 40 }).notNull(),
    status: varchar("status", { length: 12 }).default("draft").notNull(),
    publishedAt: timestamp("published_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantYearSlotIdx: uniqueIndex("timetable_terms_tenant_year_slot_idx").on(
      t.tenantId,
      t.academicYear,
      t.catalogueSlot
    ),
  })
);

export const timetableSessions = pgTable(
  "timetable_sessions",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    termId: integer("term_id")
      .notNull()
      .references(() => timetableTerms.id, { onDelete: "cascade" }),
    courseCode: varchar("course_code", { length: 64 }).notNull(),
    kind: varchar("kind", { length: 12 }).notNull(),
    groupLabel: varchar("group_label", { length: 16 }),
    weekday: integer("weekday").notNull(),
    startMin: integer("start_min").notNull(),
    endMin: integer("end_min").notNull(),
    weeks: integer("weeks").array(),
    room: varchar("room", { length: 128 }),
    note: varchar("note", { length: 200 }),
    revision: integer("revision").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantTermCodeIdx: index("timetable_sessions_tenant_term_code_idx").on(t.tenantId, t.termId, t.courseCode),
  })
);

export const timetableExams = pgTable(
  "timetable_exams",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    termId: integer("term_id")
      .notNull()
      .references(() => timetableTerms.id, { onDelete: "cascade" }),
    courseCode: varchar("course_code", { length: 64 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    startMin: integer("start_min").notNull(),
    endMin: integer("end_min").notNull(),
    room: varchar("room", { length: 128 }),
    label: varchar("label", { length: 64 }),
    revision: integer("revision").default(0).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantTermCodeIdx: index("timetable_exams_tenant_term_code_idx").on(t.tenantId, t.termId, t.courseCode),
  })
);

// One row per plan, written only by api/timetable.js. Deliberately NOT a
// column on plans/plan_courses: api/plans.js deletes and re-inserts
// plan_courses on every save, and an unpushed column on those hot tables has
// caused an outage three times.
export const timetablePlanSettings = pgTable("timetable_plan_settings", {
  planId: uuid("plan_id")
    .primaryKey()
    .references(() => plans.id, { onDelete: "cascade" }),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  anchor: jsonb("anchor"),
  groups: jsonb("groups").default({}).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Calendar subscription links (docs/plans/2026-10-04-timetable-next-spec.md
// §5.2, T2). Exactly as scripts/migrations/0041-timetable.js:158-173 created
// it — varchar(64), timestamp without zone — so this declaration needs no
// migration. Only sha256(token) is stored; the token itself is shown once.
// One ACTIVE link per plan is the partial unique index. Every read names its
// columns (api/_lib/timetableFeed.js), never a bare select().
export const calendarFeeds = pgTable(
  "calendar_feeds",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique("calendar_feeds_token_hash_unique"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    revokedAt: timestamp("revoked_at"),
    lastFetchedAt: timestamp("last_fetched_at"),
  },
  (t) => ({
    oneActiveIdx: uniqueIndex("calendar_feeds_one_active_idx").on(t.planId).where(sql`revoked_at is null`),
  })
);

// ── Integrations core (docs/integrations/03-spec.md §I1.2) ──────────────────
// Created by scripts/migrations/0069-integrations-core.js, which is the real
// DDL (CHECKs, partial indexes, the composite runs → connections FK). These
// declarations exist so drizzle can name the columns; every read passes an
// explicit map from db/columns.js. Catalogue data only (C0/C2): no student
// data enters any of these tables. secret_ciphertext is AES-GCM sealed
// (api/_lib/secretBox.js) and is never selected by an API read.
const tz = (name) => timestamp(name, { withTimezone: true });

export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    provider: varchar("provider", { length: 32 }).notNull(),
    slug: varchar("slug", { length: 48 }).notNull(),
    label: text("label").notNull(),
    status: varchar("status", { length: 12 }).default("off").notNull(),
    config: jsonb("config").default({}).notNull(),
    secretCiphertext: text("secret_ciphertext"),
    secretKeyVersion: smallint("secret_key_version"),
    secretSetAt: tz("secret_set_at"),
    schedule: varchar("schedule", { length: 12 }).default("manual").notNull(),
    nextRunAt: tz("next_run_at"),
    leaseUntil: tz("lease_until"),
    consecutiveFailures: smallint("consecutive_failures").default(0).notNull(),
    createdAt: tz("created_at").defaultNow().notNull(),
    updatedAt: tz("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantSlugUnique: unique("integration_connections_tenant_slug_unique").on(t.tenantId, t.slug),
    idTenantUnique: unique("integration_connections_id_tenant_unique").on(t.id, t.tenantId),
  })
);

export const integrationRuns = pgTable(
  "integration_runs",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    connectionId: integer("connection_id").notNull(),
    trigger: varchar("trigger", { length: 8 }).notNull(),
    actor: varchar("actor", { length: 64 }).notNull(),
    dryRun: boolean("dry_run").notNull(),
    status: varchar("status", { length: 12 }).default("queued").notNull(),
    entities: jsonb("entities").default([]).notNull(),
    cursor: jsonb("cursor").default({}).notNull(),
    counts: jsonb("counts").default({}).notNull(),
    errors: jsonb("errors").default([]).notNull(),
    preview: jsonb("preview"),
    importRunId: integer("import_run_id"),
    ticks: integer("ticks").default(0).notNull(),
    startedAt: tz("started_at").defaultNow().notNull(),
    heartbeatAt: tz("heartbeat_at"),
    finishedAt: tz("finished_at"),
  },
  (t) => ({
    connectionFk: foreignKey({
      name: "integration_runs_connection_fk",
      columns: [t.connectionId, t.tenantId],
      foreignColumns: [integrationConnections.id, integrationConnections.tenantId],
    }).onDelete("cascade"),
    connectionStartedIdx: index("integration_runs_connection_started_idx").on(t.connectionId, t.startedAt),
  })
);

export const externalIds = pgTable(
  "external_ids",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    namespace: varchar("namespace", { length: 96 }).notNull(),
    entity: varchar("entity", { length: 16 }).notNull(),
    externalId: varchar("external_id", { length: 128 }).notNull(),
    localTable: varchar("local_table", { length: 32 }).notNull(),
    localId: integer("local_id"),
    localCode: varchar("local_code", { length: 64 }),
    remoteHash: varchar("remote_hash", { length: 64 }),
    applied: jsonb("applied").default({}).notNull(),
    firstSeenAt: tz("first_seen_at").defaultNow().notNull(),
    lastSeenAt: tz("last_seen_at").defaultNow().notNull(),
    lastSeenRunId: integer("last_seen_run_id"),
    retiredAt: tz("retired_at"),
  },
  (t) => ({
    keyUnique: unique("external_ids_key_unique").on(t.tenantId, t.namespace, t.entity, t.externalId),
    localIdx: index("external_ids_local_idx").on(t.tenantId, t.localTable, t.localId),
  })
);

export const campusRooms = pgTable(
  "campus_rooms",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 64 }).notNull(),
    name: text("name"),
    buildingCode: varchar("building_code", { length: 32 }),
    buildingName: text("building_name"),
    address: text("address"),
    floor: varchar("floor", { length: 16 }),
    lat: numeric("lat", { precision: 9, scale: 6 }),
    lng: numeric("lng", { precision: 9, scale: 6 }),
    seats: integer("seats"),
    usage: varchar("usage", { length: 64 }),
    navUrl: text("nav_url"),
    source: varchar("source", { length: 16 }).notNull(),
    attribution: varchar("attribution", { length: 128 }),
    fetchedAt: tz("fetched_at"),
    createdAt: tz("created_at").defaultNow().notNull(),
    updatedAt: tz("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantCodeUnique: unique("campus_rooms_tenant_code_unique").on(t.tenantId, t.code),
  })
);

// ── Personal TUMonline calendar (docs/integrations/03-spec.md §I3.2) ────────
// Created by scripts/migrations/0070-personal-calendar.js (the real DDL: CHECKs,
// the cascade FKs). Student personal data (C3/C4): url_ciphertext is the
// AES-GCM sealed feed URL (a bearer secret, api/_lib/secretBox.js purpose
// PERSONAL_FEED) and is only ever read by api/_lib/personalCalendar/store.js
// readSealedUrl(); no API response, export or log carries it, the fingerprint
// or uid_hash. Never joined into an admin or aggregate query.
export const personalCalendarSources = pgTable(
  "personal_calendar_sources",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    urlCiphertext: text("url_ciphertext").notNull(),
    urlKeyVersion: smallint("url_key_version").notNull(),
    urlFingerprint: varchar("url_fingerprint", { length: 64 }).notNull(),
    host: varchar("host", { length: 128 }).notNull(),
    status: varchar("status", { length: 12 }).default("pending").notNull(),
    lastError: varchar("last_error", { length: 32 }),
    etag: varchar("etag", { length: 128 }),
    lastModified: varchar("last_modified", { length: 64 }),
    eventCount: integer("event_count").default(0).notNull(),
    lastFetchedAt: tz("last_fetched_at"),
    lastSuccessAt: tz("last_success_at"),
    lastUsedAt: tz("last_used_at").defaultNow().notNull(),
    createdAt: tz("created_at").defaultNow().notNull(),
  },
  (t) => ({
    userTenantUnique: unique("personal_calendar_sources_user_tenant_unique").on(t.userId, t.tenantId),
    tenantIdx: index("personal_calendar_sources_tenant_idx").on(t.tenantId),
    // Target of the events' composite FK, which binds an event to its source's owner.
    ownerUnique: unique("personal_calendar_sources_owner_unique").on(t.id, t.tenantId, t.userId),
  })
);

export const personalCalendarEvents = pgTable(
  "personal_calendar_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    sourceId: integer("source_id").notNull(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    uidHash: varchar("uid_hash", { length: 64 }).notNull(),
    startsAt: tz("starts_at").notNull(),
    endsAt: tz("ends_at").notNull(),
    allDay: boolean("all_day").default(false).notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    location: varchar("location", { length: 128 }),
    status: varchar("status", { length: 12 }).default("confirmed").notNull(),
    kind: varchar("kind", { length: 12 }),
    courseCode: varchar("course_code", { length: 64 }),
    matchKind: varchar("match_kind", { length: 12 }),
  },
  (t) => ({
    // (source, tenant, user) together: an event can only belong to a source of its own student and tenant.
    sourceOwnerFk: foreignKey({
      name: "personal_calendar_events_source_owner_fk",
      columns: [t.sourceId, t.tenantId, t.userId],
      foreignColumns: [personalCalendarSources.id, personalCalendarSources.tenantId, personalCalendarSources.userId],
    }).onDelete("cascade"),
    uidUnique: unique("personal_calendar_events_uid_unique").on(t.sourceId, t.uidHash),
    userIdx: index("personal_calendar_events_user_idx").on(t.tenantId, t.userId, t.startsAt),
  })
);

// ── Public API keys (docs/integrations/03-spec.md §I4.2) ────────────────────
// Created by scripts/migrations/0071-public-api-keys.js (the real DDL: prefix,
// hash, scope and rate CHECKs, the composite usage → key FK). Only key_prefix
// (the public lookup id) and sha256(whole key) are stored; the key is shown
// once. key_hash is never part of a list read (API_KEY_LIST_COLUMNS).
export const apiKeys = pgTable(
  "api_keys",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    keyPrefix: varchar("key_prefix", { length: 24 }).notNull(),
    keyHash: varchar("key_hash", { length: 64 }).notNull(),
    label: text("label").notNull(),
    scopes: jsonb("scopes").default([]).notNull(),
    ratePerMin: integer("rate_per_min").default(60).notNull(),
    dailyCap: integer("daily_cap").default(10000).notNull(),
    createdBy: varchar("created_by", { length: 64 }).notNull(),
    createdAt: tz("created_at").defaultNow().notNull(),
    lastUsedAt: tz("last_used_at"),
    expiresAt: tz("expires_at"),
    revokedAt: tz("revoked_at"),
  },
  (t) => ({
    prefixUnique: unique("api_keys_prefix_unique").on(t.keyPrefix),
    hashUnique: unique("api_keys_hash_unique").on(t.keyHash),
    idTenantUnique: unique("api_keys_id_tenant_unique").on(t.id, t.tenantId),
    tenantIdx: index("api_keys_tenant_idx").on(t.tenantId),
  })
);

export const apiKeyUsageDaily = pgTable(
  "api_key_usage_daily",
  {
    keyId: integer("key_id").notNull(),
    tenantId: integer("tenant_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    requests: integer("requests").default(0).notNull(),
    denied: integer("denied").default(0).notNull(),
  },
  (t) => ({
    pk: primaryKey({ name: "api_key_usage_daily_pkey", columns: [t.keyId, t.day] }),
    keyFk: foreignKey({
      name: "api_key_usage_daily_key_fk",
      columns: [t.keyId, t.tenantId],
      foreignColumns: [apiKeys.id, apiKeys.tenantId],
    }).onDelete("cascade"),
    tenantDayIdx: index("api_key_usage_daily_tenant_day_idx").on(t.tenantId, t.day),
  })
);

// ── Student academic record (SIS import; per-student, tenant-scoped) ──────────
// A student's ACTUAL academic history — modules they have completed / are
// planning / have failed, with grade + EC — imported from a transcript upload
// (Track A) or a Student-Information-System pull (Track B: TUM wbservices /
// MyTimetable). See docs/archive/sis-integration-plan.md Phase 1. Distinct from
// plan_courses, which is aspirational placement (where a course sits in a draft
// plan); this is the ground-truth record the planner reconciles against to mark
// courses completed and recompute EC progress. Grades are sensitive personal
// data, so this is data-minimised: only course code / ec / grade / status
// (+ provenance) — never a raw transcript blob or SIS token.
export const studentRecords = pgTable(
  "student_records",
  {
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Join key to courses.code (T1 mapping verdict — NOT externalId); same
    // varchar(64) width as courses.code / plan_courses.course_code.
    courseCode: varchar("course_code", { length: 64 }).notNull(),
    ec: real("ec"), // nullable — some imported records lack an explicit EC value
    // Nullable + small: grade may be absent for planned/in-progress modules, and
    // scales differ across SIS (e.g. TUM "1.3", TU Delft "8", "pass").
    grade: varchar("grade", { length: 16 }),
    status: studentRecordStatusEnum("status").notNull(),
    source: studentRecordSourceEnum("source").notNull(),
    importedAt: timestamp("imported_at").defaultNow().notNull(),
  },
  (t) => ({
    // Composite PK (mirrors aiDismissedCourses) → idempotent re-import upsert;
    // its (tenant_id, user_id) prefix also serves the "all of this student's
    // records" read, so no separate secondary index is needed.
    pk: primaryKey({ columns: [t.tenantId, t.userId, t.courseCode] }),
  })
);

// ── Sharing (advisor flow) ───────────────────────────────────────────────────

export const shares = pgTable(
  "shares",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    token: varchar("token", { length: 64 }).notNull().unique(),
    advisorEmail: varchar("advisor_email", { length: 255 }),
    comments: jsonb("comments").default([]).notNull(),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    tokenIdx: uniqueIndex("shares_token_idx").on(t.token),
  })
);

// ── Submissions (admin review) + inbox ──────────────────────────────────────

export const submissions = pgTable(
  "submissions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    trackCode: varchar("track_code", { length: 32 }),
    snapshotCourses: jsonb("snapshot_courses"),
    status: submissionStatusEnum("status").default("pending").notNull(),
    // The only FK to users.id that has to survive its referent: a reviewer
    // deleting their account must not delete other students' submissions
    // (CASCADE) and must not block erasure (the NO ACTION default, which 500'd
    // /api/delete-account for every admin who had ever decided a plan). SET
    // NULL keeps the decision — status, decidedAt, decisionNote and
    // comments[].author are denormalised on the row, so the audit trail stays
    // readable without the pointer. Applied by scripts/migrations/0015.
    reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }),
    decisionNote: text("decision_note"),
    comments: jsonb("comments").default([]).notNull(), // [{author, role, text, at, courseCode?}]
    submittedAt: timestamp("submitted_at").defaultNow().notNull(),
    decidedAt: timestamp("decided_at"),
  },
  (t) => ({
    tenantStatusIdx: index("submissions_tenant_status_idx").on(t.tenantId, t.status),
    userStatusIdx: index("submissions_user_status_idx").on(t.userId, t.status),
    planIdx: index("submissions_plan_idx").on(t.planId),
    // Partial unique index — enforces the one-pending-per-student rule at the
    // DB level so concurrent submits can't both slip through the app-level check.
    // Drizzle doesn't generate this automatically; see migration 0008.
  })
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    submissionId: uuid("submission_id").references(() => submissions.id, { onDelete: "cascade" }),
    type: messageTypeEnum("type").default("decision").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    readAt: timestamp("read_at"),
    payload: jsonb("payload"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    userTenantReadIdx: index("messages_user_tenant_read_idx").on(t.userId, t.tenantId, t.readAt),
    userCreatedIdx: index("messages_user_created_idx").on(t.userId, t.createdAt),
  })
);

// ── Self-improving suggestions ───────────────────────────────────────────────

// Raw log of every AI suggestion batch. Used to compute acceptance rates
// (suggested course code seen in subsequent plan saves = accepted, else rejected).
export const aiSuggestions = pgTable(
  "ai_suggestions",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    trackCode: varchar("track_code", { length: 32 }),
    profileCode: varchar("profile_code", { length: 32 }),
    keywords: jsonb("keywords").default([]).notNull(), // string[]
    suggestedCodes: jsonb("suggested_codes").default([]).notNull(), // string[]
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantTimeIdx: index("ai_suggestions_tenant_time_idx").on(t.tenantId, t.createdAt),
    userTimeIdx: index("ai_suggestions_user_time_idx").on(t.userId, t.createdAt),
  })
);

// Aggregated keyword↔course affinity. Updated on every plan save.
// (planCount = times this course appeared in a plan that mentioned this keyword)
// (acceptedCount = times this course was AI-suggested and the student kept it)
// (suggestedCount = times this course was AI-suggested alongside this keyword)
export const courseKeywordAffinity = pgTable(
  "course_keyword_affinity",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    courseCode: varchar("course_code", { length: 64 }).notNull(),
    keyword: varchar("keyword", { length: 64 }).notNull(),
    planCount: integer("plan_count").default(0).notNull(),
    suggestedCount: integer("suggested_count").default(0).notNull(),
    acceptedCount: integer("accepted_count").default(0).notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("course_keyword_uniq").on(t.tenantId, t.courseCode, t.keyword),
    keywordIdx: index("course_keyword_kw_idx").on(t.tenantId, t.keyword),
    courseIdx: index("course_keyword_course_idx").on(t.tenantId, t.courseCode),
  })
);

// ── AI per-student negative feedback (H5) ─────────────────────────────────────
// Explicit "not interested" signal per (tenant, student, course) — before this
// table, rejection was only ever inferred from the absence of an accept, and
// "Regenerate" could re-surface a course the student just dismissed. Read by
// api/_lib/assembleContext.js (merged into the effective excludeCodes for the
// request) and api/_lib/courseRetrieval.js (retrieval-penalty scoring);
// written by api/ai-feedback.js. Anonymous students never get a row here —
// the client falls back to a localStorage-only dismiss list instead.
export const aiDismissedCourses = pgTable(
  "ai_dismissed_courses",
  {
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    courseCode: varchar("course_code", { length: 64 }).notNull(),
    dismissedAt: timestamp("dismissed_at").defaultNow().notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tenantId, t.userId, t.courseCode] }),
    // Fast lookup: all of this student's dismissed codes for this tenant —
    // the read path assembleContext.js hits on every suggestion request.
    userTenantIdx: index("ai_dismissed_courses_user_tenant_idx").on(t.userId, t.tenantId),
  })
);

// ── Analytics / rate limiting ────────────────────────────────────────────────

export const events = pgTable(
  "events",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    anonId: varchar("anon_id", { length: 64 }),
    // Client-minted session id (30-min rolling inactivity, 24 h hard cap) —
    // see src/lib/sessionId.js. Makes SQL-side funnels, drop-off and
    // session-duration queries possible without going through PostHog. Added
    // by scripts/migrations/0025-events-session-id.js, which ran against
    // production BEFORE this line was declared: drizzle's select() enumerates
    // every declared column, so declaring it first would have 500'd every
    // query against `events`.
    sessionId: varchar("session_id", { length: 64 }),
    type: varchar("type", { length: 64 }).notNull(),
    payload: jsonb("payload").default({}).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // Denormalised: this identity's (userId or anonId, scoped to tenant) very
    // first event timestamp, copied onto every row at write time. Lets the
    // coordinator dashboard compute new-vs-returning counts in a single
    // aggregate query instead of a self-join. Only populated for client
    // events written via /api/analytics — server-side events (ai_call,
    // plan_created) never set it, so don't rely on it for those types.
    firstSessionAt: timestamp("first_session_at"),
  },
  (t) => ({
    typeIdx: index("events_type_idx").on(t.type),
    // Covers cross-tenant time-window scans filtered by type (e.g. the owner
    // hub's DAU/MAU and month-of-ai_call aggregates) that events_type_idx
    // alone would force into a full scan of every row of that type — added in
    // scripts/migrations/0003-events-type-created-index.js.
    typeCreatedIdx: index("events_type_created_idx").on(t.type, t.createdAt),
    tenantTimeIdx: index("events_tenant_time_idx").on(t.tenantId, t.createdAt),
    userTimeIdx: index("events_user_time_idx").on(t.userId, t.createdAt),
    anonTimeIdx: index("events_anon_time_idx").on(t.anonId, t.createdAt),
    tenantAnonTimeIdx: index("events_tenant_anon_time_idx").on(t.tenantId, t.anonId, t.createdAt),
    // Mirrors tenantAnonTimeIdx for the other identity dimension: tenant_id
    // leads because every analytics read here is tenant-scoped, session_id
    // groups the session, created_at orders within it and serves the time
    // window every funnel query carries.
    tenantSessionTimeIdx: index("events_tenant_session_time_idx").on(t.tenantId, t.sessionId, t.createdAt),
  })
);

// ── AI response cache ─────────────────────────────────────────────────────────

export const aiResponseCache = pgTable(
  "ai_response_cache",
  {
    cacheKey: varchar("cache_key", { length: 64 }).primaryKey(),
    tenantId: integer("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    response: jsonb("response").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    tenantIdx: index("ai_response_cache_tenant_idx").on(t.tenantId),
    createdAtIdx: index("ai_response_cache_created_at_idx").on(t.createdAt),
  })
);

// ── Self-healing / auto-remediation ───────────────────────────────────────────

export const incidents = pgTable(
  "incidents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // Nullable: infra-level incidents (e.g. bad deploy, global outage) aren't
    // scoped to a single tenant.
    tenantId: integer("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
    scope: incidentScopeEnum("scope").notNull(),
    classification: text("classification"),
    severity: incidentSeverityEnum("severity").default("low").notNull(),
    status: incidentStatusEnum("status").default("open").notNull(),
    errorSignature: text("error_signature"),
    autoActionTaken: jsonb("auto_action_taken").default([]).notNull(), // [{at, action, detail}]
    reportMd: text("report_md"),
    firstSeen: timestamp("first_seen").defaultNow().notNull(),
    lastSeen: timestamp("last_seen").defaultNow().notNull(),
    count: integer("count").default(1).notNull(),
    watchUntil: timestamp("watch_until"),
    // Mutual-exclusion lease for overlapping watch ticks (healing pipeline).
    leaseUntil: timestamp("lease_until"),
    samples: jsonb("samples").default([]).notNull(),
    resolvedAt: timestamp("resolved_at"),
    // Prod deploy SHA at incident-open time — rollback target if the fix regresses.
    deploySha: text("deploy_sha"),
    fixDeploySha: text("fix_deploy_sha"),
    prUrl: text("pr_url"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => ({
    statusIdx: index("incidents_status_idx").on(t.status),
    tenantCreatedIdx: index("incidents_tenant_created_idx").on(t.tenantId, t.createdAt),
    // Partial unique index — only one open (non-terminal) incident per
    // fingerprint at a time. Drizzle's uniqueIndex() builder can't express the
    // WHERE clause, so this generates a plain unique index and the migration
    // is hand-edited to add "WHERE status NOT IN ('resolved','escalated')",
    // mirroring migration 0008 (see db/migrations/0013).
    fingerprintIdx: uniqueIndex("incidents_fingerprint_idx").on(t.fingerprint),
  })
);

// ── Growth engine (owner-only CRM-lite; docs/archive/growth-engine-plan.md Phase A) ─

// Platform-level (no tenant_id) — universities as customers, not tenant data.
// Owner-gated only, same as the rest of api/owner/*.
export const leads = pgTable(
  "leads",
  {
    id: serial("id").primaryKey(),
    org: text("org").notNull(),
    contactName: text("contact_name"),
    email: varchar("email", { length: 255 }),
    role: text("role"),
    source: varchar("source", { length: 16 }).default("manual").notNull(), // 'manual'|'inbound'
    stage: leadStageEnum("stage").default("prospect").notNull(),
    notes: text("notes"),
    lastTouchAt: timestamp("last_touch_at"),
    nextAction: text("next_action"),
    nextActionDue: timestamp("next_action_due"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    stageIdx: index("leads_stage_idx").on(t.stage),
    nextActionDueIdx: index("leads_next_action_due_idx").on(t.nextActionDue),
    // Partial unique index — one row per email, NULLs excluded. Drizzle's
    // uniqueIndex() builder can't express the WHERE clause, so this
    // generates a plain unique index; migration 0011 issues the real
    // "WHERE email IS NOT NULL" DDL directly, mirroring incidents_fingerprint_idx
    // above and migration 0008/db/migrations/0013's precedent.
    emailUniqueIdx: uniqueIndex("leads_email_unique_idx").on(t.email),
  })
);

// Agent-proposed outreach — draft-only by construction (no send capability
// anywhere in the growth agent's tools, see api/_lib/growthTools.js).
// Approval opens a Gmail compose link; nothing here is ever sent server-side.
export const growthDrafts = pgTable(
  "growth_drafts",
  {
    id: serial("id").primaryKey(),
    kind: growthDraftKindEnum("kind").notNull(),
    leadId: integer("lead_id").references(() => leads.id, { onDelete: "cascade" }),
    subject: text("subject"),
    body: text("body").notNull(),
    status: growthDraftStatusEnum("status").default("proposed").notNull(),
    meta: jsonb("meta").default({}).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    decidedAt: timestamp("decided_at"),
    // ── kind='linkedin' scheduling (migration 0018) ──────────────────────────
    // Written by a HUMAN in /owner (scheduledFor, and publishedAt/externalId
    // via action=draft-published) and by the LOCAL publisher scripts/social.mjs
    // (publishedAt/externalId/publishError).
    //
    // The deployed app can record that a post went out; it cannot make one go
    // out. draft-published exists because scripts/social.mjs cannot reach a
    // Company Page — that needs the Community Management API, which LinkedIn
    // only grants to a registered company — so page posts are published by hand
    // and something has to stamp published_at. The LinkedIn credential still
    // lives only in .env.local, exactly like the Gmail token in
    // scripts/outreach.mjs, so the "no outbound capability in prod" rule
    // survives intact: no code path in the deployment talks to LinkedIn.
    scheduledFor: timestamp("scheduled_for"),
    publishedAt: timestamp("published_at"),
    externalId: text("external_id"),
    publishError: text("publish_error"),
  },
  (t) => ({
    statusIdx: index("growth_drafts_status_idx").on(t.status, t.createdAt),
    leadIdx: index("growth_drafts_lead_idx").on(t.leadId),
    // The local publisher's work queue. Plain placeholder for db:push —
    // migration 0018 issues the real partial DDL ("where kind = 'linkedin' and
    // status = 'approved' and published_at is null"), which Drizzle's builder
    // can't express. Declared here so a future db:push sees the index exists
    // and doesn't propose dropping it, same precedent as leads.emailUniqueIdx.
    publishQueueIdx: index("growth_drafts_publish_queue_idx").on(t.scheduledFor),
  })
);

// One row per week — the growth agent's cron output (funnel narrative +
// metrics snapshot). `weekStart` unique so a re-run of growth-scan for the
// same week upserts rather than duplicating.
export const growthReports = pgTable("growth_reports", {
  id: serial("id").primaryKey(),
  weekStart: date("week_start", { mode: "string" }).notNull().unique(),
  reportText: text("report_text").notNull(),
  metrics: jsonb("metrics").default({}).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Prospect Scout (owner-only, on-demand two-stage prospecting agent) ─────
// Separate from growth_drafts/leads' own agent flow (the old Phase-3
// research_prospects/propose_prospect tools, now removed from growthTools.js
// — see api/_lib/prospectScoutTools.js's header comment). This is org+TRACK
// granularity, worldwide/any-institution-type, and deliberately allows named
// contact info (a reversal of Phase 3's GDPR-narrow design, done properly —
// see growthPlaybook.js and the GDPR paragraph in src/pages/Legal.jsx).
// Platform-level (no tenant_id), owner-gated only, same as leads/growth_drafts.
export const prospectScoutStatusEnum = pgEnum("prospect_scout_status", [
  "spotted",
  "researched",
  "approved",
  "dismissed",
]);

export const prospectScouts = pgTable(
  "prospect_scouts",
  {
    id: serial("id").primaryKey(),
    org: varchar("org", { length: 255 }).notNull(),
    track: varchar("track", { length: 255 }).notNull(),
    // university | specialization_school | professional_school | other — free
    // text, not an enum: the ICP is deliberately "every educational system",
    // an enum would need constant widening.
    institutionType: varchar("institution_type", { length: 64 }),
    country: varchar("country", { length: 128 }),
    region: varchar("region", { length: 32 }),
    electiveRationale: text("elective_rationale").notNull(),
    electiveEvidenceUrls: jsonb("elective_evidence_urls").default([]).notNull(),
    confidence: varchar("confidence", { length: 8 }).default("medium").notNull(),
    // ── Mined curriculum evidence (migration 0023) ──────────────────────────
    // Written by .claude/agents/prospect-track-miner.md via
    // scripts/scouts-write.mjs, never by production spot_track — all nullable,
    // so a row spotted by the Gemini pipeline stays valid with every one unset.
    // These exist so stage 2 stops re-deriving curriculum facts with the search
    // budget it needs for finding a contact.
    //
    // The faculty the track sits under. The product's own course model has no
    // faculty concept (scripts/catalogues/SCHEMA.md) — this is here because
    // staff directories are organised by faculty, so it is what points
    // find_contact at the right page.
    faculty: varchar("faculty", { length: 255 }),
    // ECTS | CATS | us_semester_hours | au_units | other — free text, not an
    // enum, same reasoning as institutionType above: the ICP is every
    // educational system worldwide and an enum would need constant widening.
    // Without this a US "12 credits" silently compares against "12 ECTS".
    creditSystem: varchar("credit_system", { length: 32 }),
    // Raw native values, so an email can quote the programme's own numbers in
    // the programme's own unit.
    totalCredits: real("total_credits"),
    electiveCredits: real("elective_credits"),
    // (elective + free choice) / total, 0..1 — the cross-system comparable.
    // Range is enforced in scripts/scouts-write.mjs rather than by a check
    // constraint, so a bad row is rejected with a readable reason.
    electiveShare: real("elective_share"),
    // low | medium | high. The signal that actually predicts fit: 60% electives
    // with no rules is a student picking freely and feeling no pain; 40% with
    // interacting prerequisite chains, block minimums and cross-faculty caps is
    // planning hell, and that is the buyer.
    constraintComplexity: varchar("constraint_complexity", { length: 16 }),
    // coordinator | advisor | central_it — which buyer persona the mined
    // evidence points at. Drives find_contact's roleHint
    // (prospectScoutTools.js) instead of its generic default.
    buyerHint: varchar("buyer_hint", { length: 32 }),

    // ── Stage-2 collision flag (migration 0024) ─────────────────────────────
    // Set when this row's contact resolves to an inbox another row already
    // targets — two tracks of one programme, or two programmes sharing one
    // coordinator. Both rows keep a full draft, but only the referenced one
    // may be sent; this one holds a reserve angle for a second touch.
    //
    // Without this column the flag existed only in report_md prose, and /owner
    // showed twelve rows across five shared inboxes as independently
    // approvable — five of them one person. Nullable: the overwhelming majority
    // of rows are not duplicates, and a row spotted before this column existed
    // stays valid with it unset.
    duplicateOfScoutId: integer("duplicate_of_scout_id"),

    // Contact minimisation: only these four fields exist. If a value has no
    // column here, the model has nowhere to put it even if it finds it — see
    // find_contact's schema in prospectScoutTools.js.
    contactName: varchar("contact_name", { length: 255 }),
    contactRole: varchar("contact_role", { length: 255 }),
    contactEmail: varchar("contact_email", { length: 255 }),
    // Required whenever contactName/contactEmail is set — traceability, not
    // optional. Enforced in prospectScoutTools.js's write_report_and_draft and
    // again in api/owner/growth.js's handleScoutDecide.
    contactSourceUrl: text("contact_source_url"),
    reportMd: text("report_md"),
    emailDraftSubject: varchar("email_draft_subject", { length: 255 }),
    emailDraftBody: text("email_draft_body"),
    status: prospectScoutStatusEnum("status").default("spotted").notNull(),
    leadId: integer("lead_id").references(() => leads.id),
    spottedAt: timestamp("spotted_at").defaultNow().notNull(),
    researchedAt: timestamp("researched_at"),
    decidedAt: timestamp("decided_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    statusIdx: index("prospect_scouts_status_idx").on(t.status, t.spottedAt),
    leadIdx: index("prospect_scouts_lead_idx").on(t.leadId),
    // THE dedupe key — "don't propose the same (org, track) twice". Drizzle's
    // uniqueIndex() builder can't express a lower()-functional index, so this
    // is a plain placeholder for db:push/introspection; migration 0013 issues
    // the real "on (lower(org), lower(track))" DDL directly — same precedent
    // as leads.emailUniqueIdx above (migration 0011) and
    // incidents.fingerprintIdx.
    orgTrackUniqueIdx: uniqueIndex("prospect_scouts_org_track_idx").on(t.org, t.track),
  })
);

// ── Prospect People (stage 3 — the named humans behind a spotted track) ─────
// prospect_scouts carries exactly ONE contact and stage 2 will settle for a
// generic programme-office mailbox; this table is the depth pass — many named
// people per institution, tier-ranked by curriculum authority, so a cold email
// can actually be addressed to the person who owns the elective rules.
// Written by .claude/agents/prospect-people.md via scripts/people-write.mjs.
// Platform-level (no tenant_id), owner-gated only, same as the tables above.
//
// Tier meanings (the agent's own taxonomy, kept as data not an enum because the
// title vocabulary differs per country — see the agent file):
//   A = owns the curriculum (Programme Director, Studiendekan, Opleidingsdirecteur)
//   B = runs it day to day (Programme/Course Coordinator, Studieadviseur)
//   C = institutional systems (Curriculum Manager, Registrar, SIS Manager)
//   D = governance committees (Examencommissie, Prüfungsausschuss) — never emailed
export const prospectPersonStatusEnum = pgEnum("prospect_person_status", [
  "found",
  "approved",
  "rejected",
  "queued",
  "contacted",
]);

export const prospectPeople = pgTable(
  "prospect_people",
  {
    id: serial("id").primaryKey(),
    // Nullable + ON DELETE SET NULL: a person can be found before their track is
    // spotted, and dismissing a scout shouldn't destroy a verified human.
    scoutId: integer("scout_id").references(() => prospectScouts.id, { onDelete: "set null" }),
    fullName: varchar("full_name", { length: 255 }).notNull(),
    // Verbatim, in the source language ("Studiengangskoordinator"), never
    // translated on write — roleCanonical carries the normalised English label.
    roleTitle: varchar("role_title", { length: 255 }).notNull(),
    roleTier: varchar("role_tier", { length: 1 }).notNull(), // 'A'|'B'|'C'|'D'
    roleCanonical: varchar("role_canonical", { length: 128 }),
    orgName: varchar("org_name", { length: 255 }).notNull(),
    orgCountry: varchar("org_country", { length: 128 }),
    department: varchar("department", { length: 255 }),
    // Only ever a published institutional address. Constructing one from a name
    // pattern is forbidden in the agent prompt and rejected in people-write.mjs:
    // bounces damage the sending reputation scripts/outreach.mjs runs on.
    email: varchar("email", { length: 255 }),
    emailSource: varchar("email_source", { length: 32 }), // staff_page|faculty_pdf|course_page|regulation_pdf
    // From a search-engine index snippet only. Fetching linkedin.com is a ToS
    // breach and returns HTTP 999 to datacenter IPs anyway.
    linkedinUrl: text("linkedin_url"),
    // Required, always: the GDPR legitimate-interest record for storing a named
    // individual. Enforced in people-write.mjs, not just by NOT NULL.
    sourceUrl: text("source_url").notNull(),
    // The quoted line from sourceUrl that proves the role — what a human reads
    // when deciding whether to trust the row.
    evidence: text("evidence"),
    confidence: numeric("confidence", { precision: 3, scale: 2 }),
    status: prospectPersonStatusEnum("status").default("found").notNull(),
    notes: text("notes"),
    foundAt: timestamp("found_at").defaultNow().notNull(),
    decidedAt: timestamp("decided_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => ({
    statusIdx: index("prospect_people_status_idx").on(t.status, t.foundAt),
    scoutIdx: index("prospect_people_scout_idx").on(t.scoutId),
    tierIdx: index("prospect_people_tier_idx").on(t.roleTier),
    // Both of these are plain placeholders for db:push — migration 0017 issues
    // the real functional/partial DDL (lower(full_name), lower(org_name)) and
    // (lower(email)) WHERE email IS NOT NULL, same precedent as
    // prospect_scouts.orgTrackUniqueIdx and leads.emailUniqueIdx.
    nameOrgUniqueIdx: uniqueIndex("prospect_people_name_org_idx").on(t.fullName, t.orgName),
    emailUniqueIdx: uniqueIndex("prospect_people_email_idx").on(t.email),
  })
);

// ── AI billing actuals (Google Cloud Billing BigQuery export sync) ──────────
// One row per (Pacific invoice day, SKU). The billing cron and owner-page
// feature that synced/read this table were removed 2026-09-01; the table is
// orphaned (no writer, no reader) pending a decision on whether to drop it.
// Platform-level (no tenant_id); cost/credits are in the billing account currency.
export const aiBillingDaily = pgTable(
  "ai_billing_daily",
  {
    id: serial("id").primaryKey(),
    day: date("day", { mode: "string" }).notNull(), // Google Pacific invoice day
    service: text("service").notNull(),
    sku: text("sku").notNull(),
    skuId: varchar("sku_id", { length: 32 }).notNull(),
    cost: numeric("cost", { precision: 12, scale: 6 }).notNull(),
    credits: numeric("credits", { precision: 12, scale: 6 }).default("0").notNull(),
    currency: varchar("currency", { length: 8 }).notNull(),
    usageAmount: numeric("usage_amount", { precision: 20, scale: 2 }),
    usageUnit: text("usage_unit"),
    syncedAt: timestamp("synced_at").defaultNow().notNull(),
  },
  (t) => ({
    dayIdx: index("ai_billing_daily_day_idx").on(t.day),
    daySkuIdx: uniqueIndex("ai_billing_daily_day_sku_idx").on(t.day, t.skuId),
  })
);
