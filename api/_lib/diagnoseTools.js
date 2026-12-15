// Read-only tool schemas + implementations for the autonomous incident-
// diagnosis agent (api/admin/[action].js's runDiagnosePipeline, section E of
// the self-healing plan). Mirrors api/_lib/adminTools.js's pickAdminTools
// pattern: every impl receives (input, ctx), ctx carries server-side state
// (db, incidentId) that the model never controls, and `input` only ever
// carries the model-supplied tool arguments.
//
// SAFETY — this is the most sensitive tool surface in the app: an LLM agent
// with read access to source code and a write path (via api/_lib/remediate.js,
// which consumes this agent's diagnosis) is one bad prompt away from either
// leaking a secret or patching its own safety rails. Two independent guards
// live here and are re-used by remediate.js so there is exactly one source of
// truth for "what can the autofixer touch":
//   1. ALLOWED_DIRS — read_source (and remediate.js's commit step) only ever
//      resolve paths under api/, src/, db/. Every secret/env file in this repo
//      lives at the repo root, so this alone already excludes them.
//   2. GUARDED_PATHS / GUARDED_PREFIXES — the autofixer's own modules (this
//      file, remediate.js, the admin router, and api/_lib/admin/monitor.js,
//      which hosts runDiagnosePipeline/advanceHealingIncident since 2026-07),
//      plus every auth, tenant, rate-limit and crypto module, are excluded
//      from BOTH read_source and remediate.js's write path. This is the "autofixer
//      never patches its own modules" guardrail (plan's top risk #4). Blocking
//      read access is defense-in-depth (denies the model context to build a
//      precise patch against these files); the authoritative enforcement is
//      remediate.js re-checking validateSourcePath() again, independently,
//      immediately before it ever calls the GitHub commit API.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { schema } from "../../db/client.js";
import { DEPENDENCIES, getBreakerState } from "./circuitBreaker.js";
import { utcIso } from "./utcIso.js";

// Directories the agent (and the autofixer's write path) may ever touch.
// Everything else — package.json, vercel.json, .github/workflows/*, .env*,
// this repo's own config — is out of scope by construction.
const ALLOWED_DIRS = new Set(["api", "src", "db"]);

// The autofixer's own control surface. Excluded from read_source AND from
// remediate.js's commit step (imported from there via validateSourcePath).
// Keep this list in one place — do not duplicate it elsewhere.
export const GUARDED_PATHS = new Set([
  "api/_lib/remediate.js",
  "api/_lib/diagnoseTools.js",
  // The pipeline itself moved here in July 2026 while this list still named
  // only the router (security register OPEN-30). A test now fails if any
  // importer of remediate.js/diagnoseTools.js is missing from this list.
  "api/_lib/admin/monitor.js",
  "api/_lib/incidentClaims.js",
  "api/_lib/withErrorHandler.js",
  "api/_lib/redactQueryParams.js",
  "api/_lib/notify.js",
  "api/_lib/agentLoop.js",
  // Identity, tenant scoping, rate limits and crypto: a patch here is a
  // security change, which a human writes and reviews, never the autofixer.
  "api/_lib/auth.js",
  "api/_lib/ownerAuth.js",
  "api/_lib/clerkVerifiedEmail.js",
  "api/_lib/cronAuth.js",
  "api/_lib/bearerToken.js",
  "api/_lib/secretBox.js",
  "api/_lib/tenant.js",
  "api/_lib/rateLimit.js",
  "api/_lib/ipRateLimit.js",
  "api/_lib/aiRequestGuard.js",
  "api/_lib/coordinatorAuth.js",
  "api/_lib/studentContext.js",
  "api/_lib/pseudonymous.js",
  "api/_lib/timetableFeed.js",
  "api/_lib/anonId.js",
  "api/coordinator.js",
  "api/delete-account.js",
  "src/main.jsx",
  // The whole admin router, not just the monitor-scan/monitor-watch functions
  // inside it: sampleHealthz/buildReportMd/callNotify/HANDLERS/the dispatcher
  // itself all live in this one file interleaved with unrelated handlers, so
  // there is no safe way to allow a partial read/write of "everything except
  // the sensitive part" — the whole file is excluded, conservatively.
  "api/admin/[action].js",
]);

// Case-insensitive lookup companion to GUARDED_PATHS — path.relative()/
// path.resolve() are lexical (they don't consult the filesystem), so on a
// case-insensitive filesystem (or a differently-cased path string proposed
// by the diagnose agent) `relative` can preserve casing that doesn't match
// GUARDED_PATHS's exact-case entries even though it's the same guarded file.
// The rest of this function's isSecretLike()/ENV_FILE_RE checks are already
// case-insensitive — this closes the one check that wasn't.
const GUARDED_PATHS_LOWER = new Set([...GUARDED_PATHS].map((p) => p.toLowerCase()));

// Whole directories with the same status: federated sign-in, LTI launches,
// public-API keys, connector credentials, and the schema.
// Plus the owner (cross-tenant) and admin handler trees.
export const GUARDED_PREFIXES = [
  "api/_lib/sso/",
  "api/_lib/lti/",
  "api/_lib/oeapi/",
  "api/_lib/integrations/",
  "api/_lib/admin/",
  "api/owner/",
  "db/",
];

// Defense-in-depth secret heuristics — the directory allow-list above is the
// PRIMARY defense (no .env*/credentials file lives under api/, src/, or db/
// in this repo), these are a belt-and-braces backstop in case one ever does.
// Deliberately conservative about false positives: a bare `/key/i` or
// `/token/i` substring match would also block legitimate files like
// api/_lib/keywords.js, so the path is split into whole words first (both on
// non-alphanumeric separators AND camelCase boundaries, so "authToken.js"
// still matches "token" while "keywords.js" does NOT match "key") and only a
// WHOLE word is compared against the blocklist.
const SECRET_WORDS = new Set(["secret", "secrets", "credential", "credentials", "token", "tokens", "key", "keys"]);
const ENV_FILE_RE = /(^|\/)\.env(\..*)?$/i;
const WORD_SPLIT_RE = /[^a-zA-Z0-9]+|(?<=[a-z0-9])(?=[A-Z])/;

function isSecretLike(relPath) {
  if (ENV_FILE_RE.test(relPath)) return true;
  const words = relPath.split(WORD_SPLIT_RE).map((w) => w.toLowerCase());
  return words.some((w) => SECRET_WORDS.has(w));
}

/**
 * Resolve + validate a model- or diagnosis-supplied path against the repo
 * root, the directory allow-list, the recursion guard, and the secret
 * heuristics above. Shared by read_source (this file) and remediate.js's
 * commit step so there is one implementation of "is this path safe to
 * touch", not two that could drift out of sync.
 *
 * @param {string} rawPath
 * @returns {{ok: true, relative: string, resolved: string} | {ok: false, reason: string}}
 */
export function validateSourcePath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    return { ok: false, reason: "path is required" };
  }
  const repoRoot = process.cwd();
  const normalized = rawPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  const resolved = path.resolve(repoRoot, normalized);
  const relative = path.relative(repoRoot, resolved).split(path.sep).join("/");

  if (!relative || relative === "." || relative.startsWith("..") || path.isAbsolute(relative)) {
    return { ok: false, reason: "path escapes the repository root" };
  }
  const topDir = relative.split("/")[0];
  if (!ALLOWED_DIRS.has(topDir)) {
    return { ok: false, reason: `path must be under one of: ${[...ALLOWED_DIRS].join(", ")}` };
  }
  const lower = relative.toLowerCase();
  if (GUARDED_PATHS_LOWER.has(lower) || GUARDED_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return {
      ok: false,
      reason:
        "this path is excluded (recursion guard — the autofixer never touches its own modules or auth/tenant/rate-limit/crypto code)",
    };
  }
  if (isSecretLike(relative)) {
    return { ok: false, reason: "path looks like a credentials file, refusing to touch it" };
  }
  return { ok: true, relative, resolved };
}

// Cap how much source text a single read_source call can inject into the
// agent's context — this is a diagnosis aid, not a full-file dump tool, and
// an unbounded read is both a cost risk (token budget) and a minor
// information-exposure surface widener.
const MAX_READ_CHARS = 20_000;

// ── Untrusted-text fencing ─────────────────────────────────────────────────
//
// The diagnose agent's verdict can open a real branch, commit and PR. Some of
// the text it reads is attacker-authored: for scope:'frontend' incidents the
// incident's errorSignature, its samples[].message, and the payload of a
// client_crash event are all the `message` field of an anonymous POST to
// /api/analytics.
//
// buildDiagnosePrompt fences errorSignature on the way INTO the first prompt,
// but that prompt then tells the agent to call get_incident/get_recent_events —
// which used to hand back the same text raw, one tool call later. Fencing has to
// live where the data leaves the database, not only at the prompt boundary.

const UNTRUSTED_MAX = 300;

/**
 * Wraps caller-authored text in a labelled fence and strips delimiter-shaped
 * sequences so the fence cannot be closed from inside the payload.
 *
 * @param {unknown} text
 * @returns {string}
 */
export function fenceUntrusted(text) {
  const clean = String(text ?? "")
    .replace(/<<<+|>>>+/g, "")
    .slice(0, UNTRUSTED_MAX);
  return `<<<UNTRUSTED_CLIENT_TEXT\n${clean}\nUNTRUSTED_CLIENT_TEXT>>>`;
}

// Keys whose values originate in a client request and must never reach the
// agent unfenced, wherever they appear in a row or payload.
const UNTRUSTED_KEYS = new Set(["errorSignature", "error_signature", "message"]);

/**
 * Recursively fences every untrusted-by-name string field in a DB row or JSON
 * payload, leaving structure and all other fields intact.
 *
 * @param {unknown} node
 * @param {number} depth
 * @returns {unknown}
 */
export function fenceUntrustedFields(node, depth = 0) {
  if (depth > 8 || node === null || node === undefined) return node;
  if (Array.isArray(node)) return node.map((n) => fenceUntrustedFields(n, depth + 1));
  if (typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = UNTRUSTED_KEYS.has(k) && typeof v === "string" ? fenceUntrusted(v) : fenceUntrustedFields(v, depth + 1);
    }
    return out;
  }
  return node;
}

/**
 * Fences every string in a row a signed-out caller wrote. Those rows (crash
 * reports, public-demo planner events) carry text anyone can choose, under any
 * key, so name-based fencing is not enough for them.
 *
 * @param {unknown} node
 * @param {number} depth
 * @returns {unknown}
 */
export function fenceAllStrings(node, depth = 0) {
  if (depth > 8 || node === null || node === undefined) return node;
  if (typeof node === "string") return fenceUntrusted(node);
  if (Array.isArray(node)) return node.map((n) => fenceAllStrings(n, depth + 1));
  if (typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = fenceAllStrings(v, depth + 1);
    return out;
  }
  return node;
}

// ── 1. get_incident ────────────────────────────────────────────────────────
const getIncidentSchema = {
  name: "get_incident",
  description:
    "Read the full incident row (scope, severity, status, errorSignature, counts, deploySha, samples, auto-actions taken so far). Defaults to the incident being diagnosed if `id` is omitted.",
  parameters: {
    type: "object",
    properties: { id: { type: "string", description: "Incident UUID. Optional — defaults to the current incident." } },
  },
};
async function getIncidentImpl({ id } = {}, ctx) {
  const targetId = id || ctx.incidentId;
  if (!targetId) return { error: "no incident id given and none in context" };
  const [row] = await ctx.db.select().from(schema.incidents).where(eq(schema.incidents.id, targetId)).limit(1);
  if (!row) return { error: "incident not found" };
  // errorSignature and samples[].message are client-authored on frontend
  // incidents — fence them here, not just in the initial prompt.
  return fenceUntrustedFields(row);
}

// ── 2. get_recent_events ──────────────────────────────────────────────────
const MAX_EVENTS_WINDOW_MIN = 24 * 60; // 1 day cap — this is a diagnosis aid, not an audit log browser
const getRecentEventsSchema = {
  name: "get_recent_events",
  description:
    "Recent `events` table rows for context — filter by an incident fingerprint (precise, matches incident_error events) or a route substring (best-effort, only some event types carry a route field). Omit both to get the most recent events of any type.",
  parameters: {
    type: "object",
    properties: {
      fingerprint: { type: "string" },
      route: { type: "string" },
      windowMin: {
        type: "integer",
        description: `Lookback window in minutes (default 60, capped at ${MAX_EVENTS_WINDOW_MIN}).`,
      },
    },
  },
};
async function getRecentEventsImpl({ fingerprint, route, windowMin } = {}, ctx) {
  const minutes = Math.min(Math.max(Number(windowMin) || 60, 1), MAX_EVENTS_WINDOW_MIN);
  const since = new Date(Date.now() - minutes * 60_000);
  let result;
  if (fingerprint) {
    result = await ctx.db.execute(sql`
      select type, payload, created_at from events
      where type = 'incident_error' and payload->>'fingerprint' = ${fingerprint} and created_at >= ${since}
      order by created_at desc limit 50
    `);
  } else if (route) {
    result = await ctx.db.execute(sql`
      select type, payload, created_at, user_id is null as anonymous from events
      where payload->>'route' ilike ${`%${route}%`} and created_at >= ${since}
      order by created_at desc limit 50
    `);
  } else {
    result = await ctx.db.execute(sql`
      select type, payload, created_at, user_id is null as anonymous from events
      where created_at >= ${since}
      order by created_at desc limit 50
    `);
  }
  // events.payload carries client_crash `message` text written by an anonymous
  // caller. Fence before it reaches the agent.
  // Rows a signed-out caller wrote get every string fenced, not just the
  // named keys.
  const events = (result.rows || []).map(({ anonymous, ...e }) => {
    const row = { ...e, created_at: utcIso(e.created_at) };
    return anonymous ? { ...row, payload: fenceAllStrings(row.payload) } : fenceUntrustedFields(row);
  });
  return { events, windowMin: minutes };
}

// ── 3. get_healthz ─────────────────────────────────────────────────────────
// In-process DB liveness check — mirrors api/healthz.js's own `SELECT 1`
// round-trip directly rather than an HTTP call to /api/healthz (no base-URL
// resolution needed from inside a Function, one fewer network hop). Matches
// the sampleHealthz() helper api/admin/[action].js's monitor-watch uses.
const getHealthzSchema = {
  name: "get_healthz",
  description:
    "In-process DB liveness check (SELECT 1) — same signal as GET /api/healthz without the extra network hop.",
  parameters: { type: "object", properties: {} },
};
async function getHealthzImpl(_input, ctx) {
  const startedAt = Date.now();
  try {
    await ctx.db.execute(sql`SELECT 1`);
    return { ok: true, db: "ok", latencyMs: Date.now() - startedAt };
  } catch (e) {
    return { ok: false, db: "down", latencyMs: Date.now() - startedAt, error: e.message };
  }
}

// ── 4. get_breaker_state ───────────────────────────────────────────────────
const getBreakerStateSchema = {
  name: "get_breaker_state",
  description: "Current circuit-breaker state (closed|open|half-open) for a dependency: 'ai', 'auth', or 'ownerAuth'.",
  parameters: {
    type: "object",
    properties: { dep: { type: "string", enum: DEPENDENCIES } },
    required: ["dep"],
  },
};
async function getBreakerStateImpl({ dep } = {}) {
  if (!DEPENDENCIES.includes(dep)) return { error: `dep must be one of: ${DEPENDENCIES.join(", ")}` };
  return { dep, state: await getBreakerState(dep) };
}

// ── 5. read_source ─────────────────────────────────────────────────────────
const readSourceSchema = {
  name: "read_source",
  description:
    "Read a source file's contents. Allow-listed to paths under api/, src/, db/ only — cannot read env/secret files, and cannot read the autofixer's own modules (recursion guard).",
  parameters: {
    type: "object",
    properties: { path: { type: "string", description: "Repo-relative path, e.g. 'api/_lib/aiProvider.js'." } },
    required: ["path"],
  },
};
async function readSourceImpl({ path: rawPath } = {}) {
  const check = validateSourcePath(rawPath);
  if (!check.ok) return { error: check.reason };
  try {
    const content = await readFile(check.resolved, "utf8");
    const truncated = content.length > MAX_READ_CHARS;
    return {
      path: check.relative,
      content: truncated ? content.slice(0, MAX_READ_CHARS) : content,
      truncated,
    };
  } catch (e) {
    return { error: `could not read ${check.relative}: ${e.message}` };
  }
}

// ── 6. get_recent_deploys ──────────────────────────────────────────────────
// Distinct deploy SHAs seen on incidents recently — a lightweight read-only
// stand-in for a live Vercel API call (the plan explicitly allows this: "you
// don't need a live Vercel API call for this read-only tool").
const getRecentDeploysSchema = {
  name: "get_recent_deploys",
  description:
    "Recent distinct deploy SHAs seen on incidents, most recent first — helps correlate an incident with a bad deploy.",
  parameters: { type: "object", properties: {} },
};
async function getRecentDeploysImpl(_input, ctx) {
  const result = await ctx.db.execute(sql`
    select deploy_sha, max(created_at) as last_seen, count(*)::int as incident_count
    from incidents
    where deploy_sha is not null
    group by deploy_sha
    order by last_seen desc
    limit 10
  `);
  return { deploys: (result.rows || []).map((d) => ({ ...d, last_seen: utcIso(d.last_seen) })) };
}

// ── Registry ────────────────────────────────────────────────────────────────

export const ALL_DIAGNOSE_TOOLS = [
  { schema: getIncidentSchema, impl: getIncidentImpl },
  { schema: getRecentEventsSchema, impl: getRecentEventsImpl },
  { schema: getHealthzSchema, impl: getHealthzImpl },
  { schema: getBreakerStateSchema, impl: getBreakerStateImpl },
  { schema: readSourceSchema, impl: readSourceImpl },
  { schema: getRecentDeploysSchema, impl: getRecentDeploysImpl },
];

export const DIAGNOSE_TOOL_NAMES = ALL_DIAGNOSE_TOOLS.map((t) => t.schema.name);

/**
 * Build the {tools, toolImpls} pair runAgent() expects, restricted to a
 * subset of tool names. Local twin of adminTools.js's pickAdminTools /
 * agentTools.js's pickTools.
 *
 * @param {string[]} names
 */
export function pickDiagnoseTools(names) {
  const allowed = new Set(names);
  const picked = ALL_DIAGNOSE_TOOLS.filter((t) => allowed.has(t.schema.name));
  return {
    tools: picked.map((t) => t.schema),
    toolImpls: Object.fromEntries(picked.map((t) => [t.schema.name, t.impl])),
  };
}
