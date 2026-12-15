// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// /api/intake — the signed-in student's autumn/spring intake for one tenant.
//   GET  ?tenant=tudelft  → { intake, intakeSetAt, springOffset, enabled }
//   POST ?tenant=tudelft { intake } → { intake, intakeSetAt, moved, stranded }
//
// Auth required (Clerk session). Anonymous requests get 401.
//
// CHANGEABLE, not set-once. This was set-once until 2026-09-08, on the reasoning
// that a wrong intake silently mis-places every course. That reasoning was
// backwards: the student is the only person who knows the right answer, and
// locking the first click meant a mis-click became a coordinator ticket — a
// student who could not fix their own plan, on a tenant whose coordinators are
// not yet watching a queue. The re-placement is the same idempotent operation
// either way, so making it repeatable removes the friction without adding a
// failure mode. See "Repeated switching" below for what it costs.
//
// `intake_set_at` — not the value — is what records "has been asked": the column
// defaults to 'autumn' so the migration is a no-op for existing rows, which
// means the value alone cannot distinguish "chose autumn" from "never asked".
// It is still stamped on every write (so the first-run picker never re-opens)
// and now also doubles as "when did they last change it".
//
// See docs/superpowers/specs/2026-09-08-intake-autumn-spring-design.md §7.1.

import { and, eq, isNull, lt, or } from "drizzle-orm";
import { schema } from "../db/client.js";
import { handleCorsAndMethod } from "./_lib/auth.js";
import { remapPlansForOffset } from "./_lib/intakeRemap.js";
import { enforceIpRateLimit } from "./_lib/ipRateLimit.js";
import { resolveStudentContext } from "./_lib/studentContext.js";
import { withErrorHandler } from "./_lib/withErrorHandler.js";

// The only two legal values. Anything else is a 400, never a silent coercion
// to autumn — a typo'd intake that quietly became 'autumn' would look correct
// and place every course in the wrong term.
const INTAKES = ["autumn", "spring"];

// Same posture as api/plans.js: authed, but a stolen token should not be able
// to hammer this route either. Reads dominate (one per page load).
const INTAKE_RATE_LIMIT = 60;
const INTAKE_RATE_WINDOW_MS = 10 * 60 * 1000;

// How long a membership is closed to further intake writes after one lands.
//
// This is NOT anti-abuse padding — it is the only thing serialising the REMAP.
// The intake write and remapPlansForOffset are separate round trips with no
// transaction around them, because drizzle's neon-http driver has neither
// interactive transactions nor a session to hold pg_advisory_lock in. So the
// compare-and-swap below protects only the metadata write: once it commits, a
// second request reads the NEW value, legitimately swaps it back, and starts a
// second remap at a different offset while the first is still writing the same
// plan_courses rows. The result is a plan mixing two offsets, which renders
// normally and is silently wrong — precisely the failure OPEN-18 named, one
// step further down the pipeline.
//
// That was unreachable while intake was set-once (every later request 409'd
// before the remap). Free switching makes it reachable by an ordinary
// double-click, since neither the picker nor useIntake blocks a second choice
// while the first is in flight.
//
// 5s is ~2.5x the observed worst-case remap (three reads plus one batched write
// per plan; a student has one to three plans) and short enough that a student
// correcting a mis-click barely notices. It is a mitigation with a stated
// bound, not a proof: a remap that outran the window would reopen the race.
// Register CTL-19.
const INTAKE_WRITE_COOLDOWN_MS = 5000;

// The tenant's declared spring offset, never derived from periods-per-year —
// a wrong guess silently mis-places every course for that tenant. Missing,
// non-integer or negative config means 0, i.e. exactly today's behaviour.
function springOffsetOf(tenant) {
  const raw = tenant?.rulesConfig?.intake?.springOffset;
  return Number.isInteger(raw) && raw >= 0 ? raw % 4 : 0;
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["GET", "POST", "OPTIONS"])) return;
  if (await enforceIpRateLimit(req, res, "intake-burst", INTAKE_RATE_LIMIT, "10 m", INTAKE_RATE_WINDOW_MS)) return;

  const ctx = await resolveStudentContext(req, res);
  if (!ctx) return;
  const { user, tenant, db } = ctx;

  // Scoped by BOTH userId and tenantId, always. A membership read or write
  // scoped by user alone would let a student see or change their intake on a
  // tenant they are not a member of.
  const scope = and(eq(schema.memberships.userId, user.id), eq(schema.memberships.tenantId, tenant.id));

  if (req.method === "GET") {
    const [membership] = await db
      .select({ intake: schema.memberships.intake, intakeSetAt: schema.memberships.intakeSetAt })
      .from(schema.memberships)
      .where(scope)
      .limit(1);
    return res.status(200).json({
      intake: membership?.intake || "autumn",
      intakeSetAt: membership?.intakeSetAt ?? null,
      springOffset: springOffsetOf(tenant),
      enabled: tenant.featureFlags?.intakeChoice === true,
    });
  }

  // The flag gates the WRITE, not just the GET's `enabled` field. Hiding the
  // picker is not access control: the endpoint is reachable by any signed-in
  // student regardless of what the UI renders, and the ADMIN undo path already
  // refuses while the flag is off (api/_lib/admin/reports.js). Without this
  // check a student on a flag-off tenant could set their intake permanently and
  // NO admin could reverse it — `intake_set_at` would be stamped, so they would
  // also never be shown the picker if the tenant enabled it later.
  if (tenant.featureFlags?.intakeChoice !== true) {
    return res.status(409).json({ error: "Intake choice is not enabled for this tenant" });
  }

  const intake = req.body?.intake;
  if (!INTAKES.includes(intake)) {
    return res.status(400).json({ error: "intake must be 'autumn' or 'spring'" });
  }

  const [existing] = await db
    .select({ intake: schema.memberships.intake, intakeSetAt: schema.memberships.intakeSetAt })
    .from(schema.memberships)
    .where(scope)
    .limit(1);
  // ensureMembership above guarantees a row; no row means the membership was
  // deleted between the two calls, and inventing one here would write an
  // unscoped orphan.
  if (!existing) {
    return res.status(409).json({ error: "No membership for this tenant" });
  }

  // COMPARE-AND-SWAP on the CURRENT value, which is what stops two concurrent
  // writes from interleaving. This used to be `intake_set_at is null`, which
  // worked only because the answer could never change; with switching allowed
  // that predicate is true at most once in a membership's life and would block
  // every legitimate change. The read and the write are still two round trips
  // with nothing held between them, so without a predicate simultaneous
  // requests would all pass the read and each run a full re-placement of the
  // same rows — a plan mixing two offsets renders normally while being silently
  // wrong. Matching on the value we just read makes exactly one of them win;
  // the losers affect zero rows and are told to retry against fresh state.
  //
  // Re-submitting the value the student already has still matches and still
  // succeeds: the remap is idempotent, so that is a no-op, not an error.
  // The cooldown rides INSIDE the same predicate rather than being a second
  // `if` above it. A read-then-check-then-write cooldown would be the very
  // check-then-act shape this predicate exists to eliminate: two requests could
  // both read an expired timestamp and both proceed. `is null` is part of the
  // clause because a first-ever answer has no timestamp, and `NULL < cutoff` is
  // NULL — without it the very first write would match zero rows.
  const intakeSetAt = new Date();
  const cutoff = new Date(intakeSetAt.getTime() - INTAKE_WRITE_COOLDOWN_MS);
  const claimed = await db
    .update(schema.memberships)
    .set({ intake, intakeSetAt })
    .where(
      and(
        scope,
        eq(schema.memberships.intake, existing.intake),
        or(isNull(schema.memberships.intakeSetAt), lt(schema.memberships.intakeSetAt, cutoff))
      )
    )
    .returning({ userId: schema.memberships.userId });
  if (!claimed || claimed.length === 0) {
    // Which of the two predicates rejected it changes what the student should
    // do, so it changes the message. This read is for wording only — never for
    // the decision, which the database already made.
    const setAtMs = existing.intakeSetAt ? new Date(existing.intakeSetAt).getTime() : 0;
    const tooSoon = setAtMs > cutoff.getTime();
    if (tooSoon) {
      return res.status(409).json({
        error: "Your last change is still being applied — try again in a moment",
        retryAfterMs: Math.max(0, setAtMs + INTAKE_WRITE_COOLDOWN_MS - intakeSetAt.getTime()),
      });
    }
    return res.status(409).json({ error: "Intake changed in another session — reload and try again" });
  }

  // Re-place the student's existing plans under their declared intake.
  //
  // Migration 0027 backfilled every row to 'autumn' with a NULL intake_set_at,
  // so this picker shows to students who ALREADY HAVE PLANS, not just to new
  // ones. Recording "spring" without moving their courses would leave every
  // column meaning a different term than the one the course sits in — the plan
  // would still render, and be quietly wrong.
  //
  // Same helper the admin correction uses, so both paths agree. Autumn is
  // offset 0, which is where the plan already is, so this is a no-op for the
  // common answer.
  //
  // REPEATED SWITCHING. The remap keeps every course in the column it already
  // occupies and moves ONLY the ones that column has just made impossible, to
  // the nearest column legal under the new offset. So flipping back and forth
  // does not grind a plan down: a course legal under both intakes never moves
  // at all, and one legal under only one of them moves out and back along the
  // same rule. What is NOT guaranteed is byte-identical restoration — a course
  // with several legal columns can return to a different one than it left, and
  // a deliberately late placement is not preserved as deliberate. That residue
  // is CTL-18 in docs/security/register.md; it is the price of letting a
  // student fix their own mistake instead of filing a coordinator ticket.
  const offset = springOffsetOf(tenant) && intake === "spring" ? springOffsetOf(tenant) : 0;
  let remap = { moved: 0, stranded: [] };
  try {
    remap = await remapPlansForOffset(db, schema, tenant, user.id, offset);
  } catch (err) {
    // The intake itself is recorded, and the remap is idempotent, so a failure
    // here is recoverable: the student re-submitting the same answer, or an
    // admin re-issuing the same correction, converges. Failing the whole
    // request would be worse — the answer would be lost while the plan was
    // already partly moved.
    console.error("[api/intake] remap failed after recording intake:", err.message);
  }

  // Never return any other membership field — role and track_code live on the
  // same row and are none of this endpoint's business. `moved`/`stranded` are
  // this student's own plan data, so they are safe to return, and the client
  // needs `moved` to tell them their plan was rearranged.
  return res
    .status(200)
    .json({ intake, intakeSetAt: intakeSetAt.toISOString(), moved: remap.moved, stranded: remap.stranded });
}

export default withErrorHandler(handler, { scope: "backend" });
