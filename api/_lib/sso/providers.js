// sso_providers reads (university-login spec §7, §8.1). Read per request — one
// indexed query, no cache — so setting a provider `off` takes effect at once.
// Every query names tenant_id and an explicit column list (spec §10.1).
//
// idp_metadata shape (written by the S2 metadata job / provider script, never
// by hand): { ssoUrl, signingCerts: [base64 or PEM], scopes: ["tum.de"],
// wantAuthnRequestsSigned: boolean }. Never raw XML, never a secret.

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { getSpEntity, isProduction } from "./spEntities.js";
import { CURRENT_SUBJECT_KEY_VERSION, subjectKeyEnvName } from "./subjectHash.js";

const COLUMNS = sql`
  id, tenant_id, slug, protocol, status, is_test_idp, display_name, idp_entity_id, sp_key,
  idp_metadata, metadata_valid_until, subject_source, identity_mode, allowed_email_domains,
  link_by_email, signature_mode
`;

function mapRow(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    tenantId: Number(r.tenant_id),
    slug: r.slug,
    protocol: r.protocol,
    status: r.status,
    isTestIdp: r.is_test_idp === true,
    displayName: r.display_name && typeof r.display_name === "object" ? r.display_name : {},
    idpEntityId: r.idp_entity_id,
    spKey: r.sp_key,
    idpMetadata: r.idp_metadata && typeof r.idp_metadata === "object" ? r.idp_metadata : {},
    metadataValidUntil: r.metadata_valid_until ? new Date(r.metadata_valid_until) : null,
    subjectSource: r.subject_source,
    identityMode: r.identity_mode,
    allowedEmailDomains: Array.isArray(r.allowed_email_domains) ? r.allowed_email_domains : [],
    linkByEmail: r.link_by_email === true,
    signatureMode: r.signature_mode,
  };
}

// Entity ids of public test IdPs whose signing keys anyone can use.
const PUBLIC_TEST_IDP_ENTITY_IDS = new Set(["https://saml.example.com/entityid"]);

// Prefix check only — the key itself is never logged or returned. Also gates
// LTI test platforms (api/_lib/lti/platforms.js).
export function clerkIsDevInstance(env) {
  return typeof env.CLERK_SECRET_KEY === "string" && env.CLERK_SECRET_KEY.startsWith("sk_test_");
}

// The production Neon endpoint (AGENTS.md: project example-project). A
// preview wired to the production database must not accept a forged test-IdP
// assertion either (nor an LTI test platform, api/_lib/lti/platforms.js).
// Substring check only — the URL is never logged or returned.
const PRODUCTION_DB_ENDPOINT = "ep-prod-example";

export function usesProductionDatabase(env) {
  return typeof env.DATABASE_URL === "string" && env.DATABASE_URL.includes(PRODUCTION_DB_ENDPOINT);
}

/**
 * May this provider be used for a sign-in right now? Fails closed:
 *  - status must be 'live' and the protocol built (SAML only until S5);
 *  - a test IdP is refused whenever VERCEL_ENV === "production", whatever its status,
 *    anywhere the Clerk secret is not a development-instance key (`sk_test_`),
 *    and anywhere DATABASE_URL names the production Neon endpoint: a test IdP's
 *    signing key is public, so a forged assertion must never be able to mint a
 *    sign-in on the production Clerk instance or write production rows
 *    (register CTL-33);
 *  - a well-known public test-IdP entity id is treated as a test IdP whatever
 *    the row's is_test_idp says;
 *  - expired metadata (metadata_valid_until passed) counts as off (spec §8.9);
 *  - no SSO URL or no signing certificate is unusable;
 *  - a secret the flow needs is missing — the current SSO_SUBJECT_KEY_V<n>, an
 *    SP entity for sp_key, or that entity's current key (it signs AuthnRequests
 *    and decrypts assertions; idp_metadata cannot say whether an IdP will
 *    encrypt, and federation IdPs do, so it is always required — a rollover
 *    key alone does not count) — is unusable, so a half-configured provider
 *    stays inert (404 / not_available) instead of failing mid-login.
 */
export function isUsable(provider, { env = process.env, now = Date.now() } = {}) {
  if (!provider || provider.status !== "live" || provider.protocol !== "saml") return false;
  const testIdp = provider.isTestIdp || PUBLIC_TEST_IDP_ENTITY_IDS.has(provider.idpEntityId);
  if (testIdp && (isProduction(env) || !clerkIsDevInstance(env) || usesProductionDatabase(env))) return false;
  if (provider.metadataValidUntil && provider.metadataValidUntil.getTime() <= now) return false;
  const md = provider.idpMetadata;
  if (typeof md.ssoUrl !== "string" || !Array.isArray(md.signingCerts) || md.signingCerts.length === 0) return false;
  if (!env[subjectKeyEnvName(CURRENT_SUBJECT_KEY_VERSION)]) return false;
  return Boolean(getSpEntity(provider.spKey, { env })?.signingKey);
}

/** Live provider of this tenant by slug, or null (unknown, off, unusable). */
export async function findUsableProvider(db, tenantId, slug, opts) {
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,64}$/.test(slug)) return null;
  const res = await db.execute(sql`
    select ${COLUMNS} from sso_providers
    where tenant_id = ${tenantId} and slug = ${slug} and status = 'live'
    limit 1
  `);
  const p = mapRow(toRows(res)[0]);
  return isUsable(p, opts) ? p : null;
}

/** Reload by (id, tenant_id) from a transaction row; null unless still usable. */
export async function findUsableProviderById(db, tenantId, providerId, opts) {
  const res = await db.execute(sql`
    select ${COLUMNS} from sso_providers
    where id = ${providerId} and tenant_id = ${tenantId} and status = 'live'
    limit 1
  `);
  const p = mapRow(toRows(res)[0]);
  return isUsable(p, opts) ? p : null;
}

/** [{ slug, label: { en?, de? } }] for every usable provider — labels only. */
export async function listUsableProviders(db, tenantId, opts) {
  const res = await db.execute(sql`
    select ${COLUMNS} from sso_providers
    where tenant_id = ${tenantId} and status = 'live'
    order by slug
  `);
  return toRows(res)
    .map(mapRow)
    .filter((p) => isUsable(p, opts))
    .map((p) => ({ slug: p.slug, label: providerLabel(p) }));
}

/** { en, de } strings from display_name, nothing else. */
export function providerLabel(provider) {
  const out = {};
  for (const lang of ["en", "de"]) {
    const v = provider?.displayName?.[lang];
    if (typeof v === "string" && v.trim()) out[lang] = v.trim().slice(0, 80);
  }
  return out;
}
