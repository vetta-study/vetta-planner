// The email half of auto-linking, shared by university login
// (api/_lib/sso/identity.js resolveByEmail) and LTI (api/_lib/lti/identity.js
// linkByEmail). WHO may be linked is the shared rule in ./linkPrivilege.js
// (plain students only, never staff, admins or platform owners); this
// module only answers "which single account holds this address, and does
// Clerk confirm it as that account's VERIFIED primary email".

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { getVerifiedClerkEmail } from "../clerkVerifiedEmail.js";

/** Up to two users rows holding this (lower-cased) address. */
export async function emailHolders(db, mail) {
  const res = await db.execute(sql`
    select id, clerk_id from users where lower(email) = ${mail} and email <> '' limit 2
  `);
  return toRows(res);
}

/**
 * The one holder whose Clerk-verified primary email equals `mail`, as
 * { id, clerk_id, verifiedEmail }; null when there is not exactly one holder
 * or Clerk does not confirm it. A Clerk outage is deliberately NOT caught: it
 * must surface, never fall through to a link.
 */
export async function verifiedSoleHolder(holders, mail) {
  if (holders.length !== 1) return null;
  const [u] = holders;
  // Live, not the 5-minute cache: this decides whose account the identity joins.
  const verified = await getVerifiedClerkEmail(u.clerk_id, { fresh: true });
  if (!verified || verified.toLowerCase() !== mail) return null;
  return { id: u.id, clerk_id: u.clerk_id, verifiedEmail: verified };
}
