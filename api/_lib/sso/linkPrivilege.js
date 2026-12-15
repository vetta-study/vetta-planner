// Who may be signed in on an ASSERTED email address. An IdP's `mail` (or an
// LMS's `email` claim) says nothing about which Vetta account its holder has
// proven, so an auto-link by email — and every later sign-in through a link
// made that way — is allowed only for a plain student:
//
//   - every membership, on ANY tenant, is 'student' (a Clerk session is
//     global, so an advisor/admin role elsewhere counts too), and
//   - the account is not a platform owner (PLATFORM_OWNER_EMAILS): owners hold
//     no staff membership — often a plain student one — yet pass requireOwner
//     and the admin isOwner gate on every tenant.
//
// Anyone else proves their Vetta account with one interactive sign-in. The
// rule holds for the link's whole life: a student auto-linked by email and
// later promoted is refused auto sign-in until they confirm the link.

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { getVerifiedClerkEmail, OwnerAuthUnavailableError } from "../clerkVerifiedEmail.js";
import { isPlatformOwner, parseOwnerEmails } from "../ownerAuth.js";

async function membershipsOf(db, userId) {
  return toRows(await db.execute(sql`select tenant_id, role from memberships where user_id = ${userId}`));
}

const allStudent = (memberships) => memberships.every((r) => r.role === "student");

// Read per call, so a change to the allowlist applies without a cold start.
const ownerEmails = () => parseOwnerEmails(process.env.PLATFORM_OWNER_EMAILS);

/**
 * Is this account a platform owner? Its users.email first (no Clerk call),
 * then its Clerk-verified address read LIVE — the one requireOwner trusts. A
 * Clerk outage answers true: the cost is one sign-in, never an owner session.
 * Also the gate on every SSO sign-in ticket (register OPEN-26): an owner is
 * never signed in through a university login, however the link was made.
 */
export async function isOwnerAccount(db, userId) {
  const owners = ownerEmails();
  if (owners.length === 0) return false;
  const u = toRows(await db.execute(sql`select email, clerk_id from users where id = ${userId} limit 1`))[0];
  if (!u) return false;
  if (isPlatformOwner(u.email, owners)) return true;
  try {
    // Live, not the 5-minute cache: an owner added to Clerk a minute ago counts now.
    return isPlatformOwner(await getVerifiedClerkEmail(u.clerk_id, { fresh: true }), owners);
  } catch (err) {
    if (err instanceof OwnerAuthUnavailableError) return true;
    throw err;
  }
}

/** Any non-student membership on any tenant, or a platform owner: never signed in on an email claim. */
export async function isPrivileged(db, userId) {
  return !allStudent(await membershipsOf(db, userId)) || (await isOwnerAccount(db, userId));
}

/**
 * May an asserted address auto-link this account? Only a member of THIS
 * tenant who is a plain student everywhere and whose Clerk-verified address
 * (already fetched by the caller) is not an owner's.
 */
export async function isPlainStudentMember(db, tenantId, userId, verifiedEmail) {
  if (isPlatformOwner(verifiedEmail, ownerEmails())) return false;
  const rows = await membershipsOf(db, userId);
  return rows.some((r) => Number(r.tenant_id) === Number(tenantId)) && allStudent(rows);
}
