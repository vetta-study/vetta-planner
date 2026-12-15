// @vitest-environment jsdom
// Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2/§6)
// — the hook-level harness usePlanSync.test.js's header called "a good
// follow-up but out of scope here": debounce timing, the network round-trip,
// commitPlanChange's cancel-then-save ordering, and onSyncRejected.
//
// This is the seam the v0.22.0.0 coverage audit flagged: the pure predicates
// (shouldGateCreation/structureStateExtras) are unit-tested, but nothing
// asserted that the EFFECT actually honors them — that a flag-ON tenant with
// the structure picker still on screen creates no remote row, that the row it
// creates afterward carries the chosen periodCount, or that a restructure
// commit cancels the queued pre-restructure save instead of racing it.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTPError } from "../lib/apiFetch.js";
import { usePlanSync } from "./usePlanSync.js";

const h = vi.hoisted(() => ({ multiSemester: true, upsert: null }));

vi.mock("../lib/api.js", () => ({
  api: {
    backendEnabled: true,
    upsertPlan: (payload) => h.upsert(payload),
  },
}));

// Live-binding shim: the hook reads `_multiSemester` inside its effect, so a
// getter lets each test flip the tenant flag without re-importing the module.
vi.mock("../lib/tenantFlags.js", () => ({
  get _multiSemester() {
    return h.multiSemester;
  },
}));

let hookApi;
function Harness(props) {
  hookApi = usePlanSync(props);
  return null;
}

function entry(code, assignedQ) {
  return { course: { code, name: code, ec: 5 }, assignedQ, displayType: "elective" };
}

const BASE = {
  planA: [entry("A1", 1)],
  planB: [],
  activePlan: "A",
  track: "ASM",
  profile: "MM",
  yv: 1,
  filterProfile: false,
  clerkUser: { id: "user_1" },
};

function renderSync(props) {
  return render(<Harness {...BASE} {...props} />);
}

// The hook debounces 700ms; every assertion about "did it save" has to run
// the timer inside act() so React flushes the resulting state update too.
async function runDebounce() {
  await act(async () => {
    vi.advanceTimersByTime(800);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  // The hook seeds its "last persisted payload" signature from localStorage;
  // a signature left by the previous test would make an identical first save
  // a no-op here.
  localStorage.clear();
  h.multiSemester = true;
  h.upsert = vi.fn(async () => ({ plan: { id: 42 } }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("creation-race gate (flag ON)", () => {
  it("creates no remote row while the structure choice is pending", async () => {
    renderSync({ structureChoicePending: true, periodCount: 4, structureMode: null });
    await runDebounce();
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("creates the row with the chosen structure once the choice lands", async () => {
    const { rerender } = renderSync({ structureChoicePending: true, periodCount: 4, structureMode: null });
    await runDebounce();
    expect(h.upsert).not.toHaveBeenCalled();

    rerender(
      <Harness
        {...BASE}
        structureChoicePending={false}
        periodCount={8}
        structureMode="partTime"
        splitCourseCodes={["THESIS"]}
      />
    );
    await runDebounce();

    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.upsert.mock.calls[0][0].state).toEqual({
      yv: 1,
      filterProfile: false,
      periodCount: 8,
      structureMode: "partTime",
      splitCourseCodes: ["THESIS"],
    });
    // The default-4 row the gate exists to prevent was never written.
    expect(h.upsert.mock.calls[0][0].id).toBeUndefined();
  });

  it("never gates an UPDATE — once a row exists, a pending choice cannot stall the sync", async () => {
    const { rerender } = renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime" });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);

    rerender(
      <Harness
        {...BASE}
        planA={[entry("A1", 1), entry("A2", 5)]}
        structureChoicePending={true}
        periodCount={8}
        structureMode="partTime"
      />
    );
    await runDebounce();

    expect(h.upsert).toHaveBeenCalledTimes(2);
    // Second call reuses the id returned by the first — an update, not a
    // second create.
    expect(h.upsert.mock.calls[1][0].id).toBe(42);
  });
});

describe("creation-race gate (flag OFF)", () => {
  it("syncs immediately even with a choice nominally pending — pre-feature behavior", async () => {
    h.multiSemester = false;
    renderSync({ structureChoicePending: true });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    // No structure fields on a tenant that has no structure.
    expect(h.upsert.mock.calls[0][0].state).toEqual({ yv: 1, filterProfile: false });
  });
});

describe("commitPlanChange (restructure command)", () => {
  it("cancels the queued pre-restructure save so it cannot land afterward", async () => {
    renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime" });
    // A plan edit is queued but not yet flushed…
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(h.upsert).not.toHaveBeenCalled();

    // …and the restructure commits first.
    let result;
    await act(async () => {
      result = await hookApi.commitPlanChange([entry("A1", 5)], [], {
        periodCount: 8,
        structureMode: "partTime",
        splitCourseCodes: [],
      });
    });
    await runDebounce();

    expect(result).toEqual({ ok: true });
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.upsert.mock.calls[0][0].courses[0].assignedQ).toBe(5);
  });

  it("reports {ok:false} when the server rejects, so the caller can revert its snapshot", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("structure shrink rejected", 409, {});
    });
    renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime" });

    let result;
    await act(async () => {
      result = await hookApi.commitPlanChange([entry("A1", 5)], [], { periodCount: 4 });
    });
    expect(result).toEqual({ ok: false });
  });
});

describe("debounced-save rejection", () => {
  it("invokes onSyncRejected for a definitive 4xx", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("out-of-range course", 400, {});
    });
    const onSyncRejected = vi.fn();
    renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime", onSyncRejected });
    await runDebounce();
    expect(onSyncRejected).toHaveBeenCalledTimes(1);
  });

  it("retries a 429 with backoff and succeeds without ever calling onSyncRejected", async () => {
    let calls = 0;
    h.upsert = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new HTTPError("Too many requests", 429);
      return { plan: { id: 42 } };
    });
    const onSyncRejected = vi.fn();
    renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime", onSyncRejected });
    await runDebounce();
    expect(hookApi.syncState).toBe("retrying");
    await act(async () => {
      vi.advanceTimersByTime(3100);
    });
    expect(calls).toBe(2);
    expect(hookApi.syncState).toBe("saved");
    expect(onSyncRejected).not.toHaveBeenCalled();
  });

  it("honours Retry-After on a 429 (capped), instead of the default backoff", async () => {
    let calls = 0;
    h.upsert = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new HTTPError("Too many requests", 429, { retryAfterMs: 500 });
      return { plan: { id: 42 } };
    });
    renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime" });
    await runDebounce();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(calls).toBe(2);
    expect(hookApi.syncState).toBe("saved");
  });

  it("after three 429s falls through to the rejection path (error + onSyncRejected → toast)", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("Too many requests", 429);
    });
    const onSyncRejected = vi.fn();
    renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime", onSyncRejected });
    await runDebounce();
    await act(async () => {
      vi.advanceTimersByTime(3100);
    });
    expect(hookApi.syncState).toBe("retrying");
    expect(onSyncRejected).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(10100);
    });
    expect(h.upsert).toHaveBeenCalledTimes(3);
    expect(hookApi.syncState).toBe("error");
    expect(onSyncRejected).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(60000);
    });
    expect(h.upsert).toHaveBeenCalledTimes(3);
  });

  it("resetSync cancels a pending 429 retry (Start over)", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("Too many requests", 429);
    });
    renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime" });
    await runDebounce();
    expect(hookApi.syncState).toBe("retrying");
    await act(async () => {
      await hookApi.resetSync();
    });
    await act(async () => {
      vi.advanceTimersByTime(20000);
    });
    expect(h.upsert).toHaveBeenCalledTimes(1);
  });

  it("leaves onSyncRejected alone for a 5xx — a transient failure is not a divergence", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("upstream boom", 502, {});
    });
    const onSyncRejected = vi.fn();
    renderSync({ structureChoicePending: false, periodCount: 8, structureMode: "partTime", onSyncRejected });
    await runDebounce();
    expect(onSyncRejected).not.toHaveBeenCalled();
  });
});

// syncState drives the chrome-bar save indicator. The contract that matters to
// a student is: it must never claim "Saved" when nothing was saved, and it must
// say so out loud when a save failed.
describe("syncState", () => {
  const SYNCED = { structureChoicePending: false, periodCount: 8, structureMode: "partTime" };

  it("stays idle for an anonymous session — nothing syncs, so nothing is claimed", async () => {
    renderSync({ ...SYNCED, clerkUser: null });
    await runDebounce();
    expect(hookApi.syncState).toBe("idle");
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("is saving while the debounce is pending, never saved before a save happened", () => {
    renderSync(SYNCED);
    expect(hookApi.syncState).toBe("saving");
  });

  it("reaches saved once the server accepts the write", async () => {
    renderSync(SYNCED);
    await runDebounce();
    expect(hookApi.syncState).toBe("saved");
  });

  it("reports retrying on a transient 5xx, then recovers on the backoff retry", async () => {
    let calls = 0;
    h.upsert = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new HTTPError("upstream boom", 502, {});
      return { plan: { id: 42 } };
    });
    renderSync(SYNCED);
    await runDebounce();
    expect(hookApi.syncState).toBe("retrying");
    await act(async () => {
      vi.advanceTimersByTime(2100);
    });
    expect(calls).toBe(2);
    expect(hookApi.syncState).toBe("saved");
  });

  it("falls back to error once the retries are exhausted, so it stops promising one", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("upstream boom", 502, {});
    });
    renderSync(SYNCED);
    await runDebounce();
    expect(hookApi.syncState).toBe("retrying");
    await act(async () => {
      vi.advanceTimersByTime(2100);
    });
    expect(hookApi.syncState).toBe("retrying");
    await act(async () => {
      vi.advanceTimersByTime(6100);
    });
    expect(h.upsert).toHaveBeenCalledTimes(3);
    expect(hookApi.syncState).toBe("error");
  });

  it("goes straight to error on a 401 — a rejected session is not a transient failure", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("unauthorized", 401, {});
    });
    renderSync({ ...SYNCED, onSyncRejected: () => {} });
    await runDebounce();
    expect(hookApi.syncState).toBe("error");
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });
    expect(h.upsert).toHaveBeenCalledTimes(1);
  });

  it("does not retry a 4xx — the same rejected body would be rejected again", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("out-of-range course", 400, {});
    });
    renderSync({ ...SYNCED, onSyncRejected: () => {} });
    await runDebounce();
    expect(hookApi.syncState).toBe("error");
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(hookApi.syncState).toBe("error");
  });
});

// Duplicate-plan bug (production QA 2026-10-04): one TUM account had 33 rows
// in `plans`, often created in pairs seconds apart. Two client paths minted
// them — a second debounced save firing while the first CREATE was still in
// flight (no id yet, so it POSTed another create), and the first save of a
// session racing the sign-in hydration that adopts the existing server plan.
describe("duplicate-create guards", () => {
  it("never sends a second create while the first one is still in flight", async () => {
    let resolveFirst;
    h.upsert = vi.fn((payload) =>
      payload.id
        ? Promise.resolve({ plan: { id: payload.id } })
        : new Promise((r) => {
            resolveFirst = () => r({ plan: { id: 42 } });
          })
    );
    const { rerender } = renderSync({ structureChoicePending: false });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.upsert.mock.calls[0][0].id).toBeUndefined();

    // A cold Neon start keeps the create pending; the student keeps editing.
    rerender(<Harness {...BASE} structureChoicePending={false} planA={[entry("A1", 1), entry("A2", 2)]} />);
    await runDebounce();

    await act(async () => {
      resolveFirst();
    });

    const creates = h.upsert.mock.calls.filter(([p]) => !p.id);
    expect(creates).toHaveLength(1);
    expect(h.upsert).toHaveBeenCalledTimes(2);
    expect(h.upsert.mock.calls[1][0].id).toBe(42);
  });

  it("on 409 stale_client hands off to onStaleClient — no retry, no toast, no adopted id", async () => {
    h.upsert = vi.fn(async () => {
      throw new HTTPError("stale_client", 409);
    });
    const onStaleClient = vi.fn();
    const onSyncRejected = vi.fn();
    renderSync({ structureChoicePending: false, planA: [], onStaleClient, onSyncRejected });
    await runDebounce();
    expect(onStaleClient).toHaveBeenCalledTimes(1);
    expect(onSyncRejected).not.toHaveBeenCalled();
    expect(hookApi.syncState).toBe("idle");
    expect(hookApi._remoteId.current).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });
    expect(h.upsert).toHaveBeenCalledTimes(1);
  });

  it("resetSync drops a debounced save that has not left yet (Start over)", async () => {
    renderSync({ structureChoicePending: false });
    await act(async () => {
      vi.advanceTimersByTime(300); // armed, not yet fired
    });
    await act(async () => {
      await hookApi.resetSync();
    });
    await runDebounce();
    expect(h.upsert).not.toHaveBeenCalled();
  });

  it("resetSync waits out the in-flight create and drops the save queued behind it", async () => {
    let resolveFirst;
    h.upsert = vi.fn(
      () =>
        new Promise((r) => {
          resolveFirst = () => r({ plan: { id: 42 } });
        })
    );
    const { rerender } = renderSync({ structureChoicePending: false });
    await runDebounce(); // create in flight
    rerender(<Harness {...BASE} structureChoicePending={false} planA={[entry("A1", 1), entry("A2", 2)]} />);
    await runDebounce(); // second save queued behind it

    let resetDone = false;
    let resetPromise;
    await act(async () => {
      resetPromise = hookApi.resetSync().then(() => {
        resetDone = true;
      });
    });
    expect(resetDone).toBe(false); // still waiting on the in-flight create
    await act(async () => {
      resolveFirst();
      await resetPromise;
    });
    expect(resetDone).toBe(true);
    expect(h.upsert).toHaveBeenCalledTimes(1); // the queued save never went out
    expect(hookApi._remoteId.current).toBeNull();
    expect(hookApi.hasRemoteId).toBe(false);
  });

  it("holds the first create until sign-in hydration has settled", async () => {
    const { rerender } = renderSync({ structureChoicePending: false, planHydrated: false });
    await runDebounce();
    expect(h.upsert).not.toHaveBeenCalled();

    rerender(<Harness {...BASE} structureChoicePending={false} planHydrated={true} />);
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);
  });
});

describe("no save without a change (page-load churn)", () => {
  it("does not re-send a payload identical to the last accepted save after a remount", async () => {
    const { unmount } = renderSync({ clerkUser: { id: "user_1" } });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    unmount();
    // Same state restored by a "new page load": nothing changed, so no request.
    renderSync({ clerkUser: { id: "user_1" } });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);
  });

  it("still saves a state that differs from the last accepted save", async () => {
    const { unmount } = renderSync({ clerkUser: { id: "user_1" } });
    await runDebounce();
    unmount();
    renderSync({ clerkUser: { id: "user_1" }, planA: [entry("A1", 1), entry("B2", 2)] });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(2);
  });

  it("records hydrated server state as persisted instead of posting it back", async () => {
    const { rerender } = renderSync({ clerkUser: null });
    await runDebounce();
    expect(h.upsert).not.toHaveBeenCalled();
    // App.jsx: markServerStateAdopted() then the batched setters.
    act(() => {
      hookApi.markServerStateAdopted();
    });
    rerender(<Harness {...BASE} clerkUser={{ id: "user_1" }} planA={[entry("S1", 1), entry("S2", 3)]} />);
    await runDebounce();
    expect(h.upsert).not.toHaveBeenCalled();
    expect(hookApi.syncState).toBe("saved");
    // An actual edit after that saves normally.
    rerender(<Harness {...BASE} clerkUser={{ id: "user_1" }} planA={[entry("S1", 1)]} />);
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);
  });
});

describe("dedupe edge cases (review 2026-10-22)", () => {
  it("still sends a revert made while the un-reverted save is in flight", async () => {
    const { rerender } = renderSync({ clerkUser: { id: "user_1" } });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1); // A1 accepted → persisted
    // Edit: add B2. Make ITS save hang on the wire.
    let resolveSecond;
    h.upsert.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSecond = resolve;
        })
    );
    rerender(<Harness {...BASE} clerkUser={{ id: "user_1" }} planA={[entry("A1", 1), entry("B2", 2)]} />);
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(2);
    // Revert while (A1,B2) is in flight: the state equals the persisted
    // payload again, but the server is about to hold B2.
    h.upsert.mockImplementation(async () => ({ plan: { id: 42 } }));
    rerender(<Harness {...BASE} clerkUser={{ id: "user_1" }} planA={[entry("A1", 1)]} />);
    await runDebounce();
    await act(async () => {
      resolveSecond({ plan: { id: 42 } });
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    const sent = h.upsert.mock.calls.map((c) => c[0].courses.map((x) => x.courseCode).join(","));
    expect(sent).toEqual(["A1", "A1,B2", "A1"]);
  });

  it("hasUnsavedLocalWork is false right after a save and true after an edit", async () => {
    const { rerender } = renderSync({ clerkUser: { id: "user_1" } });
    expect(hookApi.hasUnsavedLocalWork()).toBe(true);
    await runDebounce();
    expect(hookApi.hasUnsavedLocalWork()).toBe(false);
    rerender(<Harness {...BASE} clerkUser={{ id: "user_1" }} planA={[entry("A1", 1), entry("B2", 2)]} />);
    expect(hookApi.hasUnsavedLocalWork()).toBe(true);
  });

  it("forgetPersisted makes an unchanged state save again (server row gone)", async () => {
    const { unmount } = renderSync({ clerkUser: { id: "user_1" } });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    unmount();
    renderSync({ clerkUser: { id: "user_1" } });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(1);
    act(() => {
      hookApi.forgetPersisted();
    });
    // The effect re-runs on a prop change; mirror App.jsx, where hydration's
    // planHydrated flip re-runs it.
    cleanup();
    renderSync({ clerkUser: { id: "user_1" } });
    await runDebounce();
    expect(h.upsert).toHaveBeenCalledTimes(2);
  });
});
