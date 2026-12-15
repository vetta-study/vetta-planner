// Targeted coverage for api/_lib/remediate.js's two most important safety
// checks (per the self-healing plan's own risk list): the recursion guard
// (autofixer never patches its own modules) and the AUTOFIX_ENABLED gate
// (code-deploy path opens PR + smoke-gates but stops before promote when
// disabled). Full pipeline integration (mocking every GitHub/Vercel call
// across every tick) is intentionally NOT attempted here — that's expensive
// and belongs to task 8's broader test push; these tests isolate just the
// two gates by starting from a pre-seeded `autoActionTaken` history, as if
// prior ticks already ran.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { advancePipeline, rollbackIncident } from "./remediate.js";

const ORIGINAL_ENV = { ...process.env };

function makeDb() {
  const updateCalls = [];
  // .returning() resolves one queued value per chain; when the queue is empty
  // it defaults to a matched row so the healing lease acquires by default in
  // the pre-existing pipeline tests.
  const returningQueue = [];
  const db = {
    update: () => ({
      set: (setObj) => {
        updateCalls.push(setObj);
        return {
          where: () => ({
            returning: () => Promise.resolve(returningQueue.length ? returningQueue.shift() : [{ id: "row-1" }]),
            // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock.
            then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
          }),
        };
      },
    }),
  };
  return { db, updateCalls, returningQueue };
}

function baseIncident(overrides = {}) {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    status: "healing",
    scope: "deploy",
    fingerprint: "fp-abc123",
    classification: "bad deploy",
    severity: "high",
    deploySha: "prevsha",
    createdAt: new Date(),
    autoActionTaken: [],
    ...overrides,
  };
}

// Pulls the last autoActionTaken-shaped payload out of a captured .set() call
// (both appendAction's jsonb-concat sql fragment and the plain status update
// go through the same updateCalls array — this helper finds the append).
function findAppendedAction(updateCalls, actionName) {
  for (const call of updateCalls) {
    const frag = call?.autoActionTaken;
    if (!frag?.queryChunks) continue;
    // drizzle-orm's sql`` template stores literal string segments wrapped as
    // {value:[...]}, but interpolated values (our JSON.stringify([entry])
    // string) appear as bare array elements — find that one directly.
    const jsonChunk = frag.queryChunks.find((c) => typeof c === "string" && c.trim().startsWith("["));
    if (!jsonChunk) continue;
    const parsed = JSON.parse(jsonChunk);
    if (parsed[0]?.action === actionName) return parsed[0];
  }
  return null;
}

describe("remediate.js — recursion guard", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  it("refuses a diagnosis targeting api/_lib/remediate.js and never calls GitHub/Vercel", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("fetch must not be called when the recursion guard blocks the patch");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { db, updateCalls } = makeDb();
    const incident = baseIncident({
      autoActionTaken: [
        {
          at: new Date().toISOString(),
          action: "diagnosed",
          detail: {
            filePath: "api/_lib/remediate.js",
            patch: "// malicious",
            rootCause: "x",
            classification: "y",
            severity: "high",
          },
        },
      ],
    });

    await advancePipeline(incident, { db });

    expect(fetchSpy).not.toHaveBeenCalled();
    const blocked = findAppendedAction(updateCalls, "recursion_guard_blocked");
    expect(blocked).toBeTruthy();
    expect(blocked.detail).toMatch(/recursion guard/);
    expect(updateCalls.some((c) => c.status === "escalated")).toBe(true);
  });

  it("refuses a diagnosis targeting the admin router (api/admin/[action].js)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("fetch must not be called");
      })
    );
    const { db, updateCalls } = makeDb();
    const incident = baseIncident({
      autoActionTaken: [
        {
          at: new Date().toISOString(),
          action: "diagnosed",
          detail: { filePath: "api/admin/[action].js", patch: "// malicious", rootCause: "x" },
        },
      ],
    });

    await advancePipeline(incident, { db });

    expect(updateCalls.some((c) => c.status === "escalated")).toBe(true);
  });

  it("does nothing for an incident that is not (or no longer) 'healing'", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { db, updateCalls } = makeDb();
    const incident = baseIncident({ status: "monitoring" });

    await advancePipeline(incident, { db });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(updateCalls).toHaveLength(0);
  });
});

describe("remediate.js — healing lease", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns without touching GitHub or the action log when another tick holds the lease", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("fetch must not be called when the lease is lost");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const { db, updateCalls, returningQueue } = makeDb();
    returningQueue.push([]); // lease acquisition loses

    await advancePipeline(baseIncident(), { db });

    expect(fetchSpy).not.toHaveBeenCalled();
    // Only the failed lease-acquire UPDATE ran — no appends, no status writes.
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].leaseUntil).toBeInstanceOf(Date);
  });

  it("releases the lease in finally after a normal (escalating) step", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("fetch must not be called");
      })
    );
    const { db, updateCalls } = makeDb();
    // No diagnosed entry — advanceHealingStep escalates immediately.
    await advancePipeline(baseIncident(), { db });

    expect(updateCalls[0].leaseUntil).toBeInstanceOf(Date); // acquired
    expect(updateCalls[updateCalls.length - 1]).toEqual({ leaseUntil: null }); // released last
    expect(updateCalls.some((c) => c.status === "escalated")).toBe(true);
  });
});

describe("remediate.js — AUTOFIX_ENABLED gate (opens PRs; never merges)", () => {
  beforeEach(() => {
    process.env = {
      ...ORIGINAL_ENV,
      GITHUB_TOKEN: "gh-token",
      GITHUB_REPO: "acme/ae-planner-proxy",
      VERCEL_TOKEN: "vercel-token",
      VERCEL_PROJECT_ID: "prj_test",
    };
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  // A pipeline that has already opened a PR, found its preview, and passed
  // one smoke check (K-1 of K=2 required) — this tick's job is: poll READY,
  // run the second smoke check, hit "ready to promote", then either stop
  // and escalate for a human merge — whatever AUTOFIX_ENABLED says.
  function readyToPromoteIncident() {
    return baseIncident({
      autoActionTaken: [
        {
          at: new Date(Date.now() - 60_000).toISOString(),
          action: "diagnosed",
          detail: {
            filePath: "api/_lib/someHandler.js",
            patch: "// fixed content",
            rootCause: "x",
            classification: "y",
            severity: "high",
          },
        },
        {
          action: "pr_opened",
          detail: {
            prUrl: "https://github.com/acme/ae-planner-proxy/pull/42",
            number: 42,
            branch: "autofix/incident-x",
          },
        },
        { action: "preview_found", detail: { deploymentId: "dep_123", url: "preview-x.vercel.app" } },
        { action: "smoke_pass", detail: { previewUrl: "preview-x.vercel.app", pass: 1 } },
      ],
    });
  }

  function mockFetchForPromoteTick({ expectMerge }) {
    return vi.fn(async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("api.vercel.com/v13/deployments/dep_123")) {
        return { ok: true, json: async () => ({ readyState: "READY", url: "preview-x.vercel.app" }) };
      }
      if (u === "https://preview-x.vercel.app/api/healthz") {
        return { ok: true, status: 200, json: async () => ({ ok: true, db: "ok" }) };
      }
      if (u.includes("/pulls/42/merge")) {
        if (!expectMerge) throw new Error("the autofix pipeline must never call the GitHub merge API");
        expect(opts.method).toBe("PUT");
        return { ok: true, text: async () => JSON.stringify({ sha: "merged-sha-123" }) };
      }
      throw new Error(`unexpected fetch: ${opts.method || "GET"} ${u}`);
    });
  }

  it("stops before promote when AUTOFIX_ENABLED is unset (default) and escalates with the PR link", async () => {
    const fetchSpy = mockFetchForPromoteTick({ expectMerge: false });
    vi.stubGlobal("fetch", fetchSpy);
    const { db, updateCalls } = makeDb();

    await advancePipeline(readyToPromoteIncident(), { db });

    expect(fetchSpy).toHaveBeenCalled();
    expect(String(fetchSpy.mock.calls.map((c) => c[0]).join(" "))).not.toMatch(/\/merge/);
    const awaiting = findAppendedAction(updateCalls, "awaiting_human_promote");
    expect(awaiting).toBeTruthy();
    expect(awaiting.detail).toMatch(/pull\/42/);
    // The gate must land on 'escalated', never 'monitoring' — promotion did not happen.
    expect(updateCalls.some((c) => c.status === "monitoring")).toBe(false);
    expect(updateCalls.some((c) => c.status === "escalated")).toBe(true);
  });

  it('stops before promote when AUTOFIX_ENABLED="false" explicitly', async () => {
    process.env.AUTOFIX_ENABLED = "false";
    const fetchSpy = mockFetchForPromoteTick({ expectMerge: false });
    vi.stubGlobal("fetch", fetchSpy);
    const { db, updateCalls } = makeDb();

    await advancePipeline(readyToPromoteIncident(), { db });

    expect(updateCalls.some((c) => c.status === "monitoring")).toBe(false);
    expect(findAppendedAction(updateCalls, "awaiting_human_promote")).toBeTruthy();
  });

  it("escalates with a clear reason when preview_found carries no deploymentId", async () => {
    // Without the guard this issued a /v13/deployments/undefined request and
    // escalated as "could not poll deployment status", hiding the real cause.
    const fetchSpy = mockFetchForPromoteTick({ expectMerge: false });
    vi.stubGlobal("fetch", fetchSpy);
    const { db, updateCalls } = makeDb();
    const incident = readyToPromoteIncident();
    incident.autoActionTaken.find((a) => a.action === "preview_found").detail = undefined;

    await advancePipeline(incident, { db });

    expect(fetchSpy.mock.calls.map((c) => String(c[0])).join(" ")).not.toMatch(/deployments\/undefined/);
    const failed = findAppendedAction(updateCalls, "vercel_poll_failed");
    expect(failed).toBeTruthy();
    expect(failed.detail).toMatch(/missing deploymentId/);
    expect(updateCalls.some((c) => c.status === "escalated")).toBe(true);
  });

  // OPEN-27: AUTOFIX_ENABLED used to merge AI-written code into main unreviewed.
  // It is ignored now — a human always merges.
  it('never merges, even when AUTOFIX_ENABLED="true" and the smoke gate has passed K times', async () => {
    process.env.AUTOFIX_ENABLED = "true";
    const fetchSpy = mockFetchForPromoteTick({ expectMerge: false });
    vi.stubGlobal("fetch", fetchSpy);
    const { db, updateCalls } = makeDb();

    await advancePipeline(readyToPromoteIncident(), { db });

    expect(String(fetchSpy.mock.calls.map((c) => c[0]).join(" "))).not.toMatch(/\/merge/);
    expect(fetchSpy.mock.calls.some(([, opts]) => opts?.method === "PUT")).toBe(false);
    expect(updateCalls.some((c) => c.status === "monitoring")).toBe(false);
    expect(findAppendedAction(updateCalls, "promoted")).toBeFalsy();
    expect(findAppendedAction(updateCalls, "awaiting_human_promote")).toBeTruthy();
  });
});

// The caller (handleMonitorWatch's regressed branch) claims
// monitoring→escalated BEFORE calling rollbackIncident — this function must
// only execute the GitHub revert and append actions, never write status.
describe("remediate.js — rollbackIncident records actions but never writes status", () => {
  const GH_ENV = { GITHUB_TOKEN: "gh-token", GITHUB_REPO: "acme/ae-planner-proxy" };

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, ...GH_ENV };
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  it("appends rollback_failed (zero status writes) when the rollback itself fails", async () => {
    // No deploySha recorded — the very first failure branch inside rollbackIncident.
    const { db, updateCalls } = makeDb();
    const incident = baseIncident({ status: "escalated", deploySha: null });

    const result = await rollbackIncident(incident, { db });

    expect(result.ok).toBe(false);
    expect(findAppendedAction(updateCalls, "rollback_failed")).toBeTruthy();
    expect(updateCalls.some((c) => "status" in c)).toBe(false);
  });

  it("never writes main, even with a deploySha and a GitHub token (OPEN-27)", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { db, updateCalls } = makeDb();
    const incident = baseIncident({ status: "escalated" });

    const result = await rollbackIncident(incident, { db });

    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/manual rollback required/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(findAppendedAction(updateCalls, "rollback_failed")).toBeTruthy();
    expect(updateCalls.some((c) => "status" in c)).toBe(false);
  });
});
