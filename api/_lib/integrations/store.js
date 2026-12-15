// Reads and writes of integration_connections / integration_runs. Every
// statement carries tenant_id; connections are addressed by (tenant, slug) or
// (tenant, id), runs by (tenant, id). The sealed secret is read in exactly one
// place (readSecret) and never leaves this process except as the plaintext a
// connector asked for.

import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import {
  INTEGRATION_CONNECTION_COLUMNS,
  INTEGRATION_RUN_COLUMNS,
  INTEGRATION_RUN_SUMMARY_COLUMNS,
} from "../../../db/columns.js";
import { connectionAad, open } from "../secretBox.js";

const IC = () => schema.integrationConnections;
const IR = () => schema.integrationRuns;

export const OPEN_STATUSES = ["queued", "running", "paused"];
export const SECRET_PURPOSE = "INTEGRATIONS_SECRET";
const LEASE_SECONDS = 280;

export class RunConflictError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export async function loadConnectionBySlug(db, tenantId, slug) {
  if (typeof slug !== "string" || !slug) return null;
  const [row] = await db
    .select(INTEGRATION_CONNECTION_COLUMNS)
    .from(IC())
    .where(and(eq(IC().tenantId, tenantId), eq(IC().slug, slug)))
    .limit(1);
  return row || null;
}

export async function loadConnectionById(db, tenantId, id) {
  const [row] = await db
    .select(INTEGRATION_CONNECTION_COLUMNS)
    .from(IC())
    .where(and(eq(IC().tenantId, tenantId), eq(IC().id, id)))
    .limit(1);
  return row || null;
}

export function listConnections(db, tenantId) {
  return db.select(INTEGRATION_CONNECTION_COLUMNS).from(IC()).where(eq(IC().tenantId, tenantId)).orderBy(IC().slug);
}

/** The plaintext secret of a connection, or null when none is set. Throws SecretBoxError. */
export async function readSecret(db, tenantId, connection) {
  if (connection.secretKeyVersion == null) return null;
  const [row] = await db
    .select({ secretCiphertext: IC().secretCiphertext })
    .from(IC())
    .where(and(eq(IC().tenantId, tenantId), eq(IC().id, connection.id)))
    .limit(1);
  if (!row?.secretCiphertext) return null;
  return open(row.secretCiphertext, { purpose: SECRET_PURPOSE, aad: connectionAad(tenantId, connection.slug) });
}

export async function loadRun(db, tenantId, runId) {
  if (!Number.isInteger(runId)) return null;
  const [row] = await db
    .select(INTEGRATION_RUN_COLUMNS)
    .from(IR())
    .where(and(eq(IR().tenantId, tenantId), eq(IR().id, runId)))
    .limit(1);
  return row || null;
}

export function listRuns(db, tenantId, connectionIds, limit) {
  if (!connectionIds.length) return [];
  return db
    .select(INTEGRATION_RUN_SUMMARY_COLUMNS)
    .from(IR())
    .where(and(eq(IR().tenantId, tenantId), inArray(IR().connectionId, connectionIds)))
    .orderBy(desc(IR().startedAt))
    .limit(limit);
}

/** The connection's open run (at most one, integration_runs_one_open_idx), or null. */
export async function loadOpenRun(db, tenantId, connectionId) {
  const [row] = await db
    .select(INTEGRATION_RUN_COLUMNS)
    .from(IR())
    .where(and(eq(IR().tenantId, tenantId), eq(IR().connectionId, connectionId), inArray(IR().status, OPEN_STATUSES)))
    .limit(1);
  return row || null;
}

export async function hasOpenRun(db, tenantId, connectionId) {
  const [row] = await db
    .select({ id: IR().id })
    .from(IR())
    .where(and(eq(IR().tenantId, tenantId), eq(IR().connectionId, connectionId), inArray(IR().status, OPEN_STATUSES)))
    .limit(1);
  return !!row;
}

export async function hasSucceededDryRun(db, tenantId, connectionId) {
  const [row] = await db
    .select({ id: IR().id })
    .from(IR())
    .where(
      and(
        eq(IR().tenantId, tenantId),
        eq(IR().connectionId, connectionId),
        eq(IR().dryRun, true),
        eq(IR().status, "succeeded")
      )
    )
    .limit(1);
  return !!row;
}

const isOpenRunViolation = (err) => {
  const code = err?.code ?? err?.cause?.code;
  const msg = String(err?.cause?.message || err?.message || "");
  return code === "23505" || msg.includes("integration_runs_one_open_idx");
};

/** Inserts a queued run; RunConflictError("run_open") while another run of the connection is open. */
export async function createRun(db, { tenantId, connectionId, trigger, actor, dryRun, entities }) {
  try {
    const [run] = await db
      .insert(IR())
      .values({
        tenantId,
        connectionId,
        trigger,
        actor: String(actor).slice(0, 64),
        dryRun,
        entities,
        status: "queued",
      })
      .returning(INTEGRATION_RUN_COLUMNS);
    return run;
  } catch (err) {
    if (isOpenRunViolation(err)) throw new RunConflictError("run_open");
    throw err;
  }
}

// The lease value doubles as the holder's fencing token: it is written at
// millisecond precision (so it round-trips through a JS Date exactly) and every
// renewal or release matches on it. A slice whose lease lapsed and was taken
// by another slice therefore neither extends nor clears the new holder's lease.
const LEASE_EXPIRY = sql`date_trunc('milliseconds', now()) + make_interval(secs => ${LEASE_SECONDS})`;

/** Takes the connection's lease; its token (epoch ms), or null when another slice holds it. */
export async function acquireLease(db, tenantId, connectionId) {
  const rows = await db
    .update(IC())
    .set({ leaseUntil: LEASE_EXPIRY })
    .where(
      and(
        eq(IC().id, connectionId),
        eq(IC().tenantId, tenantId),
        or(isNull(IC().leaseUntil), lt(IC().leaseUntil, sql`now()`))
      )
    )
    .returning({ id: IC().id, leaseUntil: IC().leaseUntil });
  return rows.length === 1 ? new Date(rows[0].leaseUntil).getTime() : null;
}

/**
 * Extends the lease this slice holds — batched with every page's writes, so an
 * unbounded CLI slice that outlives one lease period is never joined by a cron
 * or admin slice. Raises division by zero (aborting the WHOLE batch, the page's
 * writes included) when the lease is no longer `token`; the row holds the new
 * token as `lease_ms`.
 */
export function renewLeaseStatement(db, tenantId, connectionId, token) {
  return db.execute(
    sql`WITH renewed AS (UPDATE integration_connections SET lease_until = ${LEASE_EXPIRY} WHERE id = ${connectionId} AND tenant_id = ${tenantId} AND lease_until = 'epoch'::timestamptz + ${token}::bigint * interval '1 millisecond' RETURNING lease_until) SELECT 1 / count(*)::int AS lease_held, (extract(epoch FROM max(lease_until)) * 1000)::bigint AS lease_ms FROM renewed`
  );
}

/** The new token from a renewLeaseStatement result. */
export const renewedToken = (result) => Number((result?.rows || result)?.[0]?.lease_ms);

/** True for the error renewLeaseStatement raises when the lease was lost. */
export const isLeaseLost = (err) =>
  (err?.code ?? err?.cause?.code) === "22012" || /division by zero/i.test(String(err?.message || ""));

/** Releases the lease if this slice (`token`) still holds it. */
export function releaseLease(db, tenantId, connectionId, token) {
  return db
    .update(IC())
    .set({ leaseUntil: null })
    .where(and(eq(IC().id, connectionId), eq(IC().tenantId, tenantId), eq(IC().leaseUntil, new Date(token))));
}

/** After a run ends: failures counted, three in a row → status 'error' (the schedule stops). */
export function recordOutcome(db, tenantId, connectionId, succeeded) {
  const set = succeeded
    ? { consecutiveFailures: 0, updatedAt: new Date() }
    : {
        consecutiveFailures: sql`${IC().consecutiveFailures} + 1`,
        status: sql`case when ${IC().consecutiveFailures} + 1 >= 3 then 'error' else ${IC().status} end`,
        updatedAt: new Date(),
      };
  return db
    .update(IC())
    .set(set)
    .where(and(eq(IC().id, connectionId), eq(IC().tenantId, tenantId)));
}

export async function updateConnection(db, tenantId, connectionId, set) {
  const [row] = await db
    .update(IC())
    .set({ ...set, updatedAt: new Date() })
    .where(and(eq(IC().id, connectionId), eq(IC().tenantId, tenantId)))
    .returning(INTEGRATION_CONNECTION_COLUMNS);
  return row || null;
}

/** Update of an OPEN run (a run aborted meanwhile matches nothing). Returns the statement. */
export function updateOpenRun(db, tenantId, runId, set) {
  return db
    .update(IR())
    .set(set)
    .where(and(eq(IR().id, runId), eq(IR().tenantId, tenantId), inArray(IR().status, OPEN_STATUSES)))
    .returning({ id: IR().id, status: IR().status });
}
