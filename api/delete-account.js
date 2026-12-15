// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// DELETE /api/delete-account
// Permanently deletes the signed-in user's account:
//   1. Deletes their events and the DB user row atomically, in one db.batch()
//      (GDPR erasure; the user row cascades memberships, plans → plan_courses
//      / shares, submissions, messages, student_records, ai_dismissed_courses,
//      personal_calendar_sources / _events (the sealed TUMonline link and its
//      events, migration 0070), and nulls ai_suggestions.user_id +
//      submissions.reviewer_id)
//   2. Deletes the Clerk account

import { createClerkClient } from "@clerk/backend";
import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { handleCorsAndMethod, resolveUserByClerkId, verifyClerkSession } from "./_lib/auth.js";
import { enforceIpRateLimit } from "./_lib/ipRateLimit.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

function getClerkClient() {
  const key = process.env.CLERK_SECRET_KEY;
  if (!key) return null;
  return createClerkClient({ secretKey: key });
}

// Destructive and irreversible — a tight cap, not a burst allowance.
// Security register OPEN-06.
const DELETE_ACCOUNT_RATE_LIMIT = 5;
const DELETE_ACCOUNT_RATE_WINDOW_MS = 10 * 60 * 1000;

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["DELETE", "OPTIONS"])) return;
  if (
    await enforceIpRateLimit(
      req,
      res,
      "delete-account-burst",
      DELETE_ACCOUNT_RATE_LIMIT,
      "10 m",
      DELETE_ACCOUNT_RATE_WINDOW_MS
    )
  )
    return;

  // Must be authenticated.
  const session = await verifyClerkSession(req);
  if (!session?.clerkId) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const db = getDb();

    // Resolve local user row. Goes through resolveUserByClerkId rather than a
    // bare clerk_id select so that a user who has not yet been re-linked after
    // a Clerk instance migration still resolves to their real row. A miss here
    // does not stop the Clerk deletion below, so a silent miss would delete the
    // login and leave every plan, submission and SIS record in place — the
    // opposite of what this endpoint promises.
    const user = await resolveUserByClerkId(db, session.clerkId);

    if (user) {
      // 1. Events + user row go out as ONE db.batch(). Atomicity is the whole
      //    point: these used to be two sequential awaits, so when the users
      //    DELETE hit a 23503 (submissions.reviewer_id was ON DELETE NO ACTION
      //    until scripts/migrations/0015) the events DELETE had already
      //    committed — the caller got a generic 500 and the account survived
      //    with its history destroyed. Now either both land or neither does,
      //    and a failed attempt is safely retryable.
      //
      //    db.batch(), not db.transaction(): the neon-http driver throws
      //    "No transactions support in neon-http driver" for interactive
      //    transactions (drizzle-orm/neon-http/session.js:151), but batch()
      //    maps to the Neon HTTP transaction endpoint, which wraps the whole
      //    array in a single BEGIN/COMMIT round-trip. One caveat if you extend
      //    this array: @neondatabase/serverless ignores per-query options
      //    inside transaction(), so a batched statement that adds .returning()
      //    will not get the arrayMode drizzle asks for on its behalf. Harmless
      //    for two bare DELETEs (drizzle skips result mapping when there are
      //    no fields), but it is a real trap for anything that reads rows back.
      //
      //    Order is load-bearing: events MUST be deleted before the users row.
      //    events.user_id is ON DELETE SET NULL, so deleting the user first
      //    would orphan those rows (user_id nulled, anon_id + payload intact)
      //    instead of erasing them, and the events DELETE would match nothing.
      await db.batch([
        // Events: FK is set null, not cascade — delete explicitly for GDPR.
        db.delete(schema.events).where(eq(schema.events.userId, user.id)),
        // Cascades: memberships, plans → plan_courses / shares, submissions,
        // messages, student_records, ai_dismissed_courses.
        db.delete(schema.users).where(eq(schema.users.id, user.id)),
      ]);
    }

    // 3. Delete from Clerk (do this last — if DB fails we can retry; Clerk
    //    deletion is irreversible and the user would be locked out otherwise).
    const clerk = getClerkClient();
    if (clerk) {
      try {
        await clerk.users.deleteUser(session.clerkId);
      } catch (clerkErr) {
        // Log but don't fail — DB data is already gone; Clerk orphan is non-critical.
        console.warn("[delete-account] Clerk deletion failed:", clerkErr.message);
      }
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("[delete-account]", err);
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });
