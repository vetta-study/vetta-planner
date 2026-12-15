// lti_platforms reads (integrations spec §I5.2, §I5.3, §I5.9). The platform
// row is the ONLY way a launch picks a tenant: login finds it by
// (issuer, client_id) — unique across all tenants — and every later step
// reloads it by (id, tenant_id) from the server-side transaction row. Read per
// request with an explicit column list and the tenant's flags joined in, so
// `status = 'off'` or flipping the tenant's `lti` flag off takes effect at once.

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { clerkIsDevInstance, usesProductionDatabase } from "../sso/providers.js";
import { isProduction } from "../sso/spEntities.js";
import { subjectKeyEnvName } from "../sso/subjectHash.js";
import { CURRENT_LTI_SUBJECT_KEY_VERSION, LTI_SUBJECT_KEY_PREFIX } from "./identity.js";
import { currentSigningKey, LtiKeyMissing } from "./keys.js";

const COLUMNS = sql`
  p.id, p.tenant_id, p.slug, p.status, p.is_test, p.display_name, p.issuer, p.client_id,
  p.deployment_ids, p.auth_login_url, p.jwks_url, p.frame_origins, p.allowed_email_domains,
  p.link_by_email, t.slug as tenant_slug, t.feature_flags as tenant_flags, t.branding as tenant_branding
`;

const arrayOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
const objectOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

function mapRow(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    tenantId: Number(r.tenant_id),
    slug: r.slug,
    status: r.status,
    isTest: r.is_test === true,
    displayName: objectOf(r.display_name),
    issuer: r.issuer,
    clientId: r.client_id,
    deploymentIds: arrayOf(r.deployment_ids),
    authLoginUrl: r.auth_login_url,
    jwksUrl: r.jwks_url,
    frameOrigins: arrayOf(r.frame_origins),
    allowedEmailDomains: arrayOf(r.allowed_email_domains).map((d) => d.toLowerCase()),
    linkByEmail: r.link_by_email === true,
    tenant: {
      id: Number(r.tenant_id),
      slug: r.tenant_slug,
      flags: objectOf(r.tenant_flags),
      branding: objectOf(r.tenant_branding),
    },
  };
}

/**
 * May this platform launch right now? Fails closed: status 'live'; the
 * tenant's `lti` flag exactly true; never an ID-account (pseudonymous) tenant
 * (v1 scope); a test platform never in production and never against a
 * production Clerk instance (its keys may be public — register CTL-32 reasoning);
 * and every secret the flow needs present — the current LTI_SUBJECT_KEY_V<n>
 * (CURRENT_LTI_SUBJECT_KEY_VERSION, independent of the SSO key family)
 * (hashes the `sub` at launch) and a usable LTI_TOOL_KEY_CURRENT (signs deep
 * linking responses, backs the JWKS the platform was registered with) — so a
 * half-configured tool stays as dark as an unknown one (the same 404) instead
 * of failing mid-launch. Same rule as the university login's isUsable
 * (api/_lib/sso/providers.js).
 */
export function isPlatformUsable(platform, { env = process.env } = {}) {
  if (!platform || platform.status !== "live") return false;
  if (platform.tenant.flags.lti !== true || platform.tenant.flags.pseudonymousStudents === true) return false;
  // Same three conditions as the SSO test-IdP gate: a preview wired to the
  // production database must not write lti_identities from a test platform.
  if (platform.isTest && (isProduction(env) || !clerkIsDevInstance(env) || usesProductionDatabase(env))) return false;
  if (platform.deploymentIds.length === 0) return false;
  return secretsConfigured(env);
}

function secretsConfigured(env) {
  if (!env[subjectKeyEnvName(CURRENT_LTI_SUBJECT_KEY_VERSION, LTI_SUBJECT_KEY_PREFIX)]) return false;
  try {
    currentSigningKey(env);
    return true;
  } catch (err) {
    if (err instanceof LtiKeyMissing) return false;
    throw err;
  }
}

/**
 * Login initiation: the usable platform for (issuer, client_id). Without a
 * client_id only an issuer with exactly one USABLE platform resolves; rows
 * that are off or dark never count, so they stay indistinguishable from
 * "unknown" (the same 404).
 * @returns {Promise<{platform}|{ambiguous: true}|null>}
 */
export async function findPlatformForLogin(db, { issuer, clientId }, opts) {
  if (typeof issuer !== "string" || !issuer.startsWith("https://") || issuer.length > 512) return null;
  const byClient = typeof clientId === "string" && clientId.length > 0 && clientId.length <= 255;
  if (clientId !== undefined && clientId !== "" && !byClient) return null;
  const res = await db.execute(sql`
    select ${COLUMNS} from lti_platforms p join tenants t on t.id = p.tenant_id
    where p.issuer = ${issuer} ${byClient ? sql`and p.client_id = ${clientId}` : sql``}
    order by p.id
    limit 20
  `);
  const usable = toRows(res)
    .map(mapRow)
    .filter((p) => isPlatformUsable(p, opts));
  if (usable.length > 1) return { ambiguous: true };
  return usable.length === 1 ? { platform: usable[0] } : null;
}

/** Reload by (id, tenant_id) from a transaction row; null unless still usable. */
export async function findPlatformById(db, tenantId, platformId, opts) {
  const res = await db.execute(sql`
    select ${COLUMNS} from lti_platforms p join tenants t on t.id = p.tenant_id
    where p.id = ${platformId} and p.tenant_id = ${tenantId}
    limit 1
  `);
  const platform = mapRow(toRows(res)[0]);
  return isPlatformUsable(platform, opts) ? platform : null;
}

/** { en, de } from display_name, nothing else (the completion page shows it). */
export function platformLabel(platform) {
  const out = {};
  for (const lang of ["en", "de"]) {
    const v = platform?.displayName?.[lang];
    if (typeof v === "string" && v.trim()) out[lang] = v.trim().slice(0, 80);
  }
  return out;
}
