// Clerk hand-off (university-login spec §8.6): the server turns a consumed
// hand-off row into a 60-second Clerk sign-in token, which the browser redeems
// with the `ticket` strategy exactly as an ID-account key is redeemed today
// (api/pseudonymous.js signin, src/pages/PseudonymousJoin.jsx). The token is
// minted at redeem time and exists only in that one response body; the
// hand-off row holds a user id, nothing secret.

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { SsoReject } from "./saml.js";

// Always passed: Clerk's default sign-in token lifetime is 30 days.
export const SIGN_IN_TOKEN_TTL_S = 60;

const clerkErrorCode = (err) => err?.errors?.[0]?.code || null;

/** The Clerk id of a user who is a member of this tenant, or null. */
export async function clerkIdForMember(db, tenantId, userId) {
  const res = await db.execute(sql`
    select u.clerk_id from users u join memberships m on m.user_id = u.id
    where u.id = ${userId} and m.tenant_id = ${tenantId}
    limit 1
  `);
  return toRows(res)[0]?.clerk_id ?? null;
}

/** A 60 s sign-in ticket for this Clerk user; SsoReject("account_gone") on a Clerk 404. */
export async function mintSignInTicket(clerk, clerkId) {
  if (!clerk) throw new Error("Clerk backend client is not configured");
  try {
    const { token } = await clerk.signInTokens.createSignInToken({
      userId: clerkId,
      expiresInSeconds: SIGN_IN_TOKEN_TTL_S,
    });
    return token;
  } catch (err) {
    if (err?.status === 404 || clerkErrorCode(err) === "resource_not_found") throw new SsoReject("account_gone");
    console.error("[sso] sign-in token failed:", clerkErrorCode(err) || err?.message);
    throw err;
  }
}
