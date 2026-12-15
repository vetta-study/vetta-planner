#!/usr/bin/env node
// Register and switch LTI 1.3 platforms (Moodle, Brightspace) — integrations
// spec docs/integrations/03-spec.md §I5.8. Founder-run; the only writer of
// lti_platforms.
//
// Usage:
//   node scripts/lti-platform.mjs register --tenant tum --slug tum-moodle \
//        --issuer https://moodle.tum.de --client-id <id> --deployment <id> [--deployment <id> …] \
//        --auth-url https://moodle.tum.de/mod/lti/auth.php --jwks-url https://moodle.tum.de/mod/lti/certs.php \
//        [--token-url https://moodle.tum.de/mod/lti/token.php] --frame-origin https://moodle.tum.de \
//        [--email-domain tum.de --email-domain mytum.de] [--link-by-email] [--name-en "TUM Moodle"] \
//        [--name-de "TUM-Moodle"] [--test] [--live]
//   node scripts/lti-platform.mjs status --tenant tum --slug tum-moodle --to live|off [--live]
//   node scripts/lti-platform.mjs list --tenant tum
//
// Dry run by default; --live writes and prints `select current_database()`
// first. A new platform is always created `off`; `status --to live` turns it
// on (and the tenant still needs featureFlags.lti = true, flipped with
// /tenant-flag after the university's written OK). Refuses an ID-account
// (pseudonymousStudents) tenant (v1 scope) and `--test` against production.
// Nothing secret is entered here: an LTI platform has no shared secret.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { toRows } from "../api/_lib/admin/shared.js";
import { getDb } from "../db/client.js";
import { currentDatabase, tenantBySlug } from "./lib/pseudonymous-ops.mjs";

const VALUE_FLAGS = new Set([
  "tenant",
  "slug",
  "issuer",
  "client-id",
  "auth-url",
  "jwks-url",
  "token-url",
  "name-en",
  "name-de",
  "to",
]);
const LIST_FLAGS = new Set(["deployment", "frame-origin", "email-domain"]);
const BOOL_FLAGS = new Set(["link-by-email", "test", "live"]);
// The production Neon endpoint (AGENTS.md); a --test platform must never land there.
const PRODUCTION_DB_HINT = "ep-prod-example";

// --link-by-email trusts the platform's `email` claim, which is the LMS
// profile field. Where students can edit that field, one student can claim
// another's address and be signed in as them. The server limits auto-link to
// plain student accounts (api/_lib/lti/identity.js), but only the platform
// admin can confirm the field is locked.
export const LINK_BY_EMAIL_WARNING =
  "[lti-platform] WARNING --link-by-email: a launch whose email claim matches a student's verified Vetta " +
  "address signs in as that student without a password. Enable it ONLY after the platform admin confirms " +
  "users cannot change their own email (Moodle: email field locked by the SSO auth plugin, or " +
  "emailchangeconfirmation on). Advisors and admins are never auto-linked.";

/** Pure: argv → { command, flags } or { error }. List flags repeat. */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = { deployment: [], "frame-origin": [], "email-domain": [] };
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i].startsWith("--") ? rest[i].slice(2) : null;
    if (name && BOOL_FLAGS.has(name)) flags[name] = true;
    else if (name && VALUE_FLAGS.has(name)) flags[name] = rest[++i];
    else if (name && LIST_FLAGS.has(name)) flags[name].push(rest[++i]);
    else return { error: `unknown argument ${rest[i]}` };
  }
  return { command, flags };
}

const isHttpsUrl = (v) => {
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return false;
  }
};
const isHttpsOrigin = (v) => isHttpsUrl(v) && new URL(v).origin === v;
const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** Pure: every problem with a registration, or []. */
export function validateRegistration(f) {
  const errors = [];
  if (!/^[a-z0-9-]{1,48}$/.test(f.slug ?? "")) errors.push("--slug: lower-case letters, digits, '-', ≤ 48");
  if (!f.tenant) errors.push("--tenant is required");
  for (const k of ["issuer", "auth-url", "jwks-url"]) if (!isHttpsUrl(f[k])) errors.push(`--${k} must be an https URL`);
  // The keyset fetch refuses an explicit port or userinfo at launch time
  // (platformKeys.js); refuse it here so a bad URL fails at registration.
  if (isHttpsUrl(f["jwks-url"])) {
    const u = new URL(f["jwks-url"]);
    if (u.port || u.username || u.password) errors.push("--jwks-url must not carry a port or user:password@");
  }
  if (f["token-url"] !== undefined && !isHttpsUrl(f["token-url"])) errors.push("--token-url must be an https URL");
  if (!f["client-id"] || f["client-id"].length > 255) errors.push("--client-id is required (≤ 255)");
  if (f.deployment.length === 0 || f.deployment.some((d) => !d || d.length > 255)) {
    errors.push("--deployment is required (repeat for several)");
  }
  if (f["frame-origin"].length === 0 || !f["frame-origin"].every(isHttpsOrigin)) {
    errors.push("--frame-origin must be one or more https origins without a path (e.g. https://moodle.tum.de)");
  }
  if (!f["email-domain"].every((d) => DOMAIN_RE.test(d ?? "")))
    errors.push("--email-domain must be lower-case domains");
  if (f["link-by-email"] && f["email-domain"].length === 0)
    errors.push("--link-by-email needs at least one --email-domain");
  return errors;
}

/** Pure: may a --test platform be written to this database? */
export function refusesTestPlatform({ flags, env }) {
  if (!flags.test) return false;
  return env.VERCEL_ENV === "production" || String(env.DATABASE_URL ?? "").includes(PRODUCTION_DB_HINT);
}

function platformRow(f, tenantId) {
  const displayName = {};
  if (f["name-en"]) displayName.en = f["name-en"];
  if (f["name-de"]) displayName.de = f["name-de"];
  return {
    tenantId,
    slug: f.slug,
    isTest: f.test === true,
    displayName,
    issuer: f.issuer,
    clientId: f["client-id"],
    deploymentIds: f.deployment,
    authLoginUrl: f["auth-url"],
    jwksUrl: f["jwks-url"],
    tokenUrl: f["token-url"] ?? null,
    frameOrigins: f["frame-origin"],
    allowedEmailDomains: f["email-domain"],
    linkByEmail: f["link-by-email"] === true,
  };
}

async function liveTenant(d, slug) {
  const tenant = await d.store.tenantBySlug(slug);
  if (!tenant) return { error: `unknown tenant "${slug}"` };
  if (tenant.featureFlags?.pseudonymousStudents === true) {
    return { error: `tenant "${slug}" is an ID-account (pseudonymous) tenant — LTI is not offered there in v1` };
  }
  return { tenant };
}

async function register({ flags }, d) {
  const errors = validateRegistration(flags);
  if (errors.length) return d.fail(errors.join("\n"));
  if (refusesTestPlatform({ flags, env: d.env })) return d.fail("--test refused: this is the production database");
  const { tenant, error } = await liveTenant(d, flags.tenant);
  if (error) return d.fail(error);
  const row = platformRow(flags, tenant.id);
  d.print(`[lti-platform] ${flags.live ? "LIVE" : "DRY RUN"} register (status off):\n${JSON.stringify(row, null, 2)}`);
  if (row.linkByEmail) d.print(LINK_BY_EMAIL_WARNING);
  if (!flags.live) return 0;
  d.print(`[lti-platform] current_database(): ${await d.store.currentDatabase()}`);
  const id = await d.store.insertPlatform(row);
  if (!id) return d.fail("not written: (tenant, slug) or (issuer, client-id) is already registered");
  d.print(`[lti-platform] registered id=${id}. Next: status --to live, then /tenant-flag ${flags.tenant} lti true.`);
  return 0;
}

async function setStatus({ flags }, d) {
  if (!["live", "off"].includes(flags.to)) return d.fail("--to must be live or off");
  const { tenant, error } = await liveTenant(d, flags.tenant);
  if (error) return d.fail(error);
  d.print(`[lti-platform] ${flags.live ? "LIVE" : "DRY RUN"} ${flags.tenant}/${flags.slug} → ${flags.to}`);
  if (flags.to === "live" && tenant.featureFlags?.lti !== true) {
    d.print(`[lti-platform] note: featureFlags.lti is not true on "${flags.tenant}" — launches stay 404 until it is.`);
  }
  if (!flags.live) return 0;
  d.print(`[lti-platform] current_database(): ${await d.store.currentDatabase()}`);
  const n = await d.store.setStatus(tenant.id, flags.slug, flags.to);
  return n ? 0 : d.fail(`no platform "${flags.slug}" on tenant "${flags.tenant}"`);
}

async function list({ flags }, d) {
  const { tenant, error } = await liveTenant(d, flags.tenant);
  if (error) return d.fail(error);
  d.print(JSON.stringify(await d.store.listPlatforms(tenant.id), null, 2));
  return 0;
}

const HANDLERS = { register, status: setStatus, list };

/** Entry point with every side effect injected. Returns the exit code. */
export async function run(argv, deps) {
  const d = {
    ...deps,
    fail: (msg) => {
      deps.printError(`[lti-platform] ${msg}`);
      return 1;
    },
  };
  const opts = parseArgs(argv);
  if (opts.error) return d.fail(opts.error);
  if (!Object.hasOwn(HANDLERS, opts.command ?? "")) {
    return d.fail("usage: register|status|list … (see the header of scripts/lti-platform.mjs)");
  }
  return HANDLERS[opts.command](opts, d);
}

/** The real store. Every write names tenant_id; jsonb arrays are bound as JSON text. */
export function makeStore(db) {
  const j = (v) => JSON.stringify(v);
  return {
    currentDatabase: () => currentDatabase(db),
    tenantBySlug: (slug) => tenantBySlug(db, slug),
    insertPlatform: async (r) =>
      toRows(
        await db.execute(sql`
          insert into lti_platforms (tenant_id, slug, status, is_test, display_name, issuer, client_id,
            deployment_ids, auth_login_url, jwks_url, token_url, frame_origins, allowed_email_domains, link_by_email)
          values (${r.tenantId}, ${r.slug}, 'off', ${r.isTest}, ${j(r.displayName)}::jsonb, ${r.issuer}, ${r.clientId},
            ${j(r.deploymentIds)}::jsonb, ${r.authLoginUrl}, ${r.jwksUrl}, ${r.tokenUrl}, ${j(r.frameOrigins)}::jsonb,
            ${j(r.allowedEmailDomains)}::jsonb, ${r.linkByEmail})
          on conflict do nothing
          returning id
        `)
      )[0]?.id ?? null,
    setStatus: async (tenantId, slug, status) =>
      toRows(
        await db.execute(sql`
          update lti_platforms set status = ${status}, updated_at = now()
          where tenant_id = ${tenantId} and slug = ${slug}
          returning id
        `)
      ).length,
    listPlatforms: async (tenantId) =>
      toRows(
        await db.execute(sql`
          select id, slug, status, is_test, issuer, client_id, deployment_ids, frame_origins,
                 allowed_email_domains, link_by_email, updated_at
          from lti_platforms where tenant_id = ${tenantId} order by slug
        `)
      ),
  };
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  run(process.argv.slice(2), {
    store: makeStore(getDb()),
    env: process.env,
    print: (m) => console.log(m),
    printError: (m) => console.error(m),
  })
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error("[lti-platform] failed:", err?.message ?? err);
      process.exit(1);
    });
}
