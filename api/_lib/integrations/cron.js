// The integrations cron tick (docs/integrations/03-spec.md §I1.4 "Cron"),
// served as the MACHINE action /api/admin/integrations-cron (CRON_SECRET).
//
// One tick: (0) clears previews of runs older than 30 days (amendment 6);
// (1) creates runs for due connections of tenants with featureFlags.integrations
// and a serverSafe provider (a `dry_run` connection only ever gets dry runs);
// (2) resumes queued/paused runs and `running` ones whose heartbeat is older
// than 6 min, oldest first; (3) slices until 240 s; at most 3 of each per tick.
//
// The queries below are the only cross-tenant reads in the integration layer.
// Each one returns tenant ids, and every write that follows passes that row's
// own tenant id (runSlice, createRun, updateConnection).

import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { TENANT_COLUMNS } from "../../../db/columns.js";
import { getConnector, isServerSafe, needsSecret, serverSafeScope } from "./registry.js";
import { runSlice } from "./runner.js";
import { createRun, RunConflictError, updateConnection } from "./store.js";

export const CRON_BUDGET_MS = 240_000;
const MAX_PER_TICK = 3;
const PREVIEW_BATCH = 500;
const MIN_SLICE_MS = 10_000;
const PERIOD_S = { hourly: 3600, daily: 86_400, weekly: 604_800 };

const IC = () => schema.integrationConnections;
const IR = () => schema.integrationRuns;
const TN = () => schema.tenants;
const flagOn = () => sql`${TN().featureFlags}->>'integrations' = 'true'`;

const RUNNABLE = ["dry_run", "active"];

/** next_run_at for a schedule, with a stable 0–10 min jitter per connection; null for manual. */
function nextRunAt(schedule, connectionId, now = new Date()) {
  const period = PERIOD_S[schedule];
  if (!period) return null;
  const jitter = (Number(connectionId) * 7919) % 601;
  return new Date(now.getTime() + (period + jitter) * 1000);
}

/**
 * next_run_at after a connection's status or schedule was set (the admin
 * status action and scripts/integration-connection.mjs): null unless the
 * connection is runnable and on a schedule.
 */
export function scheduledNextRun({ id, status, schedule }, now = new Date()) {
  return RUNNABLE.includes(status) ? nextRunAt(schedule, id, now) : null;
}

/**
 * Amendment 6: a run's preview is kept 30 days. Bounded (500 runs per tick,
 * spec §I1.2) and touches no other column. Cross-tenant on purpose: it only
 * ever nulls a preview by run id.
 */
export async function clearOldPreviews(db) {
  const old = await db
    .select({ id: IR().id })
    .from(IR())
    .where(and(isNotNull(IR().preview), lt(IR().startedAt, sql`now() - interval '30 days'`)))
    .orderBy(asc(IR().id))
    .limit(PREVIEW_BATCH);
  if (!old.length) return 0;
  await db
    .update(IR())
    .set({ preview: null })
    .where(
      inArray(
        IR().id,
        old.map((r) => r.id)
      )
    );
  return old.length;
}

async function loadTenant(db, tenantId) {
  const [t] = await db.select(TENANT_COLUMNS).from(TN()).where(eq(TN().id, tenantId)).limit(1);
  return t || null;
}

function dueConnections(db) {
  return db
    .select({
      id: IC().id,
      tenantId: IC().tenantId,
      provider: IC().provider,
      config: IC().config,
      status: IC().status,
      schedule: IC().schedule,
      secretKeyVersion: IC().secretKeyVersion,
    })
    .from(IC())
    .innerJoin(TN(), eq(TN().id, IC().tenantId))
    .where(and(inArray(IC().status, RUNNABLE), lte(IC().nextRunAt, sql`now()`), flagOn()))
    .orderBy(asc(IC().nextRunAt))
    .limit(MAX_PER_TICK);
}

// One due connection: next_run_at moves on even when no run starts.
async function scheduleOne(db, c) {
  const connector = getConnector(c.provider);
  await updateConnection(db, c.tenantId, c.id, { nextRunAt: nextRunAt(c.schedule, c.id) });
  if (!isServerSafe(connector, c.config)) return;
  if (needsSecret(connector, c.config) && c.secretKeyVersion == null) return; // "Waiting for credentials"
  try {
    await createRun(db, {
      tenantId: c.tenantId,
      connectionId: c.id,
      trigger: "cron",
      actor: "cron",
      dryRun: c.status === "dry_run",
      entities: connector.entities,
    });
  } catch (err) {
    if (!(err instanceof RunConflictError)) throw err;
  }
}

// Creates this tick's scheduled runs. One connection's failure is logged and
// never stops another tenant's schedule.
async function scheduleDue(db) {
  for (const c of await dueConnections(db)) {
    try {
      await scheduleOne(db, c);
    } catch (err) {
      console.error(`[integrations cron] scheduling connection ${c.id} failed:`, err?.message || err);
    }
  }
}

// Every condition a run is skipped on is in the WHERE, before the LIMIT: a
// filter applied afterwards in JS let three runs the cron can never slice
// (CLI-only providers, leased connections) take every slot of every tick.
// A provider that is server-safe only for some configs (campusonline's
// co-oauth transport) is matched on those config values here too.
function serverSafeWhere() {
  const parts = serverSafeScope().map(({ provider, when }) =>
    when
      ? and(eq(IC().provider, provider), ...Object.entries(when).map(([k, v]) => sql`${IC().config}->>${k} = ${v}`))
      : eq(IC().provider, provider)
  );
  return parts.length ? or(...parts) : null;
}

function resumableRuns(db) {
  const serverSafe = serverSafeWhere();
  if (!serverSafe) return [];
  const stale = and(eq(IR().status, "running"), lt(IR().heartbeatAt, sql`now() - interval '6 minutes'`));
  return db
    .select({ id: IR().id, tenantId: IR().tenantId, slug: IC().slug, provider: IC().provider, config: IC().config })
    .from(IR())
    .innerJoin(IC(), and(eq(IC().id, IR().connectionId), eq(IC().tenantId, IR().tenantId)))
    .innerJoin(TN(), eq(TN().id, IR().tenantId))
    .where(
      and(
        or(inArray(IR().status, ["queued", "paused"]), stale),
        inArray(IC().status, RUNNABLE),
        // an applying run resumes only while the connection is Active
        or(eq(IR().dryRun, true), eq(IC().status, "active")),
        serverSafe,
        or(isNull(IC().leaseUntil), lt(IC().leaseUntil, sql`now()`)),
        flagOn()
      )
    )
    .orderBy(asc(IR().startedAt))
    .limit(MAX_PER_TICK);
}

// One phase of the tick; a failure is logged and the tick goes on (housekeeping
// or one shared query must never stop every tenant's schedule and runs).
async function phase(name, fn, fallback) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[integrations cron] ${name} failed:`, err?.message || err);
    return fallback;
  }
}

/** One cron tick → [{ tenant, connection, runId, status }]. */
export async function tick(db, { now = Date.now } = {}) {
  const start = now();
  await phase("clearing old previews", () => clearOldPreviews(db), 0);
  await phase("scheduling", () => scheduleDue(db), undefined);
  const ticked = [];
  for (const r of await phase("loading resumable runs", () => resumableRuns(db), [])) {
    const left = CRON_BUDGET_MS - (now() - start);
    if (left < MIN_SLICE_MS) break;
    if (!isServerSafe(getConnector(r.provider), r.config)) continue;
    // One run's failure (a database error outside a page) never stops the
    // slices of other tenants' runs in the same tick.
    let tenant = null;
    try {
      tenant = await loadTenant(db, r.tenantId);
      if (tenant?.featureFlags?.integrations !== true) continue;
      const { run, outcome } = await runSlice(db, { tenant, runId: r.id, budgetMs: left, now });
      ticked.push({ tenant: tenant.slug, connection: r.slug, runId: r.id, status: run?.status ?? outcome });
    } catch (err) {
      console.error(`[integrations cron] run ${r.id} failed:`, err?.message || err);
      ticked.push({ tenant: tenant?.slug ?? null, connection: r.slug, runId: r.id, status: "error" });
    }
  }
  return ticked;
}
