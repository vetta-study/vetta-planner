// Resolve a tenant from a URL slug or query param.
// Every API endpoint touching tenant-scoped data MUST go through this.

import { eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { TENANT_COLUMNS } from "../../db/columns.js";
import { cacheGet, cacheSet } from "./cache.js";
import { isValidTenantSlug } from "./rateLimit.js";

// 5 min — tenant rows are effectively static at runtime. Also the cache-bust
// window for the rules_config/feature_flags/display_config jsonb columns
// (docs/archive/multitenant-plan.md Phase 1): editing a tenant row via /db-run or
// scripts/seed-tenant.js takes effect within this TTL, or immediately on
// redeploy (fresh process = empty cache).
const TENANT_TTL = 300;

// Never in the shared cache (security register OPEN-31): the coordinator
// cohort cache is a per-student list with names and emails, the token hashes
// gate it, and the digest is an internal brief. That cache is shared with
// preview deployments (OPEN-16) and was pulled on every request. Readers of
// these fields use getTenantUncached() below.
export const UNCACHED_TENANT_KEYS = [
  "coordinatorTokenHash",
  "coordinatorTokenPrevHash",
  "coordinatorTokenExpiresAt",
  "coordinatorTokenPrevExpiresAt",
  "coordinatorCacheJson",
  "coordinatorCacheAt",
  "digestCacheText",
  "digestCacheAt",
];
const CACHED_TENANT_COLUMNS = Object.fromEntries(
  Object.entries(TENANT_COLUMNS).filter(([k]) => !UNCACHED_TENANT_KEYS.includes(k))
);
const UNCACHED_TENANT_COLUMNS = Object.fromEntries(UNCACHED_TENANT_KEYS.map((k) => [k, TENANT_COLUMNS[k]]));

export async function getTenant(slug) {
  // ENG-003: malformed slugs must never reach the database.
  if (!isValidTenantSlug(slug)) return null;
  // v2: v1 entries carried the columns above; a new key means none is read back.
  const key = `tenant:slug:v2:${slug}`;
  const cached = await cacheGet(key);
  if (cached) return cached;
  const db = getDb();
  const rows = await db
    .select(CACHED_TENANT_COLUMNS)
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, slug))
    .limit(1);
  const tenant = rows[0] || null;
  if (tenant) await cacheSet(key, tenant, TENANT_TTL);
  return tenant;
}

/** The UNCACHED_TENANT_KEYS of one tenant, straight from the database ({} if none). */
export async function getTenantUncached(tenantId, db = getDb()) {
  const rows = await db
    .select(UNCACHED_TENANT_COLUMNS)
    .from(schema.tenants)
    .where(eq(schema.tenants.id, tenantId))
    .limit(1);
  return rows[0] || {};
}

export function tenantSlugFrom(req) {
  // Accepts ?tenant=tudelft  OR  /api/foo/tudelft/... patterns later.
  const q = req.query?.tenant || req.query?.slug;
  if (typeof q === "string") return q;
  return null;
}

/**
 * Convenience: extract slug from query or body, then fetch tenant.
 * Returns the tenant row or null (missing slug, bad slug, unknown tenant).
 * The caller is still responsible for the 4xx response.
 */
export async function resolveTenant(req) {
  const slug = tenantSlugFrom(req) || req.body?.tenant;
  return slug ? getTenant(slug) : null;
}
