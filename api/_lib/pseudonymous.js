// ID accounts — the Node-only half of src/lib/pseudonymous.js: key and code
// generation, hashing, the tenant-refusal error, and one DB helper.
// Spec: docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S2.
//
// Why the hashes carry no pepper: a 100-bit personal key cannot be guessed
// offline even from a database dump. A 50-bit cohort code can (hours on one
// GPU, but only from a stolen dump); codes also expire, are capped by
// max_uses, and a guessed code only creates a new, empty account in that
// cohort. Accepted in the spec.

import { createHash, randomBytes, randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  CODE_LENGTH,
  CROCKFORD,
  groupSecret,
  KEY_LENGTH,
  PSEUDONYMOUS_EMAIL_DOMAIN,
} from "../../src/lib/pseudonymous.js";
import { toRows } from "./admin/shared.js";

// Which createUser shape the production Clerk instance accepts is settled by
// the spike (scripts/spikes/pseudonymous-clerk-spike.mjs, spec S1), which has
// not run yet. "A" = no password at all (skipPasswordRequirement), the spec's
// first choice. "B" = a random 32-byte password nobody ever sees, for an
// instance where password is the only sign-in strategy. If the spike prints
// "variant B", change this one constant; nothing else depends on the choice.
export const CLERK_CREATE_USER_VARIANT = "A";

function randomCrockford(length) {
  let out = "";
  for (let i = 0; i < length; i++) out += CROCKFORD[randomInt(CROCKFORD.length)];
  return out;
}

/** 20 characters (100 bits), grouped "XXXX-XXXX-XXXX-XXXX-XXXX". */
export function generatePersonalKey() {
  return groupSecret(randomCrockford(KEY_LENGTH));
}

/** 10 characters (50 bits), grouped "XXXXX-XXXXX". */
export function generateCohortCode() {
  return groupSecret(randomCrockford(CODE_LENGTH));
}

/** A meaningless address on a domain with a null MX: "s-7kq4m9xp@anon.vetta.study". */
export function generatePseudonymousEmail() {
  return `s-${randomCrockford(8).toLowerCase()}@${PSEUDONYMOUS_EMAIL_DOMAIN}`;
}

/** sha256 hex of an already-normalized secret (normalizeSecret's output). */
export function hashSecret(normalized) {
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

/** The createUser body for the chosen variant. No name and no metadata, ever. */
export function clerkCreateUserParams(email, variant = CLERK_CREATE_USER_VARIANT) {
  if (variant === "A") return { emailAddress: [email], skipPasswordRequirement: true };
  if (variant === "B") {
    return { emailAddress: [email], password: randomBytes(32).toString("base64url"), skipPasswordChecks: true };
  }
  throw new Error(`unknown Clerk createUser variant: ${variant}`);
}

/**
 * Thrown by the membership guard (PR-B) when a request crosses the ID-account
 * boundary. reason: "join_required" (a normal account on a flagged tenant with
 * no membership) or "wrong_tenant" (an ID account on any other tenant).
 */
export class PseudonymousTenantError extends Error {
  constructor(reason) {
    super(`pseudonymous_tenant: ${reason}`);
    this.name = "PseudonymousTenantError";
    this.reason = reason;
  }
}

export function isPseudonymousTenantError(err) {
  return err instanceof PseudonymousTenantError;
}

/**
 * Students in the tenant who are NOT ID accounts: role 'student' memberships
 * whose users.email does not end with the ID-account domain. The flag and
 * cohort-code safety checks refuse while this is above 0, because flagging a
 * tenant that already has email students would lock every new one out.
 */
export async function countIdentifiedStudents(db, tenantId) {
  const res = await db.execute(sql`
    select count(*)::int as n
    from memberships m join users u on u.id = m.user_id
    where m.tenant_id = ${tenantId}
      and m.role = 'student'
      and lower(u.email) not like ${`%@${PSEUDONYMOUS_EMAIL_DOMAIN}`}
  `);
  return Number(toRows(res)[0]?.n ?? 0);
}
