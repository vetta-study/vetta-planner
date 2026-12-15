// @vitest-environment jsdom
//
// TU Delft smoothing pass, the other half of App.tudelftSmoothing.dom.test.jsx:
// a student who already HAS an elective in the plan. App reads its persisted
// state once at module load, so this case needs its own file.
//
//   browseDefaultOpen — must NOT open Browse over a plan that has electives
//   hidePrereqStrip   — the prereq-only red bar is gone; the checklist keeps
//                       the information
import { cleanup, render, screen } from "@testing-library/react";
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
const AE2 = {
  code: "AE2",
  name: "Turbomachinery",
  ec: 4,
  category: "elective",
  tracks: ["ASM"],
  quarters: [3],
  tags: [],
  type: "elective",
  prereqs: ["AE1"],
};

vi.hoisted(() => {
  const AE2h = {
    code: "AE2",
    name: "Turbomachinery",
    ec: 4,
    category: "elective",
    tracks: ["ASM"],
    quarters: [3],
    tags: [],
    type: "elective",
    prereqs: ["AE1"],
  };
  localStorage.setItem(
    "aePlanner.tudelft.v1",
    JSON.stringify({
      step: 3,
      track: "ASM",
      profile: "MM",
      planA: [{ course: AE2h, assignedQ: 3, displayType: "elective", compulsory: false }],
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
  useStepNav: () => ({ step: 3, navStep: vi.fn() }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses([AE1, AE2]);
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

describe("browseDefaultOpen — plan with an elective", () => {
  it("leaves Browse closed and logs no auto-open", async () => {
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    // Long enough for the Clerk poll tick (500 ms) to flip planHydrated.
    await new Promise((r) => setTimeout(r, 900));
    expect(document.getElementById("browse-panel")).toBeNull();
    expect(trackEvent).not.toHaveBeenCalledWith("browse_opened", expect.objectContaining({ from: "auto_empty_plan" }));
  });
});

describe("hidePrereqStrip — prereq-only issue", () => {
  it("renders no strip while the checklist still names the conflict", () => {
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    // AE2 is in the plan without AE1: a live prerequisite conflict.
    expect(screen.queryByText("Prerequisite conflict")).toBeNull();
    expect(screen.queryByRole("button", { name: /Details/ })).toBeNull();
    // The right-rail checklist (PlanChecklist) still carries the code.
    expect(screen.getAllByText(/AE1/).length).toBeGreaterThan(0);
  });
});
