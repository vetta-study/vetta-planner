// @vitest-environment jsdom
//
// W6 part 3 (2026-09-22): featureFlags.guideAutoOpen stops meaning "throw the
// StudentGuide modal at them" and starts meaning "show a one-time pointer at
// the ? button".
//
// The tenant flag itself is deliberately NOT flipped — scripts/catalogues/
// tum.config.json and the tenants row are shared with live TUM, so a flip would
// change production the instant it landed. What the flag DOES changed instead,
// which is exactly why this has to be tested through the real App with the flag
// ON: a test that only exercised guideAutoOpen=false would prove nothing.
//
// Same mock scaffold as App.tudelftSmoothing.dom.test.jsx; the flags are live
// bindings on tenantFlags.js, so they are mocked as getters.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guideCoachMarkKey, guideSeenKey } from "./lib/guideSeen.js";

const h = vi.hoisted(() => {
  // App.jsx snapshots persisted state once at module load.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 3, track: "ASM", profile: "MM", planA: [] }));
  return { flags: { guideAutoOpen: true } };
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
        name: "Gas Dynamics",
        ec: 3,
        category: "elective",
        tracks: ["ASM"],
        quarters: [1],
        tags: [],
        type: "elective",
        prereqs: [],
      },
    ]);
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
    askAI: () => {},
    fetchColumnSuggestions: () => {},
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
    _hidePlanB: true,
    _hidePrereqStrip: true,
    _hideProfileFilter: true,
    _browseDefaultOpen: false,
    get _guideAutoOpen() {
      return h.flags.guideAutoOpen;
    },
  };
});

import App from "./App.jsx";
import { trackEvent } from "./lib/track.js";

function mount() {
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

const coachMark = () => screen.queryByRole("note", { name: "Study guide hint" });
const guideOpens = () => vi.mocked(trackEvent).mock.calls.filter((c) => c[0] === "guide_opened");

beforeEach(() => {
  h.flags.guideAutoOpen = true;
  localStorage.removeItem(guideSeenKey());
  localStorage.removeItem(guideCoachMarkKey());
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

describe("guideAutoOpen — the coach mark replaces the self-opening modal", () => {
  it("shows the hint and does NOT open the guide by itself", () => {
    mount();

    const mark = coachMark();
    expect(mark).not.toBeNull();
    expect(mark.textContent).toContain("New here? The guide lives here.");
    // The old behaviour, gone: no forced open, and no auto_first_planner event.
    expect(guideOpens()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("blocks nothing — no backdrop, no modal role, no inert behind it", () => {
    mount();

    const mark = coachMark();
    expect(mark.getAttribute("aria-modal")).toBeNull();
    expect(mark.style.position).toBe("absolute");
    // The planner's own controls are still there and still reachable.
    expect(document.querySelector("[inert]")).toBeNull();
    expect(screen.getAllByRole("button", { name: /Browse Electives/i }).length).toBeGreaterThan(0);
  });

  it("opens the guide when clicked, under its own analytics source", () => {
    mount();

    fireEvent.click(within(coachMark()).getByRole("button", { name: "Open the study guide" }));

    expect(guideOpens()).toEqual([["guide_opened", { from: "coach_mark" }]]);
    // It retires itself the moment the guide is open.
    expect(coachMark()).toBeNull();
    expect(localStorage.getItem(guideCoachMarkKey())).toBeTruthy();
  });

  it("is dismissed by Escape — an ignorable hint, unlike the cookie banner", () => {
    mount();

    fireEvent.keyDown(window, { key: "Escape" });

    expect(coachMark()).toBeNull();
    expect(guideOpens()).toEqual([]);
    expect(localStorage.getItem(guideCoachMarkKey())).toBeTruthy();
  });

  it("is dismissed by its own control and never comes back on a later visit", () => {
    mount();
    fireEvent.click(within(coachMark()).getByRole("button", { name: "Dismiss" }));
    expect(coachMark()).toBeNull();

    cleanup();
    mount();
    expect(coachMark()).toBeNull();
  });

  it("never shows once the student has opened the guide by any other route", () => {
    localStorage.setItem(guideSeenKey(), new Date().toISOString());

    mount();

    expect(coachMark()).toBeNull();
  });

  it("does not show on a tenant with guideAutoOpen off", () => {
    h.flags.guideAutoOpen = false;

    mount();

    expect(coachMark()).toBeNull();
    expect(guideOpens()).toEqual([]);
  });
});
