// Identity resolution and linking (university-login spec §8.5): map one
// verified university identity to exactly one Vetta user — sign in, link,
// create, or ask the student to connect (pending_link). One function per row
// of the §8.5 table.
//
// Rules held here (each enforced by a unique constraint as well):
//  - never merge two Vetta users, never move an identity, at most one identity
//    per user per provider;
//  - ensureMembership is NOT called on the create path (it refuses on an
//    ID-account tenant); the batch writes the membership itself, as
//    api/pseudonymous.js does, and only on the provider's tenant;
//  - auto-link by email reuses the CLERK_EMAIL_RELINK safety rules
//    (api/_lib/auth.js): primary AND verified Clerk email, exactly one users
//    row, a membership on THIS tenant, and a Clerk outage throws — and links
//    only a plain student who is not a platform owner (./linkPrivilege.js):
//    an IdP-asserted address never hands out an advisor, admin or owner session;
//  - linked_via records how a link was made ('created' | 'signin' | 'email').
//    An 'email' link is re-checked at every login and at redeem: once its user
//    is privileged, one interactive sign-in confirms it (→ 'signin');
//  - email mode stores no name; pseudonymous mode stores no mail;
//  - nothing here logs a subject, a hash or an address.

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { clerkCreateUserParams, generatePseudonymousEmail } from "../pseudonymous.js";
import { emailHolders, verifiedSoleHolder } from "./emailLink.js";
import { logSafely as logSafelyAs } from "./http.js";
import { isPlainStudentMember, isPrivileged } from "./linkPrivilege.js";
import { SsoReject } from "./saml.js";
import { CURRENT_SUBJECT_KEY_VERSION, pendingEmailHash, subjectHashCandidates } from "./subjectHash.js";

const CREATE_USER_ATTEMPTS = 3;
const clerkErrorCode = (err) => err?.errors?.[0]?.code || null;

const logSafely = (event) => logSafelyAs("sso", event);

function isUniqueViolation(err) {
  const text = `${err?.message ?? ""} ${err?.cause?.message ?? ""}`;
  return err?.code === "23505" || err?.cause?.code === "23505" || /duplicate key value/.test(text);
}

// ── Reads ────────────────────────────────────────────────────────────────────

async function findIdentity(db, tenantId, providerId, hashes) {
  const res = await db.execute(sql`
    select i.id, i.user_id, i.subject_key_version, i.linked_via, i.subject_hash, u.clerk_id
    from sso_identities i join users u on u.id = i.user_id
    where i.tenant_id = ${tenantId} and i.provider_id = ${providerId}
      and i.subject_hash in (${sql.join(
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
    clerkId: r.clerk_id,
    version: Number(r.subject_key_version),
    subjectHash: r.subject_hash,
    linkedVia: r.linked_via,
  };
}

/** Does this user hold a membership (any role) on this tenant? */
export async function isMember(db, tenantId, userId) {
  const res = await db.execute(sql`
    select 1 as ok from memberships where tenant_id = ${tenantId} and user_id = ${userId} limit 1
  `);
  return toRows(res).length > 0;
}

async function userHasIdentity(db, tenantId, providerId, userId) {
  const res = await db.execute(sql`
    select 1 as ok from sso_identities
    where tenant_id = ${tenantId} and provider_id = ${providerId} and user_id = ${userId}
    limit 1
  `);
  return toRows(res).length > 0;
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Record the login; a row under an OLDER key version is re-keyed to the
 * current one (rotation, spec §7). Only upward: an instance whose CURRENT is
 * lower (a rollback) never downgrades a row a newer instance wrote.
 * @returns {{ hash: string, version: number }} what the row is keyed under now
 */
async function touchIdentity(db, tenantId, found, { hash, affiliations }) {
  const rekey = found.version < CURRENT_SUBJECT_KEY_VERSION;
  await db.execute(sql`
    update sso_identities set
      last_login_at = now(),
      affiliations = ${JSON.stringify(affiliations)}::jsonb
      ${rekey ? sql`, subject_hash = ${hash}, subject_key_version = ${CURRENT_SUBJECT_KEY_VERSION}` : sql``}
    where id = ${found.id} and tenant_id = ${tenantId}
  `);
  return rekey ? { hash, version: CURRENT_SUBJECT_KEY_VERSION } : { hash: found.subjectHash, version: found.version };
}

/**
 * Attach an identity to an existing user, recording how (`linkedVia`).
 * Returns "linked", or the reason it could not: "user_has_identity" |
 * "subject_taken" (the subject is already linked — under ANY of `hashes`, i.e.
 * any configured key version, since the unique constraint only sees one hash —
 * or a unique constraint won).
 */
async function linkExistingUser(
  db,
  { tenantId, providerId, userId, hash, hashes = [], version = CURRENT_SUBJECT_KEY_VERSION, affiliations, linkedVia }
) {
  if (await userHasIdentity(db, tenantId, providerId, userId)) return "user_has_identity";
  if (hashes.length && (await findIdentity(db, tenantId, providerId, hashes))) return "subject_taken";
  const res = await db.execute(sql`
    insert into sso_identities (tenant_id, provider_id, user_id, subject_hash, subject_key_version, linked_via, affiliations, last_login_at)
    values (${tenantId}, ${providerId}, ${userId}, ${hash}, ${version}, ${linkedVia},
            ${JSON.stringify(affiliations)}::jsonb, now())
    on conflict do nothing
    returning id
  `);
  return toRows(res).length ? "linked" : "subject_taken";
}

/** The user signed in interactively: their email-made link no longer rests on the IdP's address. */
async function confirmEmailLink(db, { tenantId, providerId, userId, hash }) {
  const res = await db.execute(sql`
    update sso_identities set linked_via = 'signin'
    where tenant_id = ${tenantId} and provider_id = ${providerId} and subject_hash = ${hash}
      and user_id = ${userId} and linked_via = 'email'
    returning id
  `);
  if (toRows(res).length > 0) logSafely({ db, type: "sso_link", tenantId, userId, payload: { reason: "confirmed" } });
}

async function createClerkUser(clerk, emailFor) {
  for (let attempt = 1; ; attempt++) {
    const email = emailFor();
    try {
      const user = await clerk.users.createUser(clerkCreateUserParams(email));
      return { clerkId: user.id, email };
    } catch (err) {
      // A synthetic address colliding is rare: regenerate. A real address
      // colliding means someone already owns it — the caller decides.
      if (clerkErrorCode(err) === "form_identifier_exists" && emailFor.synthetic && attempt < CREATE_USER_ATTEMPTS) {
        continue;
      }
      throw err;
    }
  }
}

/**
 * New Clerk user → users → student membership → identity, in one db.batch()
 * (no .returning() inside it — see api/delete-account.js). A failure deletes
 * the Clerk user again (compensation, as api/pseudonymous.js:150-161). A
 * concurrent first login that won the identity insert is not an error: the
 * caller re-reads and signs in as that user.
 * `version` is the key version `hash` was made with (default: current).
 * @returns {{ userId, clerkId } | { pending: true } | { raced: true }}
 */
export async function createAccount(
  db,
  clerk,
  { tenantId, provider, mail, hash, hashes = [], version = CURRENT_SUBJECT_KEY_VERSION, affiliations }
) {
  if (!clerk) throw new Error("Clerk backend client is not configured");
  // Linked meanwhile under another key version? Then that identity wins — the
  // caller re-reads and signs in as its user; no Clerk user is made.
  if (hashes.length && (await findIdentity(db, tenantId, provider.id, hashes))) return { raced: true };
  const pseudonymous = provider.identityMode === "pseudonymous";
  const emailFor = pseudonymous ? Object.assign(() => generatePseudonymousEmail(), { synthetic: true }) : () => mail;

  let created;
  try {
    created = await createClerkUser(clerk, emailFor);
  } catch (err) {
    if (!pseudonymous && clerkErrorCode(err) === "form_identifier_exists") return { pending: true };
    throw err;
  }

  const userId = randomUUID();
  try {
    await db.batch([
      db.execute(
        sql`insert into users (id, clerk_id, email, name) values (${userId}, ${created.clerkId}, ${created.email}, null)`
      ),
      db.execute(sql`insert into memberships (user_id, tenant_id) values (${userId}, ${tenantId})`),
      db.execute(sql`
        insert into sso_identities (tenant_id, provider_id, user_id, subject_hash, subject_key_version, linked_via, affiliations, last_login_at)
        values (${tenantId}, ${provider.id}, ${userId}, ${hash}, ${version}, ${"created"},
                ${JSON.stringify(affiliations)}::jsonb, now())
      `),
    ]);
  } catch (err) {
    try {
      await clerk.users.deleteUser(created.clerkId);
    } catch (clerkErr) {
      console.error("[sso] compensating Clerk delete failed:", clerkErrorCode(clerkErr) || "unknown");
    }
    if (isUniqueViolation(err)) return { raced: true };
    console.error("[sso] account creation failed:", clerkErrorCode(err) || err?.message);
    throw err;
  }

  logSafely({
    db,
    type: "auth_sign_up",
    tenantId: null,
    userId,
    clerkId: created.clerkId,
    payload: { has_email: !pseudonymous, has_name: false, via: "sso" },
  });
  return { userId, clerkId: created.clerkId };
}

// ── §8.5 table, one function per row ────────────────────────────────────────

async function resolveLinkIntent(db, ctx) {
  const { tenantId, provider, linkUserId, hash, hashes, version, affiliations } = ctx;
  if (!(await isMember(db, tenantId, linkUserId))) throw new SsoReject("not_available", "link_not_member");
  const outcome = await linkExistingUser(db, {
    tenantId,
    providerId: provider.id,
    userId: linkUserId,
    hash,
    hashes,
    version,
    affiliations,
    linkedVia: "signin",
  });
  if (outcome !== "linked") throw new SsoReject("already_linked", outcome);
  logSafely({ db, type: "sso_link", tenantId, userId: linkUserId, payload: { reason: "connect" } });
  return { status: "ok", userId: linkUserId, reason: "link_intent" };
}

/**
 * Exactly one users row with this address, link_by_email on, verified in
 * Clerk, member here, a plain student everywhere and not a platform owner.
 */
async function resolveByEmail(db, ctx) {
  const { tenantId, provider, mail, hash, hashes, version, affiliations } = ctx;
  const holders = await emailHolders(db, mail);
  if (holders.length === 0) return null;
  // A Clerk outage throws out of verifiedSoleHolder: it must surface, never fall through.
  const u = provider.linkByEmail ? await verifiedSoleHolder(holders, mail) : null;
  if (u && (await isPlainStudentMember(db, tenantId, u.id, u.verifiedEmail))) {
    const outcome = await linkExistingUser(db, {
      tenantId,
      providerId: provider.id,
      userId: u.id,
      hash,
      hashes,
      version,
      affiliations,
      linkedVia: "email",
    });
    if (outcome === "linked") {
      logSafely({ db, type: "sso_link", tenantId, userId: u.id, clerkId: u.clerk_id, payload: { reason: "email" } });
      return { status: "ok", userId: u.id, reason: "email" };
    }
  }
  // Someone holds this address but the auto-link rule does not apply: the
  // student signs in by email once and connects (spec §9 wording) — as the
  // account that holds THIS address (emailHash, CTL-35).
  return pendingFor(ctx, pendingEmailHash(mail, ctx));
}

// A pending_link outcome: the subject hash, the address binding (when an
// account holds the address), the ONE key version both were made with, and the
// subject's hash under every configured version (complete-link's duplicate
// check). `keyed` overrides hash/version for an existing identity that stays
// under its own version.
function pendingFor(ctx, emailHash = null, keyed = null) {
  return {
    status: "pending_link",
    hash: keyed?.hash ?? ctx.hash,
    version: keyed?.version ?? ctx.version,
    hashes: ctx.hashes,
    affiliations: ctx.affiliations,
    emailTaken: true,
    emailHash,
  };
}

async function resolveByCreating(db, clerk, ctx, retry) {
  const { tenantId, provider, mail, hash, version, affiliations, hashes } = ctx;
  const out = await createAccount(db, clerk, { tenantId, provider, mail, hash, hashes, version, affiliations });
  // Clerk already holds this address: bound to it, as in resolveByEmail.
  if (out.pending) return pendingFor(ctx, pendingEmailHash(mail, ctx));
  if (out.raced) {
    const found = await findIdentity(db, tenantId, provider.id, hashes);
    if (found) return { status: "ok", userId: found.userId, reason: "existing" };
    if (retry) return resolveByCreating(db, clerk, ctx, false);
    throw new Error("sso identity insert conflicted but no identity was found");
  }
  return { status: "ok", userId: out.userId, reason: "created" };
}

/**
 * @param {object} p
 * @param {object} p.db
 * @param {object|null} p.clerk           Clerk backend client
 * @param {number} p.tenantId             from the transaction, never the response
 * @param {object} p.provider             a usable provider of that tenant
 * @param {{subject, mail, affiliations}} p.identity  extractIdentity() output
 * @param {string|null} p.linkUserId      set when the flow began at "Connect university login"
 * @returns {Promise<{status:"ok", userId, reason} | {status:"pending_link", hash, version, hashes, affiliations, emailTaken, emailHash}>}
 * @throws SsoReject("already_linked" | "not_available")
 */
export async function resolveIdentity({ db, clerk, tenantId, provider, identity, linkUserId = null, env }) {
  const candidates = subjectHashCandidates({
    providerId: provider.id,
    subjectSource: provider.subjectSource,
    subject: identity.subject,
    env,
  });
  const hashes = candidates.map((c) => c.hash);
  const ctx = {
    tenantId,
    provider,
    linkUserId,
    hash: candidates[0].hash,
    version: candidates[0].version,
    hashes,
    mail: provider.identityMode === "email" ? identity.mail : null,
    affiliations: identity.affiliations ?? [],
    env,
  };

  const found = await findIdentity(db, tenantId, provider.id, hashes);
  if (found) {
    if (linkUserId && found.userId !== linkUserId) throw new SsoReject("already_linked", "subject_taken");
    // `keyed` is what the row is keyed under after the (upward-only) re-key:
    // the confirmation and an owner-bound pending_link must name that hash.
    const keyed = await touchIdentity(db, tenantId, found, ctx);
    if (linkUserId) {
      // "Connect university login" began in this user's own Clerk session.
      await confirmEmailLink(db, { tenantId, providerId: provider.id, userId: found.userId, hash: keyed.hash });
    } else if (found.linkedVia === "email" && (await isPrivileged(db, found.userId))) {
      // An email-made link never outlives the account being a plain student.
      return pendingFor(ctx, null, keyed);
    }
    return { status: "ok", userId: found.userId, reason: "existing" };
  }
  if (linkUserId) return resolveLinkIntent(db, ctx);
  if (provider.identityMode === "email") {
    const byEmail = await resolveByEmail(db, ctx);
    if (byEmail) return byEmail;
  }
  return resolveByCreating(db, clerk, ctx, true);
}

/**
 * redeem: the same re-check at ticket time, so a promotion (or an owner
 * allowlist change) between acs and redeem is caught too. Returns the subject
 * hash (and its key version) to confirm by sign-in when the user's link here is
 * email-made and the account is now privileged; null when a ticket may be minted.
 * @returns {Promise<{ hash: string, version: number } | null>}
 */
export async function emailLinkNeedsConfirmation(db, { tenantId, providerId, userId }) {
  const res = await db.execute(sql`
    select subject_hash, subject_key_version, linked_via from sso_identities
    where tenant_id = ${tenantId} and provider_id = ${providerId} and user_id = ${userId}
    limit 1
  `);
  const row = toRows(res)[0];
  if (!row || row.linked_via !== "email") return null;
  if (!(await isPrivileged(db, userId))) return null;
  return { hash: row.subject_hash, version: Number(row.subject_key_version) };
}

/** The user an identity with this subject hash already belongs to here, or null. */
export async function pendingIdentityOwner(db, { tenantId, providerId, hash }) {
  const res = await db.execute(sql`
    select user_id from sso_identities
    where tenant_id = ${tenantId} and provider_id = ${providerId} and subject_hash = ${hash}
    limit 1
  `);
  return toRows(res)[0]?.user_id ?? null;
}

/**
 * complete-link: attach a pending identity to the signed-in user. The caller
 * has already consumed the pending transaction and checked the membership.
 * The same user finishing for a subject they already hold confirms an
 * email-made link (linked_via → 'signin').
 */
export async function attachPendingIdentity(
  db,
  { tenantId, providerId, userId, hash, hashes = [], version, affiliations }
) {
  // The subject may be linked meanwhile under ANOTHER key version (a rollback
  // or rotation inside the pending lifetime): that row is the identity — this
  // user's own is confirmed, anyone else's is a conflict. Never a second row.
  const existing = await findIdentity(db, tenantId, providerId, hashes.length ? hashes : [hash]);
  if (existing) {
    if (existing.userId !== userId) throw new SsoReject("already_linked", "subject_taken");
    return confirmEmailLink(db, { tenantId, providerId, userId, hash: existing.subjectHash });
  }
  const outcome = await linkExistingUser(db, {
    tenantId,
    providerId,
    userId,
    hash,
    hashes,
    version,
    affiliations,
    linkedVia: "signin",
  });
  if (outcome === "linked") {
    logSafely({ db, type: "sso_link", tenantId, userId, payload: { reason: "pending" } });
    return;
  }
  // The same person finishing twice is fine; anything else is a conflict.
  if ((await pendingIdentityOwner(db, { tenantId, providerId, hash })) === userId) {
    return confirmEmailLink(db, { tenantId, providerId, userId, hash });
  }
  throw new SsoReject("already_linked", outcome);
}
