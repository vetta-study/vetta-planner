// @vitest-environment jsdom
//
// hideProfileFilter, the half that matters: a TU Delft student whose persisted
// state still says filterProfile:true (the default until 2026-09-18) must see
// the whole catalogue in Browse, not a silently profile-filtered one with no
// toggle left to clear it. FilterBar.profileToggle.dom.test.jsx pins only the
// toggle's removal; this pins the derived `browseFilterProfile` in App.jsx.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  localStorage.setItem(
    "aePlanner.tudelft.v1",
    JSON.stringify({ step: 3, track: "ASM", profile: "MM", planA: [], filterProfile: true })
  );
  return { flags: { hideProfileFilter: true } };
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
        code: "AE-MM",
        name: "Multidisciplinary Design Studio",
        ec: 5,
        category: "elective",
        tracks: ["ASM"],
        profiles: ["MM"],
        quarters: [1],
        tags: [],
        type: "elective",
      },
      {
        code: "AE-SD",
        name: "Space Debris Mitigation",
        ec: 5,
        category: "elective",
        tracks: ["ASM"],
        profiles: ["SD"],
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
    _exportAdvisoryOnly: true,
    _hidePlanB: true,
    _hidePrereqStrip: true,
    _guideAutoOpen: false,
    _browseDefaultOpen: true,
    get _hideProfileFilter() {
      return h.flags.hideProfileFilter;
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

async function browseOpen() {
  await waitFor(() => expect(document.getElementById("browse-panel")).toBeTruthy(), { timeout: 3000 });
}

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

describe("hideProfileFilter — persisted filterProfile:true", () => {
  it("lists a course outside the student's profile when the flag is on", async () => {
    mount();
    await browseOpen();
    expect(screen.getByText("Multidisciplinary Design Studio")).toBeTruthy();
    expect(screen.getByText("Space Debris Mitigation")).toBeTruthy();
  });

  it("still filters it out when the flag is off (proves the filter is real)", async () => {
    h.flags.hideProfileFilter = false;
    try {
      mount();
      await browseOpen();
      expect(screen.getByText("Multidisciplinary Design Studio")).toBeTruthy();
      expect(screen.queryByText("Space Debris Mitigation")).toBeNull();
    } finally {
      h.flags.hideProfileFilter = true;
    }
  });
});
