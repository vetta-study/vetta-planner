// @vitest-environment jsdom
//
// featureFlags.browseAlwaysOpen (TUM): the third arm of the auto-open matrix.
// Its two siblings live in App.tudelftSmoothing*.dom.test.jsx —
//
//   empty plan  + browseAlwaysOpen off -> opens, from:"auto_empty_plan"
//   has elective + browseAlwaysOpen off -> stays closed   (…Electives file)
//   has elective + browseAlwaysOpen ON  -> opens, from:"auto_arrival"  (here)
//
// App reads its persisted state once at module load and the tenantFlags mock
// below is static, so this case needs its own file, same as its siblings.
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const AE1 = {
  code: "AE1",
  name: "Gas Dynamics",
  ec: 3,
  category: "elective",
  tracks: ["ASM"],
  quarters: [1],
  tags: [],
  type: "elective",
  prereqs: [],
};

vi.hoisted(() => {
  const AE1h = {
    code: "AE1",
    name: "Gas Dynamics",
    ec: 3,
    category: "elective",
    tracks: ["ASM"],
    quarters: [1],
    tags: [],
    type: "elective",
    prereqs: [],
  };
  localStorage.setItem(
    "aePlanner.tudelft.v1",
    JSON.stringify({
      step: 3,
      track: "ASM",
      profile: "MM",
      planA: [{ course: AE1h, assignedQ: 1, displayType: "elective", compulsory: false }],
    })
  );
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
  useStepNav: () => ({ step: 3, navStep: vi.fn(), entryHadStep: true }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses([AE1]);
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
    _exportAdvisoryOnly: true,
    _hidePlanB: true,
    _hidePrereqStrip: true,
    _guideAutoOpen: false,
    _hideProfileFilter: true,
    _browseDefaultOpen: true,
    _browseAlwaysOpen: true,
  };
});

import App from "./App.jsx";
import { trackEvent } from "./lib/track.js";

beforeEach(() => {
  window.Clerk = { loaded: true, user: null };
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

describe("browseAlwaysOpen — plan that already has an elective", () => {
  it("opens Browse anyway and reports the arrival, not an empty plan", async () => {
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    // Long enough for the Clerk poll tick (500 ms) to flip planHydrated.
    await new Promise((r) => setTimeout(r, 900));
    expect(document.getElementById("browse-panel")).not.toBeNull();
    expect(trackEvent).toHaveBeenCalledWith("browse_opened", { from: "auto_arrival" });
    // The empty-plan series must stay clean, or the TU Delft baseline moves.
    expect(trackEvent).not.toHaveBeenCalledWith("browse_opened", { from: "auto_empty_plan" });
  });

  it("is still one-shot — a student who closes Browse is not fought", async () => {
    const view = render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    await new Promise((r) => setTimeout(r, 900));
    expect(document.getElementById("browse-panel")).not.toBeNull();
    const opens = () => trackEvent.mock.calls.filter((c) => c[0] === "browse_opened").length;
    const before = opens();
    view.rerender(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(opens()).toBe(before);
  });
});
