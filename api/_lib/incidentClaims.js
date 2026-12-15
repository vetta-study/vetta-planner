/**
 * Atomic incident status claims.
 *
 * The monitor crons (monitor-scan / monitor-watch) run on overlapping external
 * schedules with no distributed lock, so two ticks can pick up the same
 * incident row. There are no transactions on the neon-http driver; the
 * atomicity primitive here is a conditional UPDATE ... WHERE ... RETURNING —
 * exactly one concurrent caller sees a returned row and becomes the owner.
 */

import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { schema } from "../../db/client.js";

/** Lease duration for healing-pipeline ticks; an unreleased (crashed) lease self-expires. */
const HEALING_LEASE_MS = 120_000;

/**
 * Builds the `autoActionTaken || entry::jsonb` append expression shared by
 * every call site that appends one entry to the incidents.autoActionTaken
 * jsonb array — either standalone (appendIncidentAction, below) or merged
 * into a larger `.set({...})` alongside other columns (e.g. a CAS'd
 * status/watchUntil update in api/admin/[action].js).
 */
export function appendAutoActionSql(entry) {
  return sql`${schema.incidents.autoActionTaken} || ${JSON.stringify([entry])}::jsonb`;
}

/** Appends a single entry to incidents.autoActionTaken for one incident (no status/CAS check). */
export async function appendIncidentAction(db, id, entry) {
  await db
    .update(schema.incidents)
    .set({ autoActionTaken: appendAutoActionSql(entry) })
    .where(eq(schema.incidents.id, id));
}

/**
 * Atomically move an incident from `from` to `to` (optionally setting extra
 * columns in the same UPDATE). Returns true iff THIS caller won the
 * transition — false means another tick already moved the row (or it was
 * terminalized) and the caller must not proceed.
 */
export async function claimIncidentStatus(db, id, from, to, extraSet = {}) {
  const rows = await db
    .update(schema.incidents)
    .set({ status: to, ...extraSet })
    .where(and(eq(schema.incidents.id, id), eq(schema.incidents.status, from)))
    .returning({ id: schema.incidents.id });
  return rows.length > 0;
}

/**
 * Acquire the 120s healing lease for an incident. Returns true iff acquired:
 * the row is still 'healing' and no other tick holds an unexpired lease.
 * Guards advancePipeline, whose side effects (openPR, merge) happen BEFORE
 * their action-log appends — an append-CAS would detect the race too late.
 */
export async function claimHealingLease(db, id) {
  const now = new Date();
  const rows = await db
    .update(schema.incidents)
    .set({ leaseUntil: new Date(now.getTime() + HEALING_LEASE_MS) })
    .where(
      and(
        eq(schema.incidents.id, id),
        eq(schema.incidents.status, "healing"),
        or(isNull(schema.incidents.leaseUntil), lt(schema.incidents.leaseUntil, now))
      )
    )
    .returning({ id: schema.incidents.id });
  return rows.length > 0;
}

/** Release the healing lease (best-effort; expiry covers a missed release). */
export async function releaseHealingLease(db, id) {
  await db.update(schema.incidents).set({ leaseUntil: null }).where(eq(schema.incidents.id, id));
}
