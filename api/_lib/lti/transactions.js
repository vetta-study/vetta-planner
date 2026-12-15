// lti_transactions (integrations spec §I5.2, §I5.4): single-use, short-lived
// server state. Same discipline as sso_transactions and the same primitives
// (api/_lib/sso/transactions.js): a 32-byte random value goes to the browser
// or the platform, only its sha256 is stored, and every consume is one atomic
// UPDATE … RETURNING, so a missing value, expiry and a second use all read as
// "no row".
//
//   kind      ttl     carried by                                  SameSite
//   login     10 min  `state` + cookie __Host-vetta_lti_s_<h>     None; Partitioned (the platform POSTs back cross-site, often inside an iframe)
//                     <h> = first 16 hex of sha256(state): one cookie per launch, so two tabs
//                     launching at once never overwrite each other; at most
//                     MAX_LOGIN_COOKIES are kept (login clears the oldest).
//   handoff    2 min  top-level: cookie __Host-vetta_lti_done    Lax (top-level only)
//             15 min  framed: form field `h` on the card (it may sit on a course page), then the cookie
//   pending   15 min  cookie __Host-vetta_lti_pending              Lax (time to sign in once)
//   deeplink  15 min  form field `t` inside the picker frame       — (no identity is handed off)

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { hashNonce, newNonce, readNonceCookie } from "../sso/transactions.js";

const LOGIN_COOKIE_PREFIX = "__Host-vetta_lti_s_";
export const MAX_LOGIN_COOKIES = 4;

export const LTI_KINDS = {
  login: { ttlSeconds: 600, cookie: null, attrs: "SameSite=None; Partitioned" },
  handoff: { ttlSeconds: 120, cookie: "__Host-vetta_lti_done", attrs: "SameSite=Lax" },
  pending: { ttlSeconds: 900, cookie: "__Host-vetta_lti_pending", attrs: "SameSite=Lax" },
  deeplink: { ttlSeconds: 900, cookie: null, attrs: "" },
};

const NONCE_RE = /^[A-Za-z0-9_-]{43}$/;

export const isNonce = (v) => typeof v === "string" && NONCE_RE.test(v);

/** The login cookie's name for this state (derived, so the state alone finds it). */
export function ltiLoginCookieName(state) {
  return `${LOGIN_COOKIE_PREFIX}${createHash("sha256").update(String(state)).digest("hex").slice(0, 16)}`;
}

// `state` names the login cookie; the other kinds have one fixed cookie each.
const cookieName = (kind, state) => (kind === "login" ? ltiLoginCookieName(state) : LTI_KINDS[kind].cookie);

export function ltiCookieHeader(kind, value, maxAge = LTI_KINDS[kind].ttlSeconds) {
  const k = LTI_KINDS[kind];
  return `${cookieName(kind, value)}=${value}; Path=/; Secure; HttpOnly; ${k.attrs}; Max-Age=${maxAge}`;
}

/** @param {string} [state] required for kind "login" */
export function clearLtiCookieHeader(kind, state) {
  return clearCookieNamed(kind, cookieName(kind, state));
}

function clearCookieNamed(kind, name) {
  return `${name}=; Path=/; Secure; HttpOnly; ${LTI_KINDS[kind].attrs}; Max-Age=0`;
}

/** @param {string} [state] for kind "login": the state whose cookie to read */
export function readLtiCookie(req, kind, state) {
  if (kind === "login" && !isNonce(state)) return null;
  return readNonceCookie(req, cookieName(kind, state));
}

/** Names of the login cookies this request carries, in the order the browser sent them. */
function loginCookieNames(req) {
  const header = req?.headers?.cookie;
  if (typeof header !== "string") return [];
  return header
    .split(";")
    .map((part) => part.slice(0, part.indexOf("=")).trim())
    .filter((name) => name.startsWith(LOGIN_COOKIE_PREFIX));
}

/**
 * Clear headers for the login cookies to drop before one more is set, so at
 * most MAX_LOGIN_COOKIES live at once. Browsers list older cookies first
 * (RFC 6265 §5.4), so the first ones go. `keep` = how many may remain.
 */
export function clearExcessLoginCookies(req, keep = MAX_LOGIN_COOKIES - 1) {
  const names = loginCookieNames(req);
  return names.slice(0, Math.max(0, names.length - keep)).map((name) => clearCookieNamed("login", name));
}

/** Clear headers for every login cookie this request carries. */
export function clearAllLoginCookies(req) {
  return clearExcessLoginCookies(req, 0);
}

const RETURNED = sql`
  tenant_id, platform_id, nonce_hash, user_id, pending_subject_hash, pending_email_hash, pending_key_version,
  pending_subject_hashes, return_to,
  deep_link_return_url, deep_link_data, deployment_id,
  (select t.slug from tenants t where t.id = lti_transactions.tenant_id) as tenant_slug
`;

function mapRow(r) {
  if (!r) return null;
  return {
    tenantId: Number(r.tenant_id),
    tenantSlug: r.tenant_slug ?? null,
    platformId: Number(r.platform_id),
    nonceHash: r.nonce_hash ?? null,
    userId: r.user_id ?? null,
    pendingSubjectHash: r.pending_subject_hash ?? null,
    pendingEmailHash: r.pending_email_hash ?? null,
    pendingKeyVersion: r.pending_key_version == null ? null : Number(r.pending_key_version),
    pendingSubjectHashes: Array.isArray(r.pending_subject_hashes) ? r.pending_subject_hashes : [],
    returnTo: r.return_to ?? null,
    deepLinkReturnUrl: r.deep_link_return_url ?? null,
    deepLinkData: r.deep_link_data ?? null,
    deploymentId: r.deployment_id ?? null,
  };
}

/** Insert one transaction; returns the random value (never stored). */
export async function insertLtiTransaction(db, kind, f) {
  const value = newNonce();
  await db.execute(sql`
    insert into lti_transactions (
      state_hash, kind, tenant_id, platform_id, nonce_hash, user_id, pending_subject_hash,
      pending_email_hash, pending_key_version, pending_subject_hashes, return_to, deep_link_return_url,
      deep_link_data, deployment_id, expires_at
    ) values (
      ${hashNonce(value)}, ${kind}, ${f.tenantId}, ${f.platformId}, ${f.nonceHash ?? null},
      ${f.userId ?? null}, ${f.pendingSubjectHash ?? null}, ${f.pendingEmailHash ?? null},
      ${f.pendingKeyVersion ?? null},
      ${f.pendingSubjectHashes ? JSON.stringify(f.pendingSubjectHashes) : null}::jsonb, ${f.returnTo ?? null},
      ${f.deepLinkReturnUrl ?? null}, ${f.deepLinkData ?? null}, ${f.deploymentId ?? null},
      now() + make_interval(secs => ${f.ttlSeconds ?? LTI_KINDS[kind].ttlSeconds})
    )
  `);
  return value;
}

/** Atomically consume a live transaction of this kind; null when there is none. */
export async function consumeLtiTransaction(db, value, kind) {
  if (!isNonce(value)) return null;
  const res = await db.execute(sql`
    update lti_transactions set consumed_at = now()
    where state_hash = ${hashNonce(value)} and kind = ${kind}
      and consumed_at is null and expires_at > now()
    returning ${RETURNED}
  `);
  return mapRow(toRows(res)[0]);
}

/** Read a live transaction without consuming it. */
export async function peekLtiTransaction(db, value, kind) {
  if (!isNonce(value)) return null;
  const res = await db.execute(sql`
    select ${RETURNED} from lti_transactions
    where state_hash = ${hashNonce(value)} and kind = ${kind}
      and consumed_at is null and expires_at > now()
    limit 1
  `);
  return mapRow(toRows(res)[0]);
}

/**
 * Push a live transaction's expiry out to now + ttlSeconds, ONCE: only a row
 * whose lifetime is still shorter than ttlSeconds from its creation qualifies,
 * and an extended row no longer does — repeated calls never keep it alive.
 * True when this call extended it. Used when the completion page must wait
 * for a human answer before redeeming.
 */
export async function extendLtiTransaction(db, value, kind, ttlSeconds) {
  if (!isNonce(value)) return false;
  const res = await db.execute(sql`
    update lti_transactions set expires_at = now() + make_interval(secs => ${ttlSeconds})
    where state_hash = ${hashNonce(value)} and kind = ${kind}
      and consumed_at is null and expires_at > now()
      and expires_at < created_at + make_interval(secs => ${ttlSeconds})
    returning state_hash
  `);
  return toRows(res).length > 0;
}

/**
 * The (tenant, platform) a transaction value was issued for, whatever its
 * state — consumed, expired (until the purge) or live. Only ever used to pick
 * the frame-ancestors of an error notice; it authorises nothing.
 */
export async function findLtiTransactionOrigin(db, value, kind) {
  if (!isNonce(value)) return null;
  const res = await db.execute(sql`
    select tenant_id, platform_id from lti_transactions
    where state_hash = ${hashNonce(value)} and kind = ${kind}
    limit 1
  `);
  const r = toRows(res)[0];
  return r ? { tenantId: Number(r.tenant_id), platformId: Number(r.platform_id) } : null;
}

/** Bounded purge: rows more than a day past expiry, at most 500 per call. */
export async function purgeExpiredLti(db) {
  await db.execute(sql`
    delete from lti_transactions where state_hash in (
      select state_hash from lti_transactions
      where expires_at < now() - interval '1 day'
      limit 500
    )
  `);
}
