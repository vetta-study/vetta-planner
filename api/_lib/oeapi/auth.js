// Bearer-key authentication and metering for /api/v1 (docs/integrations/03-spec.md
// §I4.3 steps 2, 3, 5, 6). The tenant of a request is the key's tenant and
// nothing else: there is no tenant parameter anywhere in the public API.
//
// Every "no" here is the same 401 to the caller (malformed, unknown, wrong
// secret, revoked, expired), so a key cannot be probed. Reads name their
// columns in raw SQL; key_hash is read only here, and compared in constant
// time (bearerToken.hexDigestsMatch) after the unique-prefix lookup.

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { hexDigestsMatch, sha256Hex } from "../bearerToken.js";
import { ipRateLimitStrict } from "../ipRateLimit.js";
import { parseBearerKey } from "./keys.js";

const TOUCH_AFTER_MS = 60_000;

export const publicApiEnabled = (tenant) => tenant?.featureFlags?.publicApi === true;

/** The active key row with its tenant for a key prefix, or null. */
async function findKeyByPrefix(db, keyPrefix) {
  const res = await db.execute(sql`
    SELECT k.id, k.tenant_id, k.key_hash, k.scopes, k.rate_per_min, k.daily_cap, k.last_used_at,
           k.expires_at, k.revoked_at, t.slug, t.name, t.feature_flags, t.rules_config, t.display_config
    FROM api_keys k
    JOIN tenants t ON t.id = k.tenant_id
    WHERE k.key_prefix = ${keyPrefix}
    LIMIT 1
  `);
  return toRows(res)[0] ?? null;
}

function keyFromRow(row) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    scopes: Array.isArray(row.scopes) ? row.scopes : [],
    ratePerMin: row.rate_per_min,
    dailyCap: row.daily_cap,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at) : null,
  };
}

function tenantFromRow(row) {
  return {
    id: row.tenant_id,
    slug: row.slug,
    name: row.name,
    featureFlags: row.feature_flags || {},
    rulesConfig: row.rules_config || {},
    displayConfig: row.display_config || {},
  };
}

/**
 * The Authorization header → { key, tenant } or null (= 401). A revoked or
 * expired key is null exactly like an unknown one.
 */
export async function authenticate(db, authorization, now = new Date()) {
  const parsed = parseBearerKey(authorization);
  if (!parsed) return null;
  const row = await findKeyByPrefix(db, parsed.keyPrefix);
  if (!row || !hexDigestsMatch(row.key_hash, sha256Hex(parsed.key))) return null;
  if (row.revoked_at) return null;
  if (row.expires_at && new Date(row.expires_at) <= now) return null;
  return { key: keyFromRow(row), tenant: tenantFromRow(row) };
}

/**
 * Per-key per-minute limit (step 4) → "ok" | "limited" | "unavailable". The
 * prefix carries the rate: the limiter memoises one per prefix. Fail-closed: a
 * key's rate is the only thing between a leaked key and the database, and
 * per-instance memory would multiply it by the number of warm instances.
 */
export function perMinuteStatus(key) {
  return ipRateLimitStrict(`pubapi-key-${key.ratePerMin}`, key.ratePerMin, "1 m", 60_000, String(key.id));
}

/** Seconds until the next UTC midnight, when the daily counter rolls over. */
export function secondsToUtcMidnight(now = new Date()) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/**
 * Daily counter (step 4): ONE atomic upsert per request, so concurrent requests
 * cannot over-admit and a crash cannot strand a half-applied count. While the
 * served count is under the cap it takes the request (`requests`), otherwise
 * `denied` does, so `requests` is what was served. The row answers whether this
 * very call was admitted: every call adds exactly one to requests + denied, and
 * the first `daily_cap` calls of the UTC day are the admitted ones (a key's cap
 * never changes after issue, and is >= 1, so the first insert is always admitted).
 */
export async function countRequest(db, key, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const res = await db.execute(sql`
    INSERT INTO api_key_usage_daily (key_id, tenant_id, day, requests, denied)
    VALUES (${key.id}, ${key.tenantId}, ${day}, 1, 0)
    ON CONFLICT (key_id, day) DO UPDATE SET
      requests = CASE WHEN api_key_usage_daily.requests < ${key.dailyCap}
                      THEN api_key_usage_daily.requests + 1 ELSE api_key_usage_daily.requests END,
      denied   = CASE WHEN api_key_usage_daily.requests < ${key.dailyCap}
                      THEN api_key_usage_daily.denied ELSE api_key_usage_daily.denied + 1 END
    RETURNING requests, denied,
              (api_key_usage_daily.requests + api_key_usage_daily.denied <= ${key.dailyCap}) AS admitted
  `);
  return toRows(res)[0]?.admitted === true;
}

/** last_used_at, written at most once a minute per key. Bookkeeping: never fails the request. */
export async function touchKey(db, key, now = new Date()) {
  if (key.lastUsedAt && now - key.lastUsedAt < TOUCH_AFTER_MS) return;
  try {
    await db.execute(sql`
      UPDATE api_keys SET last_used_at = ${now.toISOString()}
      WHERE id = ${key.id} AND tenant_id = ${key.tenantId}
    `);
  } catch (err) {
    console.warn("[oeapi] last_used_at update failed:", err?.cause?.code || err?.name || "error");
  }
}
