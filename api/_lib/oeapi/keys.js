// Tenant API keys (docs/integrations/03-spec.md §I4.2): format, minting and the
// admin/CLI store. One writer for both issuers — the admin actions
// (api/_lib/admin/apiKeys.js) and scripts/api-key.mjs — so a key issued either
// way is the same row.
//
// Key format: vk_live_<10 base32>_<43 base64url>. key_prefix ("vk_live_<10>")
// is the public lookup id; only sha256(whole key) is stored; the key itself is
// returned once by createApiKey and never again. Minting, hashing and the
// constant-time compare come from ../bearerToken.js (no second copy).
//
// Founder decision F6: a key belongs to exactly one tenant and reads only that
// tenant; it is issued only to that tenant's own university. Every function
// here takes the tenant id from its caller's verified context (requireAdmin,
// or the CLI's --tenant plus the university-name confirmation), never from a
// request body.

import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { API_KEY_LIST_COLUMNS, API_KEY_USAGE_COLUMNS } from "../../../db/columns.js";
import { mintToken } from "../bearerToken.js";

export const KEY_SCOPES = ["catalogue:read", "timetable:read", "rooms:read", "scheduling:read"];
export const MAX_ACTIVE_KEYS = 20;
const INT4_MAX = 2_147_483_647;

/** True for a value that can be an api_keys.id (serial int4); anything else must 400, not reach Postgres. */
export const isKeyId = (n) => Number.isInteger(n) && n >= 1 && n <= INT4_MAX;
const MAX_EXPIRY_DAYS = 3 * 366;
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const KEY_RE = /^(vk_(?:live|test)_[a-z2-7]{10})_[A-Za-z0-9_-]{43}$/;

/** A fresh key: { key, keyPrefix, keyHash }. `key` must be shown once and dropped. */
export function mintApiKey() {
  // 256 is a multiple of 32, so `b & 31` is uniform over the alphabet.
  const id = [...randomBytes(10)].map((b) => B32[b & 31]).join("");
  const keyPrefix = `vk_live_${id}`;
  const { token, hash } = mintToken({ prefix: `${keyPrefix}_` });
  return { key: token, keyPrefix, keyHash: hash };
}

/** The Authorization header → { key, keyPrefix } for a well-formed key, else null. */
export function parseBearerKey(header) {
  if (typeof header !== "string") return null;
  const m = /^Bearer[ ]+(\S+)$/i.exec(header.trim());
  const parsed = m && KEY_RE.exec(m[1]);
  return parsed ? { key: m[1], keyPrefix: parsed[1] } : null;
}

/**
 * Validates an issue request → { value } or { error }. Scopes must be a
 * non-empty subset of KEY_SCOPES; expiry, when given, in the future and at most
 * ~3 years out. A date-only expiry ("2026-12-31", the admin date picker and the
 * CLI) means the END of that day (UTC): the key still works on that date.
 */
export function validateKeyInput({ label, scopes, expiresAt } = {}, now = new Date()) {
  const name = typeof label === "string" ? label.trim() : "";
  if (name.length < 1 || name.length > 80) return { error: "label must be 1–80 characters" };
  if (!Array.isArray(scopes) || !scopes.length || !scopes.every((s) => KEY_SCOPES.includes(s)))
    return { error: `scopes must be a non-empty subset of ${KEY_SCOPES.join(", ")}` };
  let expires = null;
  if (expiresAt != null && expiresAt !== "") {
    const dateOnly = typeof expiresAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(expiresAt);
    expires = new Date(dateOnly ? `${expiresAt}T23:59:59.999Z` : expiresAt);
    const days = (expires - now) / 86_400_000;
    if (Number.isNaN(days) || days <= 0 || days > MAX_EXPIRY_DAYS)
      return { error: "expiresAt must be a date in the future, at most 3 years out" };
  }
  return { value: { label: name, scopes: [...new Set(scopes)], expiresAt: expires } };
}

/** Active = not revoked and not expired. */
export const keyStatus = (k, now = new Date()) =>
  k.revokedAt ? "revoked" : k.expiresAt && new Date(k.expiresAt) <= now ? "expired" : "active";

/**
 * Inserts a key for `tenantId` and returns { key, row } — the only time the
 * key exists outside the caller. Refuses past MAX_ACTIVE_KEYS live keys.
 */
export async function createApiKey(db, tenantId, { label, scopes, expiresAt, createdBy }) {
  const K = schema.apiKeys;
  const live = await db
    .select({ id: K.id, revokedAt: K.revokedAt, expiresAt: K.expiresAt })
    .from(K)
    .where(and(eq(K.tenantId, tenantId), isNull(K.revokedAt)));
  if (live.filter((k) => keyStatus(k) === "active").length >= MAX_ACTIVE_KEYS) return { error: "too_many_keys" };
  const { key, keyPrefix, keyHash } = mintApiKey();
  const [row] = await db
    .insert(K)
    .values({ tenantId, keyPrefix, keyHash, label, scopes, expiresAt, createdBy: String(createdBy).slice(0, 64) })
    .returning(API_KEY_LIST_COLUMNS);
  return { key, row };
}

/** The tenant's keys, newest first, each with today's (UTC) request count. */
export async function listApiKeys(db, tenantId, now = new Date()) {
  const K = schema.apiKeys;
  const U = schema.apiKeyUsageDaily;
  const [keys, usage] = await Promise.all([
    db.select(API_KEY_LIST_COLUMNS).from(K).where(eq(K.tenantId, tenantId)).orderBy(desc(K.id)),
    db
      .select(API_KEY_USAGE_COLUMNS)
      .from(U)
      .where(and(eq(U.tenantId, tenantId), eq(U.day, now.toISOString().slice(0, 10)))),
  ]);
  const today = new Map(usage.map((u) => [u.keyId, u]));
  return keys.map((k) => ({ ...k, requestsToday: today.get(k.id)?.requests ?? 0 }));
}

/** Revokes one of the tenant's keys; null when the id is not the tenant's or already revoked. */
export async function revokeApiKey(db, tenantId, keyId) {
  const K = schema.apiKeys;
  const [row] = await db
    .update(K)
    .set({ revokedAt: new Date() })
    .where(and(eq(K.id, keyId), eq(K.tenantId, tenantId), isNull(K.revokedAt)))
    .returning(API_KEY_LIST_COLUMNS);
  return row ?? null;
}

/** The public shape of a key row for the admin page and the CLI (never the hash). */
export function keyOut(k, now = new Date()) {
  const iso = (d) => (d ? new Date(d).toISOString() : null);
  return {
    id: k.id,
    label: k.label,
    keyPrefix: k.keyPrefix,
    scopes: k.scopes || [],
    ratePerMin: k.ratePerMin,
    dailyCap: k.dailyCap,
    createdBy: k.createdBy,
    createdAt: iso(k.createdAt),
    lastUsedAt: iso(k.lastUsedAt),
    expiresAt: iso(k.expiresAt),
    revokedAt: iso(k.revokedAt),
    requestsToday: k.requestsToday ?? 0,
    status: keyStatus(k, now),
  };
}
