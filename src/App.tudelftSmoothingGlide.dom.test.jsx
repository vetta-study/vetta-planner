// @vitest-environment jsdom
//
// Planner arrival glide (docs/plans/2026-09-18-browse-arrival-scroll.md): a
// fresh, empty-plan student lands on the plan first, holds ~700 ms, then
// glides ~1000 ms down to the auto-opened Browse panel. Separate file from
// App.tudelftSmoothing.dom.test.jsx because App.jsx snapshots localStorage
// once at module load (see App.tudelftSmoothingElectives.dom.test.jsx for the
// same pattern) and this suite drives window.requestAnimationFrame/scrollTo
// by hand with real timers, which would fight that file's own timing tests.
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 3, track: "ASM", profile: "MM", planA: [] }));
  return {
    flags: {
      exportAdvisoryOnly: true,
      hidePlanB: true,
      hidePrereqStrip: true,
      guideAutoOpen: false,
      hideProfileFilter: true,
      browseDefaultOpen: true,
    },
  };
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
  },
}));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: vi.fn() }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses([
      {
        code: "AE1",
        name: "Fatigue",
        ec: 5,
        category: "ppd",
        tracks: ["ASM"],
        quarters: [1],
        tags: [],
        type: "elective",
      },
    ]);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "Test Uni" };
  },
}));

vi.mock("./hooks/usePlanSync.js", () => ({
  usePlanSync: () => ({ _remoteId: { current: "p1" }, hasRemoteId: true, setHasRemoteId: () => {} }),
}));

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

vi.mock("./lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    _themeVariant: "mist",
    _isCorporate: false,
    _isTUM: false,
    _isTUDelft: true,
    _prereqsEnforced: false,
    _hideInbox: true,
    get _exportAdvisoryOnly() {
      return h.flags.exportAdvisoryOnly;
    },
    get _hidePlanB() {
      return h.flags.hidePlanB;
    },
    get _hidePrereqStrip() {
      return h.flags.hidePrereqStrip;
    },
    get _guideAutoOpen() {
      return h.flags.guideAutoOpen;
    },
    get _hideProfileFilter() {
      return h.flags.hideProfileFilter;
    },
    get _browseDefaultOpen() {
      return h.flags.browseDefaultOpen;
    },
  };
});

import App from "./App.jsx";

function mount() {
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  window.Clerk = { loaded: true, user: null };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }))
  );
  window.print = vi.fn();
  // Real timers throughout (App.jsx's poll interval, the hold setTimeout, and
  // animateScrollTo's rAF loop all run on the real clock) — only scrollTo and
  // rAF are swapped for spies so the glide is observable without a real
  // layout (jsdom never lays anything out, so getBoundingClientRect is 0s).
  window.scrollTo = vi.fn();
  window.cancelAnimationFrame = vi.fn();
  window.requestAnimationFrame = vi.fn((cb) => setTimeout(() => cb(performance.now()), 16));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete window.Clerk;
});

describe("planner arrival glide", () => {
  it("starts at the top, holds, then glides via animateScrollTo — all through window.scrollTo", async () => {
    mount();

    // (a) The very first scroll on arrival is an instant jump to the top —
    // fired synchronously by the step===3 effect, before Browse ever opens.
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });

    // (b) Browse auto-opens once planHydrated flips (~500 ms, the poll
    // interval's first tick), but the glide holds ~700 ms from arrival
    // before its first frame — well past the poll tick alone.
    await wait(550);
    expect(window.scrollTo).toHaveBeenCalledTimes(1);

    // (c) Past the hold, animateScrollTo's rAF loop (our mocked
    // requestAnimationFrame) is driving further scrollTo calls, every one
    // through the "auto" behavior — the glide, not a native smooth scroll.
    await wait(350);
    expect(window.scrollTo.mock.calls.length).toBeGreaterThan(1);
    for (const [opts] of window.scrollTo.mock.calls) {
      expect(opts.behavior).toBe("auto");
    }
  });
});
