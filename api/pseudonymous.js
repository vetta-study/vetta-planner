// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// POST /api/pseudonymous?action=join|signin&tenant=<slug>
// ID accounts (no name, no email). Spec:
// docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S5.
//
//   join    { code } -> 201 { key, pseudonym }
//           Claims one use of a faculty cohort code, creates a Clerk user with a
//           meaningless @anon.vetta.study address and no name, then the users
//           row, a student membership and the key's hash in one db.batch().
//           The key is returned once and stored nowhere on our side.
//   signin  { key }  -> 200 { ticket }
//           Looks the key's hash up in this tenant and mints a 120-second Clerk
//           sign-in token; the browser redeems it with the `ticket` strategy.
//
// INERT until go-live: every request answers 404 unless the tenant is flagged
// (featureFlags.pseudonymousStudents === true). The DB flag is the single
// source of truth here; PSEUDONYMOUS_SLUGS (src/lib/pseudonymous.js) is only
// the client's routing list and opens nothing on the server.
//
// Never logs a request body. Errors log err.message and the Clerk error code
// only, never the code, the key or the address.

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import {
  CODE_LENGTH,
  isPseudonymousTenant,
  KEY_LENGTH,
  normalizeSecret,
  pseudonymLabel,
} from "../src/lib/pseudonymous.js";
import { toRows } from "./_lib/admin/shared.js";
import { getClerkClient, handleCorsAndMethod } from "./_lib/auth.js";
import { enforceIpRateLimit } from "./_lib/ipRateLimit.js";
import { logServerEvent } from "./_lib/logServerEvent.js";
import {
  clerkCreateUserParams,
  generatePersonalKey,
  generatePseudonymousEmail,
  hashSecret,
} from "./_lib/pseudonymous.js";
import { resolveTenant } from "./_lib/tenant.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

const ACTIONS = new Set(["join", "signin"]);

// 300 per 10 minutes per IP and action: a whole lecture hall can share one
// eduroam address. max_uses is what bounds account creation; guessing a key
// or a code is infeasible at any rate this allows.
const RATE_LIMIT = 300;
const RATE_WINDOW_LABEL = "10 m";
const RATE_WINDOW_MS = 10 * 60 * 1000;

const CREATE_USER_ATTEMPTS = 3;
const SIGN_IN_TOKEN_TTL_S = 120;

const clerkErrorCode = (err) => err?.errors?.[0]?.code || null;

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try {
      const parsed = JSON.parse(req.body);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

// Fire-and-forget, and never allowed to fail a request that already committed.
function logSafely(event) {
  try {
    logServerEvent(event);
  } catch (err) {
    console.warn(`[pseudonymous] ${event.type} log failed:`, err?.message);
  }
}

async function createClerkUser(clerk) {
  for (let attempt = 1; ; attempt++) {
    const email = generatePseudonymousEmail();
    try {
      const user = await clerk.users.createUser(clerkCreateUserParams(email));
      return { clerkId: user.id, email };
    } catch (err) {
      // A random 8-character address colliding is rare; regenerate and retry.
      if (clerkErrorCode(err) === "form_identifier_exists" && attempt < CREATE_USER_ATTEMPTS) continue;
      throw err;
    }
  }
}

async function releaseUse(db, cohortCodeId) {
  try {
    await db.execute(sql`
      update pseudonymous_cohort_codes set uses = uses - 1
      where id = ${cohortCodeId} and uses > 0
    `);
  } catch (err) {
    console.error("[pseudonymous] releasing a cohort-code use failed:", err?.message);
  }
}

async function join(res, tenant, body) {
  const code = normalizeSecret(body.code, CODE_LENGTH);
  if (!code) return res.status(400).json({ error: "code_format" });

  const db = getDb();
  // Claim one use atomically: the WHERE carries every validity rule, so two
  // concurrent joins on the last use cannot both succeed. expires_at is a
  // timestamp WITHOUT time zone holding UTC (scripts/cohort-codes.mjs), so it
  // is compared with UTC wall-clock now, whatever the session time zone is.
  const claim = await db.execute(sql`
    update pseudonymous_cohort_codes set uses = uses + 1
    where code_hash = ${hashSecret(code)} and tenant_id = ${tenant.id}
      and revoked_at is null and expires_at > (now() at time zone 'utc') and uses < max_uses
    returning id
  `);
  const cohortCodeId = toRows(claim)[0]?.id;
  if (cohortCodeId == null) return res.status(403).json({ error: "code_invalid" });

  const clerk = getClerkClient();
  const key = generatePersonalKey();
  const userId = randomUUID();
  let clerkId = null;
  let email;
  // Everything from the claim to the commit: any failure undoes the Clerk
  // user and gives the use back, then rethrows (500 + incident).
  try {
    if (!clerk) throw new Error("Clerk backend client is not configured");
    ({ clerkId, email } = await createClerkUser(clerk));

    // One db.batch(), no .returning(): see api/delete-account.js for why
    // batch() (Neon's HTTP transaction) and why returning() is a trap inside it.
    await db.batch([
      db.insert(schema.users).values({ id: userId, clerkId, email, name: null }),
      db.insert(schema.memberships).values({ userId, tenantId: tenant.id }),
      db.insert(schema.pseudonymousCredentials).values({
        userId,
        tenantId: tenant.id,
        keyHash: hashSecret(normalizeSecret(key, KEY_LENGTH)),
        cohortCodeId,
      }),
    ]);
  } catch (err) {
    if (clerkId) {
      try {
        await clerk.users.deleteUser(clerkId);
      } catch (clerkErr) {
        console.error("[pseudonymous] compensating Clerk delete failed:", clerkErrorCode(clerkErr) || "unknown");
      }
    }
    await releaseUse(db, cohortCodeId);
    console.error("[pseudonymous] join failed:", clerkErrorCode(err) || err?.message);
    throw err;
  }

  // Committed. Nothing below may fail the request: the key exists only in
  // this response now. auth_sign_up has the same shape as api/_lib/auth.js
  // writes (it feeds the acquisition tiles); it does NOT place these students
  // in funnel F1 step 2.
  logSafely({
    db,
    type: "auth_sign_up",
    tenantId: null,
    userId,
    clerkId,
    payload: { has_email: false, has_name: false },
  });
  logSafely({ db, type: "pseudonymous_join", tenantId: tenant.id, userId, clerkId, payload: {} });

  return res.status(201).json({ key, pseudonym: pseudonymLabel(email) });
}

function isClerkUserMissing(err) {
  return err?.status === 404 || clerkErrorCode(err) === "resource_not_found";
}

async function signin(res, tenant, body) {
  const key = normalizeSecret(body.key, KEY_LENGTH);
  if (!key) return res.status(400).json({ error: "key_format" });

  const db = getDb();
  const lookup = await db.execute(sql`
    select c.user_id, u.clerk_id
    from pseudonymous_credentials c join users u on u.id = c.user_id
    where c.key_hash = ${hashSecret(key)} and c.tenant_id = ${tenant.id}
    limit 1
  `);
  const found = toRows(lookup)[0];
  if (!found) return res.status(401).json({ error: "key_invalid" });

  const clerk = getClerkClient();
  if (!clerk) throw new Error("Clerk backend client is not configured");
  let token;
  try {
    ({ token } = await clerk.signInTokens.createSignInToken({
      userId: found.clerk_id,
      expiresInSeconds: SIGN_IN_TOKEN_TTL_S,
    }));
  } catch (err) {
    if (isClerkUserMissing(err)) return res.status(401).json({ error: "key_invalid" });
    console.error("[pseudonymous] sign-in token failed:", clerkErrorCode(err) || err?.message);
    throw err;
  }

  // Bookkeeping only: a failed stamp must not cost the student their sign-in.
  try {
    await db.execute(sql`
      update pseudonymous_credentials set last_used_at = now()
      where user_id = ${found.user_id} and tenant_id = ${tenant.id}
    `);
  } catch (err) {
    console.warn("[pseudonymous] last_used_at stamp failed:", err?.message);
  }
  logSafely({
    db,
    type: "pseudonymous_signin",
    tenantId: tenant.id,
    userId: found.user_id,
    clerkId: found.clerk_id,
    payload: {},
  });

  return res.status(200).json({ ticket: token });
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["POST", "OPTIONS"])) return;

  const action = req.query?.action;
  if (!ACTIONS.has(action)) return res.status(400).json({ error: "bad_action" });

  if (await enforceIpRateLimit(req, res, `pseudo-${action}`, RATE_LIMIT, RATE_WINDOW_LABEL, RATE_WINDOW_MS)) return;

  // Same answer for an unknown slug and an unflagged tenant.
  const tenant = await resolveTenant(req);
  if (!isPseudonymousTenant(tenant)) {
    return res.status(404).json({ error: "not_found" });
  }

  const body = readBody(req);
  return action === "join" ? join(res, tenant, body) : signin(res, tenant, body);
}

export default withErrorHandler(handler, { scope: "backend" });
