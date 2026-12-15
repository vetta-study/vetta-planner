// @vitest-environment jsdom
// W8/#124 — production data from TU Delft showed the AI suggestion list
// generating itself on profile completion was unwanted: only 16 of 224
// AI-suggested courses were ever added, 18 of 24 students who saw a list took
// no action at all, and Browse alone supplied 100 of 109 course adds. This
// file proves the fix at the App.jsx level: completing "About You" no longer
// requests suggestions itself, and an explicit press is the only thing that
// does. (The explicit press used to be the accordion's "Suggest courses for
// me"; since that panel was deleted on 2026-09-22 it is the ✦ button in
// Browse.)
//
// Heavy hooks are mocked at their seam, same convention as
// App.aiMove.dom.test.jsx / App.columns.dom.test.jsx. askAI is a spy that
// also fires trackEvent("ai_suggested", ...) itself — mirroring what the real
// askAI (src/hooks/usePlanAI.js) does — so this test can assert on the event
// without re-running the whole AI pipeline.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTenantSlug } from "./lib/tenant.js";

const h = vi.hoisted(() => ({
  courses: [],
  askAI: null,
  trackEvent: null,
  // The accordion is deleted, so flag-OFF now means "no Plan A AI surface at
  // all" rather than "the old surface". Kept false as the per-test default so
  // the no-auto-ask assertions hold on the barest possible planner; the ✦
  // button's own behaviour is asserted with it flipped on.
  aiInBrowse: false,
}));

vi.mock("./lib/track.js", () => ({
  trackEvent: (...args) => h.trackEvent(...args),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    if (h.courses.length > 0) applyCourses(h.courses);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "TU Delft" };
  },
}));

vi.mock("./hooks/usePlanSync.js", () => ({
  usePlanSync: () => ({ _remoteId: { current: null }, hasRemoteId: false, setHasRemoteId: () => {} }),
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
    aiQuality: {},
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
    setAiMoveSug: () => {},
    setAiNotice: () => {},
    setAiError: () => {},
    setRefinePrompt: () => {},
    askAI: (...args) => h.askAI(...args),
    fetchColumnSuggestions: () => {},
    reconcileAfterAccept: () => {},
    dismissSuggestion: () => {},
  }),
}));

// A deliberately small rulesConfig, same reason as App.aiMove.dom.test.jsx —
// only the AI-trigger wiring is under test, not the EC math.
vi.mock("./lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _aiInBrowse() {
      return h.aiInBrowse;
    },
    _hydratedRulesConfig: {
      minTotalEC: 15,
      maxTotalEC: 40,
      quarterLabel: "Q",
      quarterOverloadEC: 12,
      quarterUnderloadEC: 0,
    },
  };
});

const STORAGE_KEY = `aePlanner.${getActiveTenantSlug()}.v1`;

function course(code, name) {
  return {
    code,
    name,
    ec: 5,
    quarters: [1, 3],
    span: 1,
    type: "elective",
    category: "elective",
    prereqs: [],
    tracks: ["ASM"],
    profiles: ["MM"],
  };
}
const CATALOGUE = [course("AE1", "Fatigue of Structures"), course("AE2", "Composite Design")];

beforeEach(() => {
  localStorage.clear();
  h.courses = CATALOGUE;
  h.aiInBrowse = false;
  h.trackEvent = vi.fn();
  // Mirrors what the real askAI (src/hooks/usePlanAI.js) does: fires
  // ai_suggested at the start of the request, before any network call.
  h.askAI = vi.fn(() => {
    h.trackEvent("ai_suggested", { simulated: true });
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("About You — profile completion no longer self-generates suggestions", () => {
  it("navigates on 'Continue' without requesting AI suggestions, and marks askedAi:false", async () => {
    vi.resetModules();
    vi.doMock("./hooks/useStepNav.js", () => ({
      useStepNav: () => ({ step: 2, navStep: () => {} }),
    }));
    const App = (await import("./App.jsx")).default;
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );

    // The button that used to read "Ask AI & Continue" is now just "Continue".
    expect(screen.queryByRole("button", { name: /Ask AI/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(h.askAI).not.toHaveBeenCalled();
    expect(h.trackEvent).not.toHaveBeenCalledWith("ai_suggested", expect.anything());
    expect(h.trackEvent).toHaveBeenCalledWith("profile_completed", expect.objectContaining({ askedAi: false }));
  });
});

describe("AI suggestions — only on explicit request", () => {
  async function mountPlanner() {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ step: 3, track: "ASM", profile: "MM", activePlan: "A", planA: [], planB: [] })
    );
    vi.resetModules();
    vi.doMock("./hooks/useStepNav.js", () => ({
      useStepNav: () => ({ step: 3, navStep: () => {} }),
    }));
    const App = (await import("./App.jsx")).default;
    return render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
  }

  // The accordion this used to assert through ("AI suggestions" disclosure →
  // "Suggest courses for me") was deleted on 2026-09-22. What the W8/#124 fix
  // is actually about survives it: landing on the planner must not spend an AI
  // call, whatever the surface, so that is what this now pins.
  it("mounts the planner without asking the AI anything, on either surface", async () => {
    await mountPlanner();

    expect(screen.queryByRole("button", { name: /AI suggestions/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Suggest courses for me" })).toBeNull();
    expect(h.askAI).not.toHaveBeenCalled();
    expect(h.trackEvent).not.toHaveBeenCalledWith("ai_suggested", expect.anything());

    // Opening Browse is a browse action, not an AI one.
    fireEvent.click(screen.getByRole("button", { name: "Browse Electives" }));
    expect(h.askAI).not.toHaveBeenCalled();
  });

  it("with aiInBrowse on, the ✦ button in Browse is the only thing that asks", async () => {
    h.aiInBrowse = true;
    await mountPlanner();

    expect(screen.queryByRole("button", { name: /AI suggestions/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Suggest courses for me" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Browse Electives" }));
    expect(h.askAI).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Suggest for me/ }));
    expect(h.askAI).toHaveBeenCalledTimes(1);
    expect(h.trackEvent).toHaveBeenCalledWith("ai_suggested", expect.anything());
  });
});
