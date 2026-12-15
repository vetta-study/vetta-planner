// The run engine (docs/integrations/03-spec.md §I1.4). A run is processed in
// slices that fit the Vercel budget: cron 240 s inside a maxDuration-300
// function, admin "Run"/"Continue" 50 s, the CLI unbounded. Each page is one
// unit of work: its external_ids writes, the run's cursor/counts and the lease
// renewal land in ONE db.batch. Timetable rows are written before that batch
// by saveCourseTimetable (its own batch, under the term lock), so a crash in
// between leaves rows without links — harmless, because a re-run of a page is
// idempotent: its diff is recomputed against the current state and pairing
// adopts an unlinked row with the identical slot.
//
// States: queued → running → paused (deadline) → running … → succeeded |
// failed | aborted. One slice at a time per connection (the lease); one open
// run per connection (integration_runs_one_open_idx).

import { SecretBoxError } from "../secretBox.js";
import { processPage } from "./page.js";
import { addError, countsFor, previewSize, sanitize, skip } from "./progress.js";
import { getConnector, namespaceOf } from "./registry.js";
import { noteDeclaredScope, retireStep } from "./retire.js";
import { createSafeHttp, SafeHttpError } from "./safeHttp.js";
import {
  acquireLease,
  isLeaseLost,
  loadConnectionById,
  loadRun,
  OPEN_STATUSES,
  readSecret,
  recordOutcome,
  releaseLease,
  renewedToken,
  renewLeaseStatement,
  updateOpenRun,
} from "./store.js";

export const BUDGET_MS = { cron: 240_000, admin: 50_000, cli: Number.POSITIVE_INFINITY };
const MIN_PAGE_MS = 2_000;
const MAX_PAGE_ERRORS = 3;

function initState(run) {
  const preview = run.preview?.items
    ? { items: [...run.preview.items], truncated: !!run.preview.truncated }
    : { items: [], truncated: false };
  return {
    cursor: { phase: "fetch", entityIndex: 0, page: null, complete: {}, pageErrors: 0, retireAfter: 0, ...run.cursor },
    counts: { ...(run.counts || {}) },
    errors: [...(run.errors || [])],
    preview,
    // The 256 KB preview cap spans the whole run, not one slice.
    previewBytes: previewSize(preview.items),
    pageMs: MIN_PAGE_MS,
    http: { requests: 0, bytes: 0 },
  };
}

// What a step may change in memory. A step that does not complete (it threw,
// or returned fatal) is rolled back to this before its failure is recorded, so
// a retried page never counts its records, skips or previews twice. errors and
// preview items are append-only, so their lengths are enough.
function snapshot(state) {
  return {
    cursor: structuredClone(state.cursor),
    counts: structuredClone(state.counts),
    errors: state.errors.length,
    items: state.preview.items.length,
    truncated: state.preview.truncated,
    previewBytes: state.previewBytes,
  };
}

function restore(state, snap) {
  state.cursor = snap.cursor;
  state.counts = snap.counts;
  state.errors.length = snap.errors;
  state.preview.items.length = snap.items;
  state.preview.truncated = snap.truncated;
  state.previewBytes = snap.previewBytes;
}

function connectorContext(db, tenant, connection, connector, now, deadline) {
  const config = connection.config || {};
  return {
    db: { select: (...a) => db.select(...a) },
    tenant,
    connection,
    config,
    secret: () => readSecret(db, tenant.id, connection),
    // Every call is bounded by the slice's own deadline as well as safeHttp's per-call cap.
    http: createSafeHttp({
      hosts: connector.hosts(config),
      minIntervalMs: config.minIntervalMs ?? 1000,
      deadline,
      now,
    }),
    now,
    deadline,
    log: (msg) => console.log(`[integrations ${tenant.slug}/${connection.slug}]`, sanitize(msg)),
  };
}

function runContext(db, opts, run, connection, connector, deadline) {
  const connectorCtx = connectorContext(db, opts.tenant, connection, connector, opts.now, deadline);
  return {
    db,
    tenant: opts.tenant,
    tenantId: opts.tenant.id,
    runId: run.id,
    dryRun: run.dryRun,
    entities: Array.isArray(run.entities) && run.entities.length ? run.entities : connector.entities,
    namespace: namespaceOf(connector, connection),
    provider: connection.provider,
    connector,
    connectorCtx,
    cache: {},
  };
}

// Run fields persisted after every step (and at pause/finish).
function progressSet(rctx, state) {
  const stats = rctx.connectorCtx.http.stats;
  state.counts.requests = (state.counts.requests || 0) + stats.requests - state.http.requests;
  state.counts.bytes = (state.counts.bytes || 0) + stats.bytes - state.http.bytes;
  state.http = { ...stats };
  return {
    cursor: state.cursor,
    counts: state.counts,
    errors: state.errors,
    preview: state.preview,
    heartbeatAt: new Date(),
  };
}

// Thrown out of the loop when this slice's lease lapsed and another slice took
// the connection: nothing of the batch was written, the slice just stops.
class LeaseLost extends Error {}

/**
 * One batch under the slice's lease: the renewal comes first and aborts the
 * whole batch when the lease is no longer this slice's (store.js fencing token).
 * @returns the results of `statements`
 */
async function leasedBatch(rctx, statements) {
  const lease = rctx.lease;
  let results;
  try {
    results = await rctx.db.batch([
      renewLeaseStatement(rctx.db, rctx.tenantId, rctx.connectionId, lease.token),
      ...statements,
    ]);
  } catch (err) {
    if (isLeaseLost(err)) throw new LeaseLost();
    throw err;
  }
  // An unreadable token keeps the old one: the next renewal then fails safe (lease lost).
  const next = renewedToken(results[0]);
  if (Number.isFinite(next)) lease.token = next;
  return results.slice(1);
}

/**
 * Persists one step's statements together with the run's progress and a lease
 * renewal; false when the run was closed meanwhile.
 */
async function persist(rctx, state, statements) {
  const runUpdate = updateOpenRun(rctx.db, rctx.tenantId, rctx.runId, progressSet(rctx, state));
  const results = await leasedBatch(rctx, [...statements, runUpdate]);
  return (results[results.length - 1] || []).length === 1;
}

async function pause(rctx, state) {
  await leasedBatch(rctx, [
    updateOpenRun(rctx.db, rctx.tenantId, rctx.runId, { ...progressSet(rctx, state), status: "paused" }),
  ]);
  return "paused";
}

function pageFailure(state, entity, err) {
  state.cursor.pageErrors = (state.cursor.pageErrors || 0) + 1;
  const code = err instanceof SecretBoxError ? "integrations_key_missing" : err?.code || "fetch_failed";
  addError(state, { entity, code, message: err?.message || code });
  if (err instanceof SecretBoxError) return { code, message: `secret ${err.code}` };
  // A connector's own verdict that retrying cannot help (a rejected feed): fail now,
  // listing the problems it found. The details ride on the fatal so finish()
  // records them after the loop rolls the failed step's state back.
  if (err?.fatal === true) {
    const details = Array.isArray(err.details) ? err.details : [];
    return { code, message: err.message || code, entity, details };
  }
  if (state.cursor.pageErrors >= MAX_PAGE_ERRORS)
    return { code, message: `${MAX_PAGE_ERRORS} page errors on ${entity}` };
  return null;
}

// Inputs a connector dropped before normalising (a cache hit, a 404) are counted
// as skipped, not as normalisation failures (those can fail the run).
function countPageSkips(state, entity, skipped) {
  const c = countsFor(state, entity);
  for (const [reason, n] of Object.entries(skipped || {})) if (Number.isInteger(n) && n > 0) skip(c, reason, n);
}

// One fetch page of the current entity → { statements } | { fatal }.
async function fetchStep(rctx, state) {
  const cur = state.cursor;
  const entity = rctx.entities[cur.entityIndex];
  noteDeclaredScope(cur, entity, rctx.connector.retireScope?.(rctx.connectorCtx.config, entity)?.termIds);
  let page;
  try {
    page = await rctx.connector.fetchPage(rctx.connectorCtx, entity, cur.page);
  } catch (err) {
    // The slice ran out of time inside a request: not a page error — the
    // cursor is unchanged, so the run pauses now (not after more doomed
    // fetches) and the next slice re-fetches.
    if (err instanceof SafeHttpError && err.code === "deadline") return { statements: [], pause: true };
    const fatal = pageFailure(state, entity, err);
    return fatal ? { fatal } : { statements: [] };
  }
  const result = await processPage(rctx, state, entity, Array.isArray(page?.records) ? page.records : []);
  if (result.fatal) return result;
  countPageSkips(state, entity, page?.skipped);
  cur.pageErrors = 0;
  cur.page = page?.next ?? null;
  if (cur.page === null) {
    cur.complete[entity] = true;
    cur.entityIndex += 1;
  }
  return result;
}

// A step that THREW (a database error while matching or applying, a CHECK the
// adapter did not anticipate) counts as a page error like a failed fetch: the
// page is retried and the run fails after three in a row, instead of leaving
// it `running` to be resumed — and to throw again — by every cron tick. The
// database's message is logged, never stored (the admin sees a fixed text).
function stepFailure(rctx, state, err) {
  const entity = rctx.entities[state.cursor.entityIndex];
  console.error(`[integrations ${rctx.tenant.slug}] step failed:`, sanitize(err?.message || err));
  const fatal = pageFailure(state, entity, { code: "page_failed", message: "page could not be processed" });
  return fatal ? { fatal } : { statements: [] };
}

/** One step: a fetch page, or a retire batch once every entity's pass is done. */
async function step(rctx, state) {
  const cur = state.cursor;
  if (cur.phase === "fetch" && cur.entityIndex >= rctx.entities.length) {
    cur.phase = "retire";
    cur.entityIndex = 0;
    cur.retireAfter = 0;
  }
  if (cur.phase === "retire") return retireStep(rctx, state);
  return fetchStep(rctx, state);
}

async function finish(rctx, state, status, error) {
  if (error) state.counts.error = sanitize(error.message || error.code);
  if (error) addError(state, { code: error.code, message: error.message || error.code });
  // (the error list is capped)
  for (const detail of error?.details || [])
    addError(state, { entity: error.entity, code: error.code, message: detail });
  const set = { ...progressSet(rctx, state), status, finishedAt: new Date() };
  await leasedBatch(rctx, [
    updateOpenRun(rctx.db, rctx.tenantId, rctx.runId, set),
    recordOutcome(rctx.db, rctx.tenantId, rctx.connectionId, status === "succeeded"),
  ]);
  return status;
}

async function loop(rctx, state, opts, deadline) {
  try {
    return await steps(rctx, state, opts, deadline);
  } catch (err) {
    if (err instanceof LeaseLost) return "leased";
    throw err;
  }
}

async function steps(rctx, state, opts, deadline) {
  for (;;) {
    if (opts.now() + state.pageMs > deadline) return pause(rctx, state);
    const t0 = opts.now();
    const snap = snapshot(state);
    let r;
    try {
      r = await step(rctx, state);
      if (r.fatal) restore(state, snap);
    } catch (err) {
      restore(state, snap);
      r = stepFailure(rctx, state, err);
    }
    state.pageMs = Math.max(MIN_PAGE_MS, opts.now() - t0);
    if (r.fatal) return finish(rctx, state, "failed", r.fatal);
    if (!(await persist(rctx, state, r.statements))) return "closed";
    if (r.done) return finish(rctx, state, "succeeded");
    if (r.pause) return pause(rctx, state);
  }
}

// A connection whose provider has no connector in this build (e.g. created for
// a stage not yet shipped), or whose connector derives no usable namespace,
// fails its run at once instead of looping.
function refusal(connector, connection) {
  if (!connector) return { code: "unknown_provider", message: "unknown provider" };
  if (!namespaceOf(connector, connection)) return { code: "bad_namespace", message: "namespace too long or empty" };
  return null;
}

async function failRun(db, tenantId, run, connection, { code, message }) {
  const set = {
    status: "failed",
    finishedAt: new Date(),
    counts: { ...(run.counts || {}), error: message },
    errors: [{ at: new Date().toISOString(), code, message }],
  };
  await db.batch([updateOpenRun(db, tenantId, run.id, set), recordOutcome(db, tenantId, connection.id, false)]);
  return "failed";
}

async function execute(db, opts, run, connection, connector, lease) {
  const deadline = opts.now() + opts.budgetMs;
  const rctx = { ...runContext(db, opts, run, connection, connector, deadline), connectionId: connection.id, lease };
  const state = initState(run);
  const marked = { status: "running", ticks: (run.ticks || 0) + 1, heartbeatAt: new Date() };
  const started = await db.batch([updateOpenRun(db, rctx.tenantId, run.id, marked)]);
  if (!(started[0] || []).length) return "closed";
  return loop(rctx, state, opts, deadline);
}

/**
 * Processes one slice of a run. `tenant` must be the run's own tenant (the
 * caller resolved it); every query below carries tenant.id.
 * @param {object} db
 * @param {{tenant: object, runId: number, budgetMs: number, now?: () => number}} opts
 * @returns {Promise<{run: object|null, outcome: string}>}
 */
export async function runSlice(db, opts) {
  const o = { now: Date.now, ...opts };
  const run = await loadRun(db, o.tenant.id, o.runId);
  if (!run || !OPEN_STATUSES.includes(run.status)) return { run, outcome: "not_open" };
  const connection = await loadConnectionById(db, o.tenant.id, run.connectionId);
  if (!connection) return { run, outcome: "not_open" };
  const token = await acquireLease(db, o.tenant.id, connection.id);
  if (token === null) return { run, outcome: "leased" };
  const lease = { token }; // renewed with every batch (leasedBatch)
  const connector = getConnector(connection.provider);
  const refused = refusal(connector, connection);
  let outcome;
  try {
    outcome = refused
      ? await failRun(db, o.tenant.id, run, connection, refused)
      : await execute(db, o, run, connection, connector, lease);
  } finally {
    await releaseLease(db, o.tenant.id, connection.id, lease.token);
  }
  return { run: await loadRun(db, o.tenant.id, o.runId), outcome };
}
