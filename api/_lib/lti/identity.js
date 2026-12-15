// LTI identity mapping (integrations spec §I5.6, decision F3 — a launch NEVER
// creates an account). One verified platform `sub` maps to at most one Vetta
// user of the platform's tenant:
//
//   linked row for (platform, HMAC(sub)), linked_via 'signin'
//                                                  → that user (last_launch_at refreshed)
//   linked row, linked_via 'email', user still a plain student everywhere
//                                                  → that user
//   linked row, linked_via 'email', user now privileged (ANY non-student
//   membership, or a platform owner)               → pending: one sign-in confirms the link
//                                                    (linked_via → 'signin', event lti_link, reason confirmed)
//   link_by_email on, email domain allowed, exactly one users row with that
//   address, Clerk's VERIFIED primary email equal, member of this tenant, a
//   plain student everywhere (no advisor/admin membership on ANY tenant) and
//   not a platform owner (PLATFORM_OWNER_EMAILS)   → auto-link, linked_via 'email' (event lti_link, reason email)
//   anything else                                  → pending: the student signs in once (linked_via 'signin')
//
// Never merges users, never moves an identity, at most one identity per user
// per platform (unique constraints back each rule). LTI roles never grant a
// Vetta role, and an email claim never links a privileged account: the LTI
// `email` claim is whatever the platform profile says (Moodle users can often
// edit theirs), so an advisor or admin proves their Vetta account by signing
// in once (pending link). Platform owners count as privileged too: they hold
// no staff membership (often a plain student one) yet pass requireOwner and
// the admin isOwner check on every tenant; a Clerk outage during that check
// counts as privileged. A Clerk session is global, so a staff role on ANY
// tenant counts — and it counts for the link's whole life: a student
// auto-linked by email and later promoted is refused auto sign-in until they
// confirm the link by signing in. The subject is stored only as HMAC-SHA256 under
// LTI_SUBJECT_KEY_V<n> (api/_lib/sso/subjectHash.js, key family "LTI_");
// the email claim is used in memory for the auto-link check and never stored
// or logged.

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { emailHolders, verifiedSoleHolder } from "../sso/emailLink.js";
import { logSafely as logSafelyAs } from "../sso/http.js";
import { isPlainStudentMember, isPrivileged } from "../sso/linkPrivilege.js";
import { pendingEmailHash, subjectHashCandidates, subjectKeyEnvName } from "../sso/subjectHash.js";
import { LtiReject } from "./jwt.js";
import { LtiKeyMissing } from "./keys.js";

export const LTI_SUBJECT_KEY_PREFIX = "LTI_SUBJECT_KEY_V";
// Its own clock, not the SSO CURRENT_SUBJECT_KEY_VERSION: rotating one key
// family must never take the other dark or rekey its rows. Rotation = add
// LTI_SUBJECT_KEY_V2, bump this; lookups still try V1 while it is configured.
export const CURRENT_LTI_SUBJECT_KEY_VERSION = 1;
const SUBJECT_SOURCE = "lti-sub";

const logSafely = (event) => logSafelyAs("lti", event);

/** Current hash first, then older key versions still configured. @throws LtiKeyMissing */
export function ltiSubjectHashes(platformId, sub, env = process.env) {
  const currentKey = subjectKeyEnvName(CURRENT_LTI_SUBJECT_KEY_VERSION, LTI_SUBJECT_KEY_PREFIX);
  if (!env[currentKey]) throw new LtiKeyMissing(currentKey);
  return subjectHashCandidates({
    providerId: platformId,
    subjectSource: SUBJECT_SOURCE,
    subject: sub,
    env,
    keyPrefix: LTI_SUBJECT_KEY_PREFIX,
    currentVersion: CURRENT_LTI_SUBJECT_KEY_VERSION,
  });
}

/**
 * HMAC of an address under the LTI subject key ("email" label, as the sso
 * pending binding — register CTL-35); the address itself is never stored.
 */
function ltiPendingEmailHash(email, env = process.env) {
  return pendingEmailHash(email, {
    version: CURRENT_LTI_SUBJECT_KEY_VERSION,
    env,
    keyPrefix: LTI_SUBJECT_KEY_PREFIX,
  });
}

/** The user an identity with this subject hash already belongs to on this platform, or null. */
export async function ltiIdentityOwner(db, { tenantId, platformId, hash }) {
  const res = await db.execute(sql`
    select user_id from lti_identities
    where tenant_id = ${tenantId} and platform_id = ${platformId} and subject_hash = ${hash}
    limit 1
  `);
  return toRows(res)[0]?.user_id ?? null;
}

async function findIdentity(db, tenantId, platformId, hashes) {
  const res = await db.execute(sql`
    select id, user_id, subject_key_version, linked_via, subject_hash from lti_identities
    where tenant_id = ${tenantId} and platform_id = ${platformId}
      and subject_hash in (${sql.join(
        hashes.map((h) => sql`${h}`),
        sql`, `
      )})
    limit 1
  `);
  const r = toRows(res)[0];
  if (!r) return null;
  return {
    id: Number(r.id),
    userId: r.user_id,
    version: Number(r.subject_key_version),
    linkedVia: r.linked_via,
    subjectHash: r.subject_hash,
  };
}

/**
 * Record the launch; a row under an OLDER key version is re-keyed to the
 * current one (rotation). Only upward: an instance whose CURRENT is lower (a
 * rollback) never downgrades a row a newer instance wrote.
 * @returns {{ hash: string, version: number }} what the row is keyed under now
 */
async function touchIdentity(db, tenantId, found, hash) {
  const rekey = found.version < CURRENT_LTI_SUBJECT_KEY_VERSION;
  await db.execute(sql`
    update lti_identities set last_launch_at = now()
      ${rekey ? sql`, subject_hash = ${hash}, subject_key_version = ${CURRENT_LTI_SUBJECT_KEY_VERSION}` : sql``}
    where id = ${found.id} and tenant_id = ${tenantId}
  `);
  return rekey
    ? { hash, version: CURRENT_LTI_SUBJECT_KEY_VERSION }
    : { hash: found.subjectHash, version: found.version };
}

/** true when inserted; false when a unique constraint (subject or user+platform) already holds. */
// `version`: the key version `hash` was made with (default: current).
async function insertIdentity(
  db,
  { tenantId, platformId, userId, hash, version = CURRENT_LTI_SUBJECT_KEY_VERSION, linkedVia }
) {
  const res = await db.execute(sql`
    insert into lti_identities (tenant_id, platform_id, user_id, subject_hash, subject_key_version, linked_via, last_launch_at)
    values (${tenantId}, ${platformId}, ${userId}, ${hash}, ${version}, ${linkedVia}, now())
    on conflict do nothing
    returning id
  `);
  return toRows(res).length > 0;
}

// Who may be auto-linked or signed in on an email claim — plain students only,
// never advisors, admins or platform owners (spec §I5.6: Vetta staff stay staff
// via Vetta sign-in only) — is one rule shared with university login:
// isPlainStudentMember / isPrivileged in ../sso/linkPrivilege.js.

function emailDomainAllowed(platform, email) {
  if (!email || !platform.linkByEmail) return false;
  const at = email.lastIndexOf("@");
  return at > 0 && platform.allowedEmailDomains.includes(email.slice(at + 1));
}

async function linkByEmail(db, platform, email, hash, hashes) {
  if (!emailDomainAllowed(platform, email)) return null;
  const u = await verifiedSoleHolder(await emailHolders(db, email), email);
  if (!u) return null;
  if (!(await isPlainStudentMember(db, platform.tenantId, u.id, u.verifiedEmail))) return null;
  // Linked meanwhile under ANY configured key version (the unique constraint
  // sees one hash only): that identity stands, no second row (parity with
  // the university login's linkExistingUser).
  if (await findIdentity(db, platform.tenantId, platform.id, hashes)) return null;
  const linked = await insertIdentity(db, {
    tenantId: platform.tenantId,
    platformId: platform.id,
    userId: u.id,
    hash,
    linkedVia: "email",
  });
  if (!linked) return null;
  logSafely({ db, type: "lti_link", tenantId: platform.tenantId, userId: u.id, payload: { reason: "email" } });
  return u.id;
}

/**
 * @param {{db, platform, sub: string, email: string|null, env?}} p  platform from the transaction row
 * A pending outcome for a NEW subject carries emailHash (the launch's email
 * claim, hashed) — the only proof complete-link accepts that the account
 * signing in is this platform user; null when the launch named no email.
 * Every pending outcome also carries `hashes`, the subject under every
 * configured key version (complete-link's cross-version duplicate check).
 * @returns {Promise<{status:"ok", userId, reason} | {status:"pending", hash, version, hashes, emailHash}>}
 */
export async function resolveLtiIdentity({ db, platform, sub, email, env }) {
  const candidates = ltiSubjectHashes(platform.id, sub, env);
  const hash = candidates[0].hash;
  const found = await findIdentity(
    db,
    platform.tenantId,
    platform.id,
    candidates.map((c) => c.hash)
  );
  const hashes = candidates.map((c) => c.hash);
  if (found) {
    // `keyed`: what the row is stored under after the (upward-only) re-key — a
    // re-confirmation must name exactly that hash and version.
    const keyed = await touchIdentity(db, platform.tenantId, found, hash);
    // An email-asserted link never outlives the account being a plain student.
    // Re-confirmation: the identity already names its owner — no email binding.
    if (found.linkedVia !== "signin" && (await isPrivileged(db, found.userId))) {
      return { status: "pending", hash: keyed.hash, version: keyed.version, hashes, emailHash: null };
    }
    return { status: "ok", userId: found.userId, reason: "existing" };
  }
  const userId = await linkByEmail(db, platform, email, hash, hashes);
  if (userId) return { status: "ok", userId, reason: "email" };
  // Both pending hashes under ONE key version, recorded on the row (pending_key_version).
  return {
    status: "pending",
    hash,
    version: CURRENT_LTI_SUBJECT_KEY_VERSION,
    hashes,
    emailHash: email ? ltiPendingEmailHash(email, env) : null,
  };
}

/**
 * redeem: the same re-check at ticket time, so a promotion (or an owner
 * allowlist change) between launch and redeem is caught too. Returns the
 * subject hash (and its key version) to confirm by sign-in when the user's
 * link is email-asserted and the account is now privileged; null when a
 * ticket may be minted.
 * @returns {Promise<{ hash: string, version: number } | null>}
 */
export async function emailLinkNeedsConfirmation(db, { tenantId, platformId, userId }) {
  const res = await db.execute(sql`
    select subject_hash, subject_key_version, linked_via from lti_identities
    where tenant_id = ${tenantId} and platform_id = ${platformId} and user_id = ${userId}
    limit 1
  `);
  const row = toRows(res)[0];
  if (!row || row.linked_via === "signin") return null;
  if (!(await isPrivileged(db, userId))) return null;
  return { hash: row.subject_hash, version: Number(row.subject_key_version) };
}

/** The owner signed in: the link no longer rests on the platform's email claim. */
async function confirmIdentity(db, { tenantId, platformId, userId, hash }) {
  const res = await db.execute(sql`
    update lti_identities set linked_via = 'signin'
    where tenant_id = ${tenantId} and platform_id = ${platformId} and subject_hash = ${hash}
      and user_id = ${userId} and linked_via <> 'signin'
    returning id
  `);
  if (toRows(res).length > 0) logSafely({ db, type: "lti_link", tenantId, userId, payload: { reason: "confirmed" } });
}

/**
 * complete-link: attach a pending subject to the signed-in member. The same
 * person finishing twice is fine, and their sign-in confirms an email-asserted
 * link (linked_via → 'signin'); a subject owned by someone else is
 * LtiReject("already_linked"), a user who already holds another identity here LtiReject("user_has_identity").
 */
export async function attachPendingLtiIdentity(db, { tenantId, platformId, userId, hash, hashes = [], version }) {
  // The subject may be linked meanwhile under ANOTHER key version (a rollback
  // or rotation inside the pending lifetime) — the unique constraint sees one
  // hash only. That row is the identity: this user's own is confirmed in
  // place, anyone else's is a conflict. Never a second row.
  const existing = await findIdentity(db, tenantId, platformId, hashes.length ? hashes : [hash]);
  if (existing) {
    if (existing.userId !== userId) throw new LtiReject("already_linked");
    return confirmIdentity(db, { tenantId, platformId, userId, hash: existing.subjectHash });
  }
  if (await insertIdentity(db, { tenantId, platformId, userId, hash, version, linkedVia: "signin" })) {
    logSafely({ db, type: "lti_link", tenantId, userId, payload: { reason: "pending" } });
    return;
  }
  const res = await db.execute(sql`
    select user_id from lti_identities
    where tenant_id = ${tenantId} and platform_id = ${platformId} and subject_hash = ${hash}
    limit 1
  `);
  const owner = toRows(res)[0]?.user_id;
  if (owner === userId) return confirmIdentity(db, { tenantId, platformId, userId, hash });
  // Subject free → the unique (user, platform) won: this Vetta account already
  // holds another identity on this platform. Never re-linked here.
  throw new LtiReject(owner ? "already_linked" : "user_has_identity");
}
