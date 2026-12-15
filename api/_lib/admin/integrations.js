// Admin integrations actions (docs/integrations/03-spec.md §I1.5), routed by
// api/admin/[action].js as `integrations-*` (architecture-review amendment 5:
// no new function, requireAdmin stays where it is). ctx comes from
// requireAdmin: the caller is an admin of ctx.tenant (or the verified platform
// owner). Every action answers 404 unless featureFlags.integrations is exactly
// true, then rate-limits by IP. Connections are addressed by slug WITHIN
// ctx.tenant, runs by id AND ctx.tenant.id — another tenant's run is a 404.
//
// No action creates a connection or touches its secret (founder decision F2:
// scripts/integration-connection.mjs only). Responses never carry the secret,
// its ciphertext or the connection config — `hasSecret` is a boolean.

import { schema } from "../../../db/client.js";
import { acceptPreview, MAX_ACCEPT } from "../integrations/apply.js";
import { scheduledNextRun, tick } from "../integrations/cron.js";
import { PROPOSE_ONLY_ENTITIES } from "../integrations/policy.js";
import { getConnector, isServerSafe, namespaceOf, needsSecret } from "../integrations/registry.js";
import { BUDGET_MS, runSlice } from "../integrations/runner.js";
import {
  acquireLease,
  createRun,
  hasOpenRun,
  hasSucceededDryRun,
  listConnections,
  listRuns,
  loadConnectionById,
  loadConnectionBySlug,
  loadRun,
  OPEN_STATUSES,
  RunConflictError,
  releaseLease,
  SECRET_PURPOSE,
  updateConnection,
  updateOpenRun,
} from "../integrations/store.js";
import { enforceIpRateLimit } from "../ipRateLimit.js";
import { purgeExpiredLti } from "../lti/transactions.js";
import { purgeUnusedSources } from "../personalCalendar/store.js";
import { hasKey } from "../secretBox.js";

export const integrationsEnabled = (tenant) => tenant?.featureFlags?.integrations === true;
const ADMIN_STATUSES = ["off", "dry_run", "active", "paused"];
const RUNNABLE = new Set(["dry_run", "active"]);

/**
 * The shared admin-action guard: method → feature flag (404, before any read)
 * → per-IP limit. true = proceed. A sibling feature (api/_lib/admin/apiKeys.js)
 * passes its own flag test and limiter bucket, so its actions neither
 * re-implement the order nor compete with run ticks for the "integrations" bucket.
 */
export async function guard(
  req,
  res,
  ctx,
  method,
  { enabled = integrationsEnabled, bucket = "integrations", limit = 120 } = {}
) {
  if (req.method !== method) {
    res.status(405).json({ error: "Method not allowed" });
    return false;
  }
  if (!enabled(ctx.tenant)) {
    res.status(404).json({ error: "Not found" });
    return false;
  }
  return !(await enforceIpRateLimit(req, res, bucket, limit, "10 m", 600_000));
}

const iso = (d) => (d ? new Date(d).toISOString() : null);

// A CLI run's actor is "cli:<git user.name>" — the operator's name stays in the
// row and the logs; a tenant admin only sees that it ran from the command line.
const actorOut = (actor) => (String(actor ?? "").startsWith("cli:") ? "cli" : actor);

// The run's progress, without `page`: that is the connector's own resume state
// (it can hold a whole staged catalogue) and nothing the admin page reads.
function cursorOut(cursor) {
  if (!cursor || typeof cursor !== "object") return cursor ?? null;
  const { page: _page, ...rest } = cursor;
  return rest;
}

export function runOut(run, { detail = false } = {}) {
  if (!run) return null;
  const out = {
    id: run.id,
    trigger: run.trigger,
    actor: actorOut(run.actor),
    dryRun: run.dryRun,
    status: run.status,
    startedAt: iso(run.startedAt),
    finishedAt: iso(run.finishedAt),
    counts: run.counts || {},
  };
  if (!detail) return out;
  return {
    ...out,
    ticks: run.ticks,
    heartbeatAt: iso(run.heartbeatAt),
    cursor: cursorOut(run.cursor),
    errors: run.errors,
    preview: run.preview,
  };
}

export function connectionOut(c, lastRun = null) {
  const connector = getConnector(c.provider);
  return {
    slug: c.slug,
    label: c.label,
    provider: c.provider,
    status: c.status,
    schedule: c.schedule,
    nextRunAt: iso(c.nextRunAt),
    hasSecret: c.secretKeyVersion != null,
    requiresSecret: needsSecret(connector, c.config),
    secretSetAt: iso(c.secretSetAt),
    serverSafe: isServerSafe(connector, c.config),
    entities: connector?.entities || [],
    lastRun: runOut(lastRun),
  };
}

export async function handleIntegrationsList(req, res, ctx) {
  if (!(await guard(req, res, ctx, "GET"))) return;
  const connections = await listConnections(ctx.db, ctx.tenant.id);
  // Each connection's own newest run: one shared "newest N runs" window would
  // drop the last run of a quiet connection behind a busy (hourly) one.
  const lastRuns = await Promise.all(connections.map((c) => listRuns(ctx.db, ctx.tenant.id, [c.id], 1)));
  return res.status(200).json({ connections: connections.map((c, i) => connectionOut(c, lastRuns[i][0] || null)) });
}

export async function handleIntegrationsRuns(req, res, ctx) {
  if (!(await guard(req, res, ctx, "GET"))) return;
  const connection = await loadConnectionBySlug(ctx.db, ctx.tenant.id, req.query?.connection);
  if (!connection) return res.status(404).json({ error: "Connection not found" });
  const limit = Math.min(Math.max(Number.parseInt(req.query?.limit, 10) || 20, 1), 50);
  const runs = await listRuns(ctx.db, ctx.tenant.id, [connection.id], limit);
  return res.status(200).json({ runs: runs.map((r) => runOut(r)) });
}

export async function handleIntegrationsRun(req, res, ctx) {
  if (!(await guard(req, res, ctx, "GET"))) return;
  const run = await loadRun(ctx.db, ctx.tenant.id, Number(req.query?.id));
  if (!run) return res.status(404).json({ error: "Run not found" });
  return res.status(200).json({ run: runOut(run, { detail: true }) });
}

// Why the connection's current status forbids a (dry or applying) slice, or null.
// Re-checked on every Continue: an admin who pauses, switches off or downgrades
// to dry runs mid-run stops it at the next slice.
function statusRefusal(connection, dryRun) {
  if (!RUNNABLE.has(connection.status)) return "connection_off";
  if (!dryRun && connection.status !== "active") return "dry_run_only";
  return null;
}

// Why a connection may not start a run from the admin page, or null.
function startRefusal(connection, connector, dryRun, entities) {
  if (!connector) return [409, "unknown_provider"];
  if (!isServerSafe(connector, connection.config)) return [409, "cli_only"];
  const status = statusRefusal(connection, dryRun);
  if (status) return [409, status];
  if (needsSecret(connector, connection.config) && connection.secretKeyVersion == null) return [409, "secret_missing"];
  if (
    entities &&
    !(Array.isArray(entities) && entities.length && entities.every((e) => connector.entities.includes(e)))
  )
    return [422, "bad_entities"];
  if (connection.secretKeyVersion != null && !hasKey(SECRET_PURPOSE, connection.secretKeyVersion))
    return [503, "integrations_key_missing"];
  return null;
}

export async function handleIntegrationsStart(req, res, ctx) {
  if (!(await guard(req, res, ctx, "POST"))) return;
  const { connection: slug, dryRun = true, entities } = req.body || {};
  if (typeof dryRun !== "boolean") return res.status(400).json({ error: "dryRun must be a boolean" });
  const connection = await loadConnectionBySlug(ctx.db, ctx.tenant.id, slug);
  if (!connection) return res.status(404).json({ error: "Connection not found" });
  const connector = getConnector(connection.provider);
  const refusal = startRefusal(connection, connector, dryRun, entities);
  if (refusal) return res.status(refusal[0]).json({ error: refusal[1] });
  let run;
  try {
    run = await createRun(ctx.db, {
      tenantId: ctx.tenant.id,
      connectionId: connection.id,
      trigger: "admin",
      actor: ctx.user?.id || "admin",
      dryRun,
      entities: entities || connector.entities,
    });
  } catch (err) {
    if (err instanceof RunConflictError) return res.status(409).json({ error: "run_open" });
    throw err;
  }
  const sliced = await runSlice(ctx.db, { tenant: ctx.tenant, runId: run.id, budgetMs: BUDGET_MS.admin });
  return res.status(201).json({ run: runOut(sliced.run || run, { detail: true }) });
}

export async function handleIntegrationsTick(req, res, ctx) {
  if (!(await guard(req, res, ctx, "POST"))) return;
  const run = await loadRun(ctx.db, ctx.tenant.id, Number(req.body?.runId));
  if (!run) return res.status(404).json({ error: "Run not found" });
  if (!OPEN_STATUSES.includes(run.status)) return res.status(409).json({ error: "not_open" });
  const connection = await loadConnectionById(ctx.db, ctx.tenant.id, run.connectionId);
  if (!isServerSafe(getConnector(connection?.provider), connection?.config))
    return res.status(409).json({ error: "cli_only" });
  const refused = statusRefusal(connection, run.dryRun);
  if (refused) {
    // Parked, not closed: it resumes once the connection allows it again.
    await updateOpenRun(ctx.db, ctx.tenant.id, run.id, { status: "paused" });
    return res.status(409).json({ error: refused });
  }
  const sliced = await runSlice(ctx.db, { tenant: ctx.tenant, runId: run.id, budgetMs: BUDGET_MS.admin });
  return res.status(200).json({ run: runOut(sliced.run, { detail: true }) });
}

export async function handleIntegrationsAbort(req, res, ctx) {
  if (!(await guard(req, res, ctx, "POST"))) return;
  const runId = Number(req.body?.runId);
  const run = await loadRun(ctx.db, ctx.tenant.id, runId);
  if (!run) return res.status(404).json({ error: "Run not found" });
  const [closed] = await updateOpenRun(ctx.db, ctx.tenant.id, runId, { status: "aborted", finishedAt: new Date() });
  if (!closed) return res.status(409).json({ error: "not_open" });
  return res.status(200).json({ run: runOut(await loadRun(ctx.db, ctx.tenant.id, runId), { detail: true }) });
}

const validItem = (i) =>
  i &&
  typeof i.entity === "string" &&
  typeof i.externalId === "string" &&
  typeof i.field === "string" &&
  i.externalId.length <= 128 &&
  i.field.length <= 64;

export async function handleIntegrationsAccept(req, res, ctx) {
  if (!(await guard(req, res, ctx, "POST"))) return;
  const { runId, items } = req.body || {};
  if (!Array.isArray(items) || !items.length || items.length > MAX_ACCEPT || !items.every(validItem))
    return res.status(400).json({ error: `items must be 1..${MAX_ACCEPT} { entity, externalId, field }` });
  // Course fields stay propose-only until archive A3's applyCourseEdit exists
  // (spec §I1.10): a reseed would overwrite any course write we made here.
  if (items.some((i) => PROPOSE_ONLY_ENTITIES.has(i.entity)))
    return res.status(409).json({ error: "course_apply_unavailable" });
  const run = await loadRun(ctx.db, ctx.tenant.id, Number(runId));
  if (!run) return res.status(404).json({ error: "Run not found" });
  if (run.status !== "succeeded") return res.status(409).json({ error: "not_finished" });
  const connection = await loadConnectionById(ctx.db, ctx.tenant.id, run.connectionId);
  const connector = getConnector(connection?.provider);
  if (!connector) return res.status(409).json({ error: "unknown_provider" });
  if (!RUNNABLE.has(connection.status)) return res.status(409).json({ error: "connection_off" });
  const namespace = namespaceOf(connector, connection);
  if (!namespace) return res.status(409).json({ error: "bad_namespace" });
  // An applying run of the same connection writes the same rows and links:
  // the accept holds the connection's lease (a slice starting meanwhile answers
  // `leased` and is resumed later), and refuses while any run is open.
  const lease = await acquireLease(ctx.db, ctx.tenant.id, connection.id);
  if (lease === null) return res.status(409).json({ error: "run_open" });
  let result;
  try {
    if (await hasOpenRun(ctx.db, ctx.tenant.id, connection.id)) return res.status(409).json({ error: "run_open" });
    // `tenant` lets the timetable writer append the archive link statements
    // (featureFlags.archiveOfferings), like the editor and the run's own apply.
    const rctx = {
      db: ctx.db,
      tenant: ctx.tenant,
      tenantId: ctx.tenant.id,
      namespace,
      provider: connection.provider,
      dryRun: false,
      cache: {},
    };
    result = await acceptPreview(rctx, run, items);
  } finally {
    await releaseLease(ctx.db, ctx.tenant.id, connection.id, lease);
  }
  await ctx.db.insert(schema.events).values({
    tenantId: ctx.tenant.id,
    userId: ctx.user?.id ?? null,
    type: "integration_accept",
    payload: { runId: run.id, applied: result.applied, stale: result.stale.length, refused: result.refused.length },
  });
  return res.status(200).json(result);
}

export async function handleIntegrationsStatus(req, res, ctx) {
  if (!(await guard(req, res, ctx, "POST"))) return;
  const { connection: slug, status } = req.body || {};
  if (!ADMIN_STATUSES.includes(status)) return res.status(400).json({ error: "Invalid status" });
  const connection = await loadConnectionBySlug(ctx.db, ctx.tenant.id, slug);
  if (!connection) return res.status(404).json({ error: "Connection not found" });
  if (status === "active" && !(await hasSucceededDryRun(ctx.db, ctx.tenant.id, connection.id)))
    return res.status(409).json({ error: "never_dry_run" });
  const set = { status, nextRunAt: scheduledNextRun({ id: connection.id, status, schedule: connection.schedule }) };
  if (RUNNABLE.has(status)) set.consecutiveFailures = 0;
  const updated = await updateConnection(ctx.db, ctx.tenant.id, connection.id, set);
  return res.status(200).json({ connection: connectionOut(updated) });
}

/**
 * MACHINE action (CRON_SECRET, checked by the router before this runs). Also
 * the housekeeping of I3 (F5): personal calendar links unused for 180 days
 * are deleted with their events, at most 500 per tick, on every tenant; and
 * LTI launch records more than a day past expiry are deleted (500 per tick),
 * so they go even when no launch comes along to purge them.
 */
export async function handleIntegrationsCron(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  // A failed purge must not stop the connectors' tick (and is retried next
  // tick); only the error's name is logged — a driver message can quote ids.
  let personalCalendarsPurged = null;
  try {
    personalCalendarsPurged = await purgeUnusedSources(ctx.db);
  } catch (err) {
    console.error("[integrations-cron] personal calendar purge failed:", err?.name || "Error");
  }
  // Cross-tenant by design, like the calendar purge: it deletes by age only.
  try {
    await purgeExpiredLti(ctx.db);
  } catch (err) {
    console.error("[integrations-cron] LTI purge failed:", err?.name || "Error");
  }
  const ticked = await tick(ctx.db);
  return res.status(200).json({ ticked, personalCalendarsPurged });
}
