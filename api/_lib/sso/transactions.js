// sso_transactions: single-use, short-lived server state, each bound to one
// browser by an HttpOnly cookie holding a random nonce (university-login spec
// §7, §8.2, §8.6, §10.2). Only sha256(nonce) is stored, so a database read
// cannot replay a cookie. Every consume is one atomic UPDATE … RETURNING:
// a missing cookie, an expired row, a second use and an IdP-initiated answer
// all come back as "no row".
//
// Kinds, lifetimes and cookies:
//   login         10 min  __Host-vetta_sso          SameSite=None (the IdP returns by cross-site POST)
//   handoff        2 min  __Host-vetta_sso_done     SameSite=Lax
//   link_intent    2 min  __Host-vetta_sso_link     SameSite=Lax  (decision: the nonce rides in a cookie,
//                                                                  never in the start URL)
//   pending_link  15 min  __Host-vetta_sso_pending  SameSite=Lax  (decision: time to sign in by email once)

import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";

export const KINDS = {
  login: { ttlSeconds: 600, cookie: "__Host-vetta_sso", sameSite: "None" },
  handoff: { ttlSeconds: 120, cookie: "__Host-vetta_sso_done", sameSite: "Lax" },
  link_intent: { ttlSeconds: 120, cookie: "__Host-vetta_sso_link", sameSite: "Lax" },
  pending_link: { ttlSeconds: 900, cookie: "__Host-vetta_sso_pending", sameSite: "Lax" },
};

const NONCE_RE = /^[A-Za-z0-9_-]{43}$/;

/** 32 random bytes, base64url (43 chars). */
export function newNonce() {
  return randomBytes(32).toString("base64url");
}

export function hashNonce(nonce) {
  return createHash("sha256").update(nonce, "utf8").digest("hex");
}

/** "_" + 32 hex — the AuthnRequest ID (spec §8.2 step 3). */
export function newRequestId() {
  return `_${randomBytes(16).toString("hex")}`;
}

// ── Cookies ──────────────────────────────────────────────────────────────────

export function cookieHeader(kind, nonce) {
  const k = KINDS[kind];
  return `${k.cookie}=${nonce}; Path=/; Secure; HttpOnly; SameSite=${k.sameSite}; Max-Age=${k.ttlSeconds}`;
}

export function clearCookieHeader(kind) {
  const k = KINDS[kind];
  return `${k.cookie}=; Path=/; Secure; HttpOnly; SameSite=${k.sameSite}; Max-Age=0`;
}

/** The nonce in this request's cookie for `kind`, or null when absent or malformed. */
export function readNonce(req, kind) {
  return readNonceCookie(req, KINDS[kind].cookie);
}

/** A 43-char base64url nonce held in the cookie `name`, or null (shared with api/_lib/lti). */
export function readNonceCookie(req, name) {
  const header = req?.headers?.cookie;
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    const value = part.slice(i + 1).trim();
    return NONCE_RE.test(value) ? value : null;
  }
  return null;
}

// ── Rows ─────────────────────────────────────────────────────────────────────

const RETURNED = sql`
  tenant_id, provider_id, request_id, link_user_id, user_id, pending_subject_hash,
  pending_affiliations, pending_email_taken, pending_email_hash, pending_key_version, pending_subject_hashes, return_to,
  (select t.slug from tenants t where t.id = sso_transactions.tenant_id) as tenant_slug
`;

function mapRow(r) {
  if (!r) return null;
  return {
    tenantId: Number(r.tenant_id),
    tenantSlug: r.tenant_slug ?? null,
    providerId: Number(r.provider_id),
    requestId: r.request_id ?? null,
    linkUserId: r.link_user_id ?? null,
    userId: r.user_id ?? null,
    pendingSubjectHash: r.pending_subject_hash ?? null,
    pendingAffiliations: Array.isArray(r.pending_affiliations) ? r.pending_affiliations : [],
    pendingEmailTaken: r.pending_email_taken ?? null,
    pendingEmailHash: r.pending_email_hash ?? null,
    pendingKeyVersion: r.pending_key_version == null ? null : Number(r.pending_key_version),
    pendingSubjectHashes: Array.isArray(r.pending_subject_hashes) ? r.pending_subject_hashes : [],
    returnTo: r.return_to ?? null,
  };
}

/** Insert one transaction; returns the nonce for the cookie (never stored). */
export async function insertTransaction(db, kind, fields) {
  const { ttlSeconds } = KINDS[kind];
  const nonce = newNonce();
  await db.execute(sql`
    insert into sso_transactions (
      state_hash, kind, tenant_id, provider_id, request_id, link_user_id, user_id,
      pending_subject_hash, pending_affiliations, pending_email_taken, pending_email_hash, pending_key_version, pending_subject_hashes,
      return_to, expires_at
    ) values (
      ${hashNonce(nonce)}, ${kind}, ${fields.tenantId}, ${fields.providerId}, ${fields.requestId ?? null},
      ${fields.linkUserId ?? null}, ${fields.userId ?? null}, ${fields.pendingSubjectHash ?? null},
      ${fields.pendingAffiliations ? JSON.stringify(fields.pendingAffiliations) : null}::jsonb,
      ${fields.pendingEmailTaken ?? null}, ${fields.pendingEmailHash ?? null}, ${fields.pendingKeyVersion ?? null},
      ${fields.pendingSubjectHashes ? JSON.stringify(fields.pendingSubjectHashes) : null}::jsonb,
      ${fields.returnTo ?? null},
      now() + make_interval(secs => ${ttlSeconds})
    )
  `);
  return nonce;
}

/** Atomically consume a live transaction of this kind; null when there is none. */
export async function consumeTransaction(db, nonce, kind) {
  if (!nonce || !NONCE_RE.test(nonce)) return null;
  const res = await db.execute(sql`
    update sso_transactions set consumed_at = now()
    where state_hash = ${hashNonce(nonce)} and kind = ${kind}
      and consumed_at is null and expires_at > now()
    returning ${RETURNED}
  `);
  return mapRow(toRows(res)[0]);
}

/** Read a live transaction without consuming it (redeem's needs_link answer). */
export async function peekTransaction(db, nonce, kind) {
  if (!nonce || !NONCE_RE.test(nonce)) return null;
  const res = await db.execute(sql`
    select ${RETURNED} from sso_transactions
    where state_hash = ${hashNonce(nonce)} and kind = ${kind}
      and consumed_at is null and expires_at > now()
    limit 1
  `);
  return mapRow(toRows(res)[0]);
}

/**
 * Where to show an error for a cookie whose transaction is no longer valid:
 * the tenant slug of the row, whatever its state. Display only — the tenant of
 * any accepted answer always comes from a successfully consumed row.
 */
export async function tenantSlugForNonce(db, nonce, kind) {
  if (!nonce || !NONCE_RE.test(nonce)) return null;
  const res = await db.execute(sql`
    select t.slug from sso_transactions s join tenants t on t.id = s.tenant_id
    where s.state_hash = ${hashNonce(nonce)} and s.kind = ${kind}
    limit 1
  `);
  return toRows(res)[0]?.slug ?? null;
}

/** Bounded purge: rows more than a day past expiry, at most 500 per call. */
export async function purgeExpired(db) {
  await db.execute(sql`
    delete from sso_transactions where state_hash in (
      select state_hash from sso_transactions
      where expires_at < now() - interval '1 day'
      limit 500
    )
  `);
}
