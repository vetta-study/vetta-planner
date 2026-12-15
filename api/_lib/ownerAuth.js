// Platform-owner gate for the cross-tenant Command Center hub (api/owner/[action].js).
//
// Deliberately NOT a DB role: owners are a hardcoded env allowlist
// (PLATFORM_OWNER_EMAILS) so the capability can never be granted by accident
// via a tenant admin UI. The gate requires a Clerk-VERIFIED email — not the
// `users.email` DB column (populated by fetchClerkUserProfile in auth.js,
// which does NOT check verification.status and must never be reused here),
// because the JWT itself carries no email claim (verifyClerkSessionInner
// resolves only { clerkId }), so trusting an unverified profile email would
// let an attacker who can attach an arbitrary unverified address to their
// Clerk profile pass the gate.

import { getDb } from "../../db/client.js";
import { getOrCreateUser } from "./auth.js";
// getVerifiedClerkEmail + its breaker/cache live in their own module so
// auth.js can use them too without closing an import cycle through this file.
// Re-exported below: api/admin/[action].js imports both from here.
import { getVerifiedClerkEmail, OwnerAuthUnavailableError } from "./clerkVerifiedEmail.js";

export { getVerifiedClerkEmail, OwnerAuthUnavailableError };

/**
 * Parse a comma-separated env value into a lowercase, trimmed, de-duped set
 * of emails. Empty/whitespace entries are dropped. Never throws.
 * @param {string|undefined|null} envStr
 * @returns {string[]}
 */
export function parseOwnerEmails(envStr) {
  return [
    ...new Set(
      (envStr || "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    ),
  ];
}

/**
 * True when `email` matches an entry in `list`, case-insensitively. An
 * empty/falsy email is always false, even against an empty list — never let
 * two falsy values compare equal.
 * @param {string|null|undefined} email
 * @param {string[]} list
 * @returns {boolean}
 */
export function isPlatformOwner(email, list) {
  if (!email) return false;
  return list.includes(email.trim().toLowerCase());
}

/**
 * Shared owner gate for owner-only routers (api/owner/[action].js): signed-in
 * + PLATFORM_OWNER_EMAILS configured + a
 * Clerk-verified email on that allowlist. A Clerk-fetch failure denies
 * (503) — there is no fallback path here, so "unavailable" must never
 * resolve to "allowed". Callers must read `ownerEmails` from their own env
 * parse (see parseOwnerEmails above) since it's cheap and cacheable at
 * module scope per caller.
 * @param {object} req
 * @param {object} res
 * @param {string[]} ownerEmails
 * @returns {Promise<{user: object, db: object}|null>} null means the caller
 *   already wrote the response and must return immediately.
 */
export async function requireOwner(req, res, ownerEmails) {
  const user = await getOrCreateUser(req);
  if (!user) {
    res.status(401).json({ error: "Sign-in required" });
    return null;
  }
  if (ownerEmails.length === 0) {
    res.status(403).json({ error: "Owner access required" });
    return null;
  }
  let verifiedEmail;
  try {
    verifiedEmail = await getVerifiedClerkEmail(user.clerkId);
  } catch (err) {
    if (!(err instanceof OwnerAuthUnavailableError)) throw err;
    res.status(503).json({ error: "Owner verification temporarily unavailable, please retry shortly" });
    return null;
  }
  if (!isPlatformOwner(verifiedEmail, ownerEmails)) {
    res.status(403).json({ error: "Owner access required" });
    return null;
  }
  return { user, db: getDb() };
}
