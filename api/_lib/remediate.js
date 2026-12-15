// Section E2 — the autonomous deploy pipeline (self-healing plan). Resumable
// across cron ticks: api/admin/[action].js's monitor-watch calls
// advancePipeline() once per tick for every incident with status:'healing',
// and each call does AT MOST ONE state transition before returning — never a
// long-running poll loop, so it always fits comfortably inside a single
// serverless invocation regardless of how long the underlying build/gate
// takes (the ~300s Vercel Function timeout risk called out in the plan).
//
// State is derived entirely from `incidents.autoActionTaken` (append-only
// jsonb) plus the `status`/`prUrl`/`fixDeploySha` columns already on the
// table — no new schema columns, per the plan's explicit "reuse
// autoActionTaken/reportMd/samples" constraint. The sequence of `action`
// values written here doubles as the state machine:
//   (none)  -> "pr_opened" -> "preview_found" -> "smoke_pass"* -> "promoted"
//                                              \-> "smoke_fail" -> escalated (gate_failed)
//   at any step: escalated ("github_*_failed" / "vercel_*_failed" / "healing_timeout" / "recursion_guard_blocked")
//
// SAFETY — two independent, non-negotiable guards live in this file:
//   1. Recursion guard (plan's top risk #4): validateSourcePath() from
//      diagnoseTools.js is re-checked here, independently of whatever
//      runDiagnosePipeline already checked — this file NEVER trusts upstream
//      state for something this risky. A guarded path refuses and escalates,
//      it never commits.
//   2. No auto-merge, ever: branch/commit/PR/build-poll/smoke-gate all run
//      (so a human always has a reviewable PR + smoke-gate result), and a
//      pipeline that reaches "ready to promote" escalates with the PR link for
//      a human to review and merge. The old AUTOFIX_ENABLED=true path merged
//      AI-written code into main (= production) unreviewed, and an incident can
//      be opened anonymously (security register OPEN-27); founder rule
//      2026-10-09 is "code review before anything goes live, no exceptions".
//      AUTOFIX_ENABLED is now ignored. Do not reintroduce a merge call here.

import { eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { validateSourcePath } from "./diagnoseTools.js";
import { appendIncidentAction, claimHealingLease, releaseHealingLease } from "./incidentClaims.js";
import { notify } from "./notify.js";

const GITHUB_API_BASE = "https://api.github.com";
const VERCEL_API_BASE = "https://api.vercel.com";

// Consecutive smoke-check passes required before promoting. K=2: the watch
// cron (plan section F) runs every ~1 min, so this is a light double-check
// (roughly a minute apart) rather than a single potentially-flaky sample,
// without adding much latency to the pipeline. Documented judgment call —
// the plan left the exact K to implementer discretion.
const SMOKE_PASSES_REQUIRED = 2;

// How long a 'healing' incident may sit in the pipeline before this file
// gives up and escalates instead of polling forever (e.g. a preview that
// never builds, or a GitHub/Vercel outage). Not in the plan's original env
// list — an optional, defaulted tuning knob like task 4's MONITOR_SCAN_WINDOW_MIN.
const HEALING_TIMEOUT_MIN = Number(process.env.AUTOFIX_HEALING_TIMEOUT_MIN) || 30;

function branchNameFor(incidentId) {
  return `autofix/incident-${incidentId}`;
}

// ── GitHub REST API (plain fetch, no new dependency) ────────────────────────

async function githubRequest(pathSuffix, opts = {}) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPO;
  if (!token || !repo) return { ok: false, status: 0, error: "GitHub not configured (GITHUB_TOKEN/GITHUB_REPO)" };
  try {
    const res = await fetch(`${GITHUB_API_BASE}/repos/${repo}${pathSuffix}`, {
      method: opts.method || "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) return { ok: false, status: res.status, error: data?.message || res.statusText, data };
    return { ok: true, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, error: e.message };
  }
}

async function ensureBranch(branchName) {
  const existing = await githubRequest(`/git/ref/heads/${branchName}`);
  if (existing.ok) return { ok: true, created: false };
  const base = await githubRequest("/git/ref/heads/main");
  if (!base.ok) return { ok: false, error: `could not read main ref: ${base.error}` };
  const created = await githubRequest("/git/refs", {
    method: "POST",
    body: { ref: `refs/heads/${branchName}`, sha: base.data.object.sha },
  });
  if (!created.ok) return { ok: false, error: `could not create branch: ${created.error}` };
  return { ok: true, created: true };
}

// `patch` (from the diagnose agent's output contract) is treated as the
// COMPLETE new contents of the file at filePath, not a unified diff — a
// deliberate simplification. Applying an arbitrary unified diff server-side
// needs a diff-apply library and tolerates partial/malformed hunks silently
// mangling a file; a full-file replacement is simpler to reason about, fails
// loudly if wrong, and is easy for a human reviewer to diff against the PR.
// The diagnose system prompt (api/admin/[action].js) is written to match.
async function commitFile(branchName, relPath, newContent, message) {
  const encodedPath = relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const existing = await githubRequest(`/contents/${encodedPath}?ref=${encodeURIComponent(branchName)}`);
  const body = {
    message,
    content: Buffer.from(newContent, "utf8").toString("base64"),
    branch: branchName,
  };
  if (existing.ok && existing.data?.sha) body.sha = existing.data.sha;
  const put = await githubRequest(`/contents/${encodedPath}`, { method: "PUT", body });
  if (!put.ok) return { ok: false, error: put.error };
  return { ok: true, commitSha: put.data?.commit?.sha };
}

async function openPR(branchName, title, body) {
  const pr = await githubRequest("/pulls", { method: "POST", body: { title, head: branchName, base: "main", body } });
  if (!pr.ok) return { ok: false, error: pr.error };
  return { ok: true, number: pr.data.number, htmlUrl: pr.data.html_url };
}

async function closePR(number) {
  return githubRequest(`/pulls/${number}`, { method: "PATCH", body: { state: "closed" } });
}

function buildPrBody(incident, diagnosis) {
  return [
    `Autonomous incident fix opened by the self-healing pipeline. **A human must review and merge this — it is never merged automatically.** The pipeline reports when the preview build has passed ${SMOKE_PASSES_REQUIRED} consecutive smoke checks.`,
    "",
    `- Incident: \`${incident.id}\` (scope: ${incident.scope}, severity: ${diagnosis.severity || incident.severity})`,
    `- Fingerprint: \`${incident.fingerprint}\``,
    `- Classification: ${diagnosis.classification || incident.classification || "unknown"}`,
    "",
    "**Root cause (per the diagnose agent):**",
    "",
    diagnosis.rootCause || "_not provided_",
  ].join("\n");
}

// ── Vercel deployments API ───────────────────────────────────────────────────

function withTeamParam(url) {
  const team = process.env.VERCEL_TEAM_ID;
  if (!team) return url;
  return `${url}${url.includes("?") ? "&" : "?"}teamId=${encodeURIComponent(team)}`;
}

async function vercelRequest(url) {
  const token = process.env.VERCEL_TOKEN;
  if (!token) return { ok: false, error: "Vercel not configured (VERCEL_TOKEN)" };
  try {
    const res = await fetch(withTeamParam(url), { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return { ok: false, error: `${res.status} ${res.statusText}` };
    return { ok: true, data: await res.json() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Vercel's GitHub integration auto-builds a preview for any pushed branch
// (including branches created via the Contents/Git Data API, which still
// fire the same push webhook) — this looks that deployment up by branch name
// rather than triggering one directly. Filters client-side rather than
// relying on an undocumented server-side query filter, to be robust to API
// surface changes.
async function findPreviewDeployment(branchName) {
  const projectId = process.env.VERCEL_PROJECT_ID;
  if (!projectId) return { ok: false, error: "Vercel not configured (VERCEL_PROJECT_ID)" };
  const result = await vercelRequest(
    `${VERCEL_API_BASE}/v6/deployments?projectId=${encodeURIComponent(projectId)}&limit=20`
  );
  if (!result.ok) return { ok: false, error: result.error };
  const match = (result.data.deployments || []).find((d) => d.meta?.githubCommitRef === branchName);
  if (!match) return { ok: false, notFoundYet: true };
  return { ok: true, id: match.uid, url: match.url };
}

async function getDeploymentStatus(deploymentId) {
  const result = await vercelRequest(`${VERCEL_API_BASE}/v13/deployments/${deploymentId}`);
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, readyState: result.data.readyState, url: result.data.url };
}

// ── Smoke gate ────────────────────────────────────────────────────────────
// Base check matches api/healthz.js's exact response shape. Scope-specific
// check is deliberately minimal/side-effect-free (an OPTIONS preflight,
// which every handler answers via handleCorsAndMethod with a bare 200 and no
// body/state change) — per the plan's "don't send anything that could have
// side effects", this confirms the function is deployed & routing without
// spending an AI call or touching the DB on the preview.
async function checkHealthz(previewUrl) {
  try {
    const res = await fetch(`https://${previewUrl}/api/healthz`);
    if (res.status !== 200) return false;
    const body = await res.json().catch(() => null);
    return body?.ok === true && body?.db === "ok";
  } catch {
    return false;
  }
}

async function checkAlive(url) {
  try {
    const res = await fetch(url, { method: "OPTIONS" });
    return res.status < 500;
  } catch {
    return false;
  }
}

// A frontend patch can build cleanly on Vercel (readyState === "READY") and
// still be runtime-broken (blank page, JS crash before React mounts) — a
// build success alone isn't a signal. This is a cheap, side-effect-free GET
// of the SPA shell: confirms the preview actually serves html with the root
// mount node present, which is the minimum bar for "the app didn't just go
// blank," before a frontend fix is allowed to reach promoteHealingIncident.
async function checkFrontendAlive(previewUrl) {
  try {
    const res = await fetch(`https://${previewUrl}/`);
    if (res.status !== 200) return false;
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text/html")) return false;
    const body = await res.text();
    return body.includes('id="root"');
  } catch {
    return false;
  }
}

async function runSmokeGate(previewUrl, incident) {
  if (!(await checkHealthz(previewUrl))) return false;
  const base = `https://${previewUrl}`;
  if (incident.scope === "ai") return checkAlive(`${base}/api/chat`);
  if (incident.scope === "backend") return checkAlive(`${base}/api/plans`);
  if (incident.scope === "frontend") return checkFrontendAlive(previewUrl);
  return true; // deploy scope: healthz alone is the signal
}

// ── Shared incident-update helpers ──────────────────────────────────────────

async function appendAction(db, incidentId, entry) {
  const full = { at: new Date().toISOString(), ...entry };
  await appendIncidentAction(db, incidentId, full);
}

async function escalate(db, incident, detail, actionName) {
  await appendAction(db, incident.id, { action: actionName, detail });
  await db.update(schema.incidents).set({ status: "escalated" }).where(eq(schema.incidents.id, incident.id));
  // notify() never throws (see notify.js) — no try/catch needed here.
  await notify({
    kind: "escalated",
    incident: { id: incident.id, scope: incident.scope, fingerprint: incident.fingerprint },
    detail,
  });
}

async function gateFail(db, incident, prOpened, reason) {
  if (prOpened?.detail?.number) await closePR(prOpened.detail.number);
  const detail = prOpened?.detail?.prUrl ? `${reason} (PR: ${prOpened.detail.prUrl})` : reason;
  return escalate(db, incident, detail, "gate_failed");
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Advance a `healing` incident's autonomous deploy pipeline by exactly one
 * state transition. Safe to call every monitor-watch tick — resumable, never
 * blocks waiting for a build. Called from api/admin/[action].js's
 * advanceHealingIncident(). Guarded by a 120s db lease (incidentClaims.js)
 * so overlapping ticks can never advance the same incident concurrently.
 *
 * @param {object} incident  full incidents row
 * @param {{db: object}} ctx
 */
export async function advancePipeline(incident, ctx) {
  if (incident.status !== "healing") return; // only ever advance healing incidents
  const db = ctx?.db || getDb();
  // Lease, not append-CAS: openPR side effects happen BEFORE their
  // action-log appends, so a CAS would detect the race only after the
  // duplicate PR already exists. An unreleased (crashed) lease self-expires
  // in 120s.
  if (!(await claimHealingLease(db, incident.id))) return;
  try {
    return await advanceHealingStep(incident, db);
  } finally {
    await releaseHealingLease(db, incident.id);
  }
}

// Validates the stored diagnosis exists and passes the (authoritative,
// independent) recursion guard + healing-timeout checks shared by every
// step below. Escalates and returns null on any failure; otherwise returns
// the diagnosis fields a later step needs.
async function validateHealingPreconditions(incident, db, actions) {
  const diagnosedEntry = [...actions].reverse().find((a) => a?.action === "diagnosed");

  if (!diagnosedEntry?.detail?.filePath || !diagnosedEntry?.detail?.patch) {
    await escalate(
      db,
      incident,
      "healing incident has no stored diagnosis (filePath/patch) — cannot proceed",
      "remediate_missing_diagnosis"
    );
    return null;
  }
  const { filePath, patch, rootCause, classification, severity } = diagnosedEntry.detail;

  // Recursion guard — authoritative check. Independent of whatever
  // runDiagnosePipeline already validated; this file never trusts upstream
  // state for something this risky (plan's top risk #4).
  const pathCheck = validateSourcePath(filePath);
  if (!pathCheck.ok) {
    await escalate(db, incident, `refusing to patch "${filePath}": ${pathCheck.reason}`, "recursion_guard_blocked");
    return null;
  }

  const startedAt = diagnosedEntry.at ? new Date(diagnosedEntry.at).getTime() : new Date(incident.createdAt).getTime();
  if (Date.now() - startedAt > HEALING_TIMEOUT_MIN * 60_000) {
    await escalate(db, incident, `autofix pipeline timed out after ${HEALING_TIMEOUT_MIN} minutes`, "healing_timeout");
    return null;
  }

  return { patch, rootCause, classification, severity, pathCheck };
}

// ---- step 1: branch + commit + PR (one tick) ----
async function openHealingPr(incident, db, { branchName, pathCheck, patch, classification, rootCause, severity }) {
  const branch = await ensureBranch(branchName);
  if (!branch.ok) return escalate(db, incident, `could not create branch: ${branch.error}`, "github_branch_failed");

  const commit = await commitFile(
    branchName,
    pathCheck.relative,
    patch,
    `autofix: incident ${incident.id} (${classification || incident.scope})`
  );
  if (!commit.ok) return escalate(db, incident, `could not commit patch: ${commit.error}`, "github_commit_failed");

  const pr = await openPR(
    branchName,
    `Autofix: ${classification || incident.classification || incident.scope} (incident ${incident.id})`,
    buildPrBody(incident, { rootCause, classification, severity })
  );
  if (!pr.ok) return escalate(db, incident, `could not open PR: ${pr.error}`, "github_pr_failed");

  await db.update(schema.incidents).set({ prUrl: pr.htmlUrl }).where(eq(schema.incidents.id, incident.id));
  await appendAction(db, incident.id, {
    action: "pr_opened",
    detail: { prUrl: pr.htmlUrl, number: pr.number, branch: branchName, filePath: pathCheck.relative },
  });
}

// ---- step 2: locate the auto-triggered Vercel preview (one tick) ----
async function locateHealingPreview(incident, db, branchName) {
  const found = await findPreviewDeployment(branchName);
  if (!found.ok) {
    if (found.notFoundYet) return; // not deployed yet — resumable, check again next tick
    return escalate(db, incident, `could not query Vercel deployments: ${found.error}`, "vercel_lookup_failed");
  }
  await appendAction(db, incident.id, {
    action: "preview_found",
    detail: { deploymentId: found.id, url: found.url },
  });
}

// ---- step 3: poll build state (one tick) ----
// Returns true once the preview build is READY; false means either an
// escalation/gate-fail already happened, or the build is still in progress
// (both cases: caller just returns and waits for the next tick).
async function pollHealingBuildStatus(incident, db, prOpened, deploymentId) {
  // A preview_found action written without a deploymentId would otherwise
  // produce a /v13/deployments/undefined request and a misleading
  // vercel_poll_failed escalation — say what actually went wrong instead.
  if (!deploymentId) {
    await escalate(db, incident, "preview_found action missing deploymentId", "vercel_poll_failed");
    return false;
  }
  const status = await getDeploymentStatus(deploymentId);
  if (!status.ok) {
    await escalate(db, incident, `could not poll deployment status: ${status.error}`, "vercel_poll_failed");
    return false;
  }
  if (status.readyState === "ERROR" || status.readyState === "CANCELED") {
    await gateFail(db, incident, prOpened, `preview build ${String(status.readyState).toLowerCase()}`);
    return false;
  }
  return status.readyState === "READY"; // false => still building, resumable next tick
}

// ---- step 4: smoke gate, K consecutive passes (one check per tick) ----
// Returns the new consecutive-pass count once it reaches SMOKE_PASSES_REQUIRED
// (ready to promote), or null if not ready yet (one more tick needed, or the
// gate failed and the incident was already escalated).
async function advanceSmokeGate(incident, db, { actions, prOpened, previewUrl }) {
  const smokeHistory = actions.filter((a) => a?.action === "smoke_pass" || a?.action === "smoke_fail");
  let consecutivePasses = 0;
  for (let i = smokeHistory.length - 1; i >= 0; i--) {
    if (smokeHistory[i].action !== "smoke_pass") break;
    consecutivePasses++;
  }

  const smokeOk = await runSmokeGate(previewUrl, incident);
  if (!smokeOk) {
    await appendAction(db, incident.id, { action: "smoke_fail", detail: { previewUrl } });
    await gateFail(db, incident, prOpened, "smoke check failed on preview");
    return null;
  }

  consecutivePasses++;
  await appendAction(db, incident.id, { action: "smoke_pass", detail: { previewUrl, pass: consecutivePasses } });
  return consecutivePasses >= SMOKE_PASSES_REQUIRED ? consecutivePasses : null; // else: one more tick's worth needed
}

// ---- step 5: ready to promote — always a human ----
async function promoteHealingIncident(incident, db, prOpened, consecutivePasses) {
  return escalate(
    db,
    incident,
    `pipeline passed ${consecutivePasses} smoke checks and is ready to promote — review and merge ${prOpened.detail.prUrl} manually (autofix never merges)`,
    "awaiting_human_promote"
  );
}

async function advanceHealingStep(incident, db) {
  const actions = Array.isArray(incident.autoActionTaken) ? incident.autoActionTaken : [];

  const preconditions = await validateHealingPreconditions(incident, db, actions);
  if (!preconditions) return;
  const { patch, rootCause, classification, severity, pathCheck } = preconditions;

  const branchName = branchNameFor(incident.id);
  const prOpened = actions.find((a) => a?.action === "pr_opened");

  if (!prOpened) {
    return openHealingPr(incident, db, { branchName, pathCheck, patch, classification, rootCause, severity });
  }

  const previewFound = actions.find((a) => a?.action === "preview_found");

  if (!previewFound) {
    return locateHealingPreview(incident, db, branchName);
  }

  const { deploymentId, url: previewUrl } = previewFound.detail || {};

  const buildReady = await pollHealingBuildStatus(incident, db, prOpened, deploymentId);
  if (!buildReady) return;

  const consecutivePasses = await advanceSmokeGate(incident, db, { actions, prOpened, previewUrl });
  if (!consecutivePasses) return;

  return promoteHealingIncident(incident, db, prOpened, consecutivePasses);
}

/**
 * Records that a regressed incident needs a MANUAL rollback. It used to
 * build a commit whose tree was `incident.deploySha` and fast-forward
 * `main` to it — which also silently undid every commit landed since the
 * incident opened (a human-merged fix, an unrelated hotfix), straight to prod
 * and unreviewed, on a single healthz blip. Autofix never writes `main` now
 * (security register OPEN-27): a human rolls back from Vercel (instant
 * rollback) or reverts by PR. Appends an action; never writes status.
 *
 * @param {object} incident
 * @param {{db: object}} ctx
 * @returns {Promise<{ok: false, reason: string}>}
 */
export async function rollbackIncident(incident, ctx) {
  const db = ctx?.db || getDb();
  const reason = `autofix never writes main — manual rollback required (Vercel instant rollback to the deploy before ${incident.deploySha || "the incident"})`;
  await appendAction(db, incident.id, { action: "rollback_failed", detail: reason });
  return { ok: false, reason };
}
