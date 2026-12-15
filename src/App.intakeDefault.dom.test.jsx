// @vitest-environment jsdom
//
// W6 part 2 (2026-09-22): the TU Delft intake question stops blocking the way
// into the planner.
//
// It used to render as a modal with no cancel on the first arrival at step 3,
// asking September vs February before the student had seen a single course.
// Almost every student is a September starter, so the question bought a forced
// decision from everyone to confirm a default they already had. September
// (intakeOffset 0) is the default now; the question is reachable in one click
// from the IntakeBadge that is permanently in the utility row.
//
// The dangerous half is silent: nothing may be WRITTEN on first run, or a
// student who answered February months ago would be reset to September by the
// default. useIntake is mocked at its seam so setIntake is observable.
//
// Same mock scaffold as App.guideCoachMark.dom.test.jsx.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  // App.jsx snapshots persisted state once at module load.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 3, track: "ASM", profile: "MM", planA: [] }));
  return {
    setIntake: null,
    // Default: the tenant HAS the intake feature and this student has never
    // been asked — precisely the state that used to trigger the blocking modal.
    intake: { intake: "autumn", intakeSetAt: null, offset: 0, enabled: true },
  };
});

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("./hooks/useIntake.js", () => ({
  useIntake: () => ({
    offset: h.intake.offset,
    intake: h.intake.intake,
    intakeSetAt: h.intake.intakeSetAt,
    enabled: h.intake.enabled,
    needsChoice: h.intake.enabled && h.intake.intakeSetAt == null,
    offsetKnown: true,
    loading: false,
    setIntake: (...a) => h.setIntake(...a),
  }),
}));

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

// guideAutoOpen off: this file is about the intake question, and the W6 coach
// mark has its own file.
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
    _guideAutoOpen: false,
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

const picker = () => screen.queryByText("When did you start this programme?");
const changeBtn = () => screen.queryByRole("button", { name: "Change your start term" });

beforeEach(() => {
  h.intake = { intake: "autumn", intakeSetAt: null, offset: 0, enabled: true };
  h.setIntake = vi.fn(() => Promise.resolve({ ok: true, moved: 0, stranded: [], offset: 0 }));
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

describe("intake — first run no longer blocks the planner", () => {
  it("lets an unanswered student straight into the planner", () => {
    mount();

    expect(picker()).toBeNull();
    expect(screen.getAllByRole("button", { name: /Browse Electives/i }).length).toBeGreaterThan(0);
  });

  it("defaults to September and writes nothing", () => {
    mount();

    expect(screen.getAllByText("September").length).toBeGreaterThan(0);
    expect(screen.queryByText("February")).toBeNull();
    // The silent failure this guards: a default that persists itself would
    // overwrite a real answer on the next student who has one.
    expect(h.setIntake).not.toHaveBeenCalled();
  });

  it("never overwrites an answer already on record", () => {
    h.intake = { intake: "spring", intakeSetAt: "2026-02-01T00:00:00.000Z", offset: 2, enabled: true };

    mount();

    expect(screen.getAllByText("February").length).toBeGreaterThan(0);
    expect(h.setIntake).not.toHaveBeenCalled();
    expect(picker()).toBeNull();
  });
});

describe("intake — the badge is the way back to the question", () => {
  it("opens the picker from the badge, in one click, and lets it be cancelled", () => {
    mount();

    fireEvent.click(changeBtn());
    expect(picker()).not.toBeNull();

    // First run used to have NO cancel. It always does now.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(picker()).toBeNull();
  });

  it("switches to February in one click from the planner", () => {
    mount();

    fireEvent.click(changeBtn());
    fireEvent.click(screen.getByRole("button", { name: "February intake" }));

    expect(h.setIntake).toHaveBeenCalledWith("spring");
    expect(picker()).toBeNull();
  });

  it("shows no badge and no picker on a tenant without the intake feature", () => {
    h.intake = { intake: "autumn", intakeSetAt: null, offset: 0, enabled: false };

    mount();

    expect(changeBtn()).toBeNull();
    expect(picker()).toBeNull();
  });
});
