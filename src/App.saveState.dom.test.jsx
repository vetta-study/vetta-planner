// @vitest-environment jsdom
//
// Save-state toolbar indicator (src/hooks/usePlanSync.js's `syncState`,
// rendered in App.jsx's planner header right after `_trackProfileLabel` —
// see the "Save-state indicator" comment above that render site). Proves the
// wiring end to end through the REAL usePlanSync hook: only api.js's
// upsertPlan is mocked, so the 700ms debounce and the syncState transitions
// it drives are the genuine hook, not a stand-in.
//
// Harness mirrors App.browseButton.dom.test.jsx (api/catalogue/tenant-flag
// mocking, hoisted localStorage seed) with one deliberate deviation:
// ./hooks/usePlanSync.js is NOT mocked, because the indicator IS usePlanSync's
// output — mocking it away would make this test assert nothing. The Clerk
// sign-in detection (window.Clerk, real 500ms poll) follows
// App.signout.dom.test.jsx's real-timer + waitFor idiom, since that test
// solves the same "wait for the async Clerk poll" problem this one has, and
// fake timers would have to juggle that poll AND usePlanSync's 700ms debounce
// at once.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTPError } from "./lib/apiFetch.js";

const h = vi.hoisted(() => {
  // App.jsx snapshots persisted state once at module load — a beforeEach is
  // far too late, and without a track the planner short-circuits before the
  // header, and usePlanSync's debounce guard (`track` truthy) never opens.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 3, track: "ASM", profile: "MM", planA: [] }));
  // Indirection so each test can swap the upsertPlan behaviour (resolve /
  // reject / never-resolve) after the module (and its api.js mock) is
  // already loaded — mirrors usePlanSync.dom.test.jsx's `h.upsert` shim.
  return { upsertPlan: null };
});

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("./lib/api.js", () => ({
  api: {
    backendEnabled: true,
    getPlan: vi.fn(() => Promise.resolve(null)),
    listPlans: vi.fn(() => Promise.resolve([])),
    deletePlan: vi.fn(),
    markRead: vi.fn(),
    lookupProfession: vi.fn(),
    getProfessionByCode: vi.fn(() => Promise.resolve(null)),
    fetchPeerStats: vi.fn(() => Promise.resolve({ courses: [] })),
    upsertPlan: (payload) => h.upsertPlan(payload),
  },
}));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: vi.fn() }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses([{ code: "AE1", name: "Fatigue", ec: 5, category: "ppd", tracks: ["ASM"], quarters: [1], tags: [] }]);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "Test Uni" };
  },
}));

// Deliberately NOT mocked: ./hooks/usePlanSync.js — this test exercises the
// real hook so the debounce and syncState transitions are genuine.

vi.mock("./hooks/useSubmissions.js", () => ({
  useSubmissions: () => ({
    pendingSubmission: null,
    submitModalOpen: false,
    submitLoading: false,
    submitValidation: null,
    justSubmitted: false,
    inboxOpen: false,
    inboxMessages: [],
    unreadCount: 0,
    approvedSubmissions: [],
    setPendingSubmission: () => {},
    setSubmitModalOpen: () => {},
    setSubmitValidation: () => {},
    setJustSubmitted: () => {},
    setInboxOpen: () => {},
    refreshInbox: () => {},
    doCreateSubmission: () => {},
    handleSubmit: () => {},
  }),
}));

vi.mock("./hooks/usePlanAI.js", () => ({
  AI_MONTHLY_CAP: 25,
  usePlanAI: () => ({
    colSug: {},
    colSugLoading: false,
    colSugError: "",
    aiSug: [],
    aiR: "",
    aiReasonings: {},
    aiTargetQ: {},
    aiProvenance: {},
    aiRemoveSug: [],
    aiMoveSug: [],
    loading: false,
    aiProgress: "",
    aiError: "",
    refinePrompt: "",
    aiCallsLeft: 25,
    aiCourseStats: null,
    aiNotice: "",
    aiPromptVersion: null,
    setColSug: () => {},
    setAiSug: () => {},
    setAiR: () => {},
    setAiReasonings: () => {},
    setAiTargetQ: () => {},
    setAiRemoveSug: () => {},
    setAiError: () => {},
    setRefinePrompt: () => {},
    askAI: vi.fn(),
    fetchColumnSuggestions: vi.fn(),
    reconcileAfterAccept: () => {},
    dismissSuggestion: () => {},
  }),
}));

// tenantFlags is left real (not mocked): the default active tenant slug in
// jsdom (no /tudelft path) is "tudelft" (src/lib/tenant.js DEFAULT_TENANT),
// which matches the hoisted localStorage key above, and _multiSemester's
// pre-hydration default is false — useCatalogue is mocked so
// hydrateTenantConfig() never runs and that default holds for the whole test,
// so usePlanSync's creation-race gate never engages.

import App from "./App.jsx";

function mount() {
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

beforeEach(() => {
  // usePlanSync remembers the last accepted payload in localStorage and skips
  // an identical save; a signature left by the previous test would make this
  // test wait for a save that correctly never fires.
  localStorage.removeItem("aePlanner.tudelft.savedSig.v1");
  h.upsertPlan = vi.fn(async () => ({ plan: { id: 999 } }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete window.Clerk;
});

describe("save-state toolbar indicator", () => {
  it('shows "Saving…" while the debounced save is pending, then "Saved" once upsertPlan resolves, with aria-live="polite"', async () => {
    let resolveUpsert;
    h.upsertPlan = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveUpsert = resolve;
        })
    );
    // Clerk arrives via a 500ms poll (App.jsx) — see App.signout.dom.test.jsx
    // for the same real-timer wait pattern.
    window.Clerk = { loaded: true, user: { id: "user_1" } };

    mount();

    const savingEl = await waitFor(() => screen.getByText("Saving…"), { timeout: 4000 });
    expect(savingEl.getAttribute("aria-live")).toBe("polite");

    // The debounced save fires 700ms after the sync effect arms — confirm it
    // actually reached the server call before resolving it.
    await waitFor(() => expect(h.upsertPlan).toHaveBeenCalled(), { timeout: 4000 });

    resolveUpsert({ plan: { id: 999 } });

    const savedEl = await waitFor(() => screen.getByText("Saved"), { timeout: 4000 });
    expect(savedEl.getAttribute("aria-live")).toBe("polite");
  });

  it('shows "Not saved — retrying" when the mocked upsertPlan rejects with a 5xx', async () => {
    h.upsertPlan = vi.fn(async () => {
      throw new HTTPError("upstream boom", 502, {});
    });
    window.Clerk = { loaded: true, user: { id: "user_2" } };

    mount();

    const errorEl = await waitFor(() => screen.getByText("Not saved — retrying"), { timeout: 4000 });
    expect(errorEl.getAttribute("aria-live")).toBe("polite");
  });

  it("shows none of the sync labels for an anonymous session — nothing syncs, so nothing may be claimed", async () => {
    h.upsertPlan = vi.fn(async () => ({ plan: { id: 999 } }));
    // Clerk loaded, but signed out: the poll resolves quickly to "no user"
    // instead of leaving this ambiguous with "Clerk never loaded".
    window.Clerk = { loaded: true, user: null };

    mount();

    // Long enough to clear both the 500ms Clerk poll and usePlanSync's 700ms
    // debounce, so a false pass (indicator just hasn't appeared YET) is ruled
    // out rather than merely unobserved.
    await new Promise((resolve) => setTimeout(resolve, 1500));

    expect(screen.queryByText("Saving…")).toBeNull();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.queryByText("Not saved — retrying")).toBeNull();
    expect(h.upsertPlan).not.toHaveBeenCalled();
  });

  it("retries a rate-limited (429) save and only toasts once the retries are spent", async () => {
    // Retry-After of 50ms keeps the real-timer test fast; the hook honours it.
    h.upsertPlan = vi.fn(async () => {
      throw new HTTPError("Too many requests", 429, { retryAfterMs: 50 });
    });
    window.Clerk = { loaded: true, user: { id: "user_429" } };

    mount();

    const toast = await waitFor(() => screen.getByRole("alert"), { timeout: 4000 });
    expect(toast.textContent).toContain("Could not save your plan");
    expect(h.upsertPlan).toHaveBeenCalledTimes(3);
  });

  it("keeps the save-failure toast clear of the sticky planner header", async () => {
    h.upsertPlan = vi.fn(async () => {
      throw new HTTPError("Sign-in required", 401, {});
    });
    window.Clerk = { loaded: true, user: { id: "user_3" } };

    mount();

    const toast = await waitFor(() => screen.getByRole("alert"), { timeout: 4000 });
    expect(toast.textContent).toContain("Could not save your plan");

    // Every header in the app (.plan-header, .wizard-header, ChromeBar) is
    // sticky at top:0 and 56px tall, and on the mist theme it is a
    // backdrop-filter glass surface. A toast starting above its bottom edge
    // painted over the plan title — both texts on the same rows, neither
    // readable. Read the height off the live header so this stays true if the
    // header is ever resized.
    // The toast sits below the MEASURED header (--planner-header-h: the
    // signed-in phone header is 99-140px); the unmeasured fallback must
    // still clear the 56px bar.
    const header = document.querySelector(".plan-header");
    expect(header).not.toBeNull();
    expect(toast.style.top).toContain("var(--planner-header-h");
    const fallback = Number.parseInt(/--planner-header-h,[ ]*([0-9]+)px/.exec(toast.style.top)?.[1], 10);
    expect(fallback).toBeGreaterThanOrEqual(Number.parseInt(header.style.height, 10));
  });
});
