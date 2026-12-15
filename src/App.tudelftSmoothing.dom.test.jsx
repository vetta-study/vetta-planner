// @vitest-environment jsdom
//
// TU Delft smoothing pass (docs/plans/2026-09-18-tudelft-smoothing.md): the
// four App-level behaviours behind the new tenant flags, on a fresh student
// whose plan holds no electives yet.
//
//   browseDefaultOpen  — Browse opens by itself once the plan has settled
//   exportAdvisoryOnly — Export never opens the gate modal; DRAFT + Remarks print
//   hidePlanB          — no Plan B entry in the Actions menu
//   guideAutoOpen=false — the guide does not force itself open
//
// Same mock scaffold as App.browseButton.dom.test.jsx. The flags are live
// bindings on tenantFlags.js, so they are mocked as getters.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  // App.jsx snapshots persisted state once at module load.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 3, track: "ASM", profile: "MM", planA: [] }));
  return {
    flags: {
      exportAdvisoryOnly: true,
      hidePlanB: true,
      hidePrereqStrip: true,
      guideAutoOpen: false,
      hideProfileFilter: true,
      browseDefaultOpen: true,
      hideFeedback: false,
    },
  };
});

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("./lib/env.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, FEEDBACK_URL: "https://forms.example/feedback" };
});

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
    get _hideFeedback() {
      return h.flags.hideFeedback;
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

beforeEach(() => {
  // Signed-out student with Clerk loaded: nothing will hydrate from the
  // server, so the local plan is the settled plan (planHydrated flips on the
  // first poll tick).
  window.Clerk = { loaded: true, user: null };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }))
  );
  window.print = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete window.Clerk;
});

describe("browseDefaultOpen — empty plan", () => {
  it("opens Browse once the plan has settled and logs where it came from", async () => {
    mount();
    expect(document.getElementById("browse-panel")).toBeNull();
    await waitFor(() => expect(document.getElementById("browse-panel")).toBeTruthy(), { timeout: 3000 });
    expect(trackEvent).toHaveBeenCalledWith("browse_opened", { from: "auto_empty_plan" });
  });

  it("stays closed when the flag is off", async () => {
    h.flags.browseDefaultOpen = false;
    try {
      mount();
      await new Promise((r) => setTimeout(r, 900));
      expect(document.getElementById("browse-panel")).toBeNull();
    } finally {
      h.flags.browseDefaultOpen = true;
    }
  });
});

describe("exportAdvisoryOnly", () => {
  it("shows the header Export button and prints a DRAFT with remarks instead of refusing", () => {
    mount();
    const btn = screen.getByRole("button", { name: "Export Plan (PDF)" });
    // An empty plan is far below minTotalEC: the old gate would have blocked.
    expect(screen.getByTestId("print-draft-banner")).toBeTruthy();
    expect(screen.getByTestId("print-remarks")).toBeTruthy();
    fireEvent.click(btn);
    expect(window.print).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Plan Cannot Be Exported Yet")).toBeNull();
    expect(trackEvent).toHaveBeenCalledWith(
      "plan_exported_pdf",
      expect.objectContaining({ draft: true, findings: expect.arrayContaining(["total_ec_low"]) })
    );
    expect(trackEvent).not.toHaveBeenCalledWith("plan_export_blocked", expect.anything());
  });
});

describe("hidePlanB", () => {
  it("drops the one-item Actions menu and shows the direct Export button on phones", () => {
    mount();
    expect(screen.queryByRole("button", { name: /Actions/ })).toBeNull();
    const btn = screen.getByRole("button", { name: "Export Plan (PDF)" });
    expect(btn.className).not.toContain("hide-mobile");
  });
});

describe("guideAutoOpen=false", () => {
  it("does not force the guide open on first planner arrival", async () => {
    mount();
    await new Promise((r) => setTimeout(r, 100));
    expect(trackEvent).not.toHaveBeenCalledWith(
      "guide_opened",
      expect.objectContaining({ from: "auto_first_planner" })
    );
  });
});

describe("hideFeedback", () => {
  it("shows the toolbar Give feedback link when the flag is off", () => {
    mount();
    expect(screen.getByText("Give feedback")).toBeTruthy();
  });

  it("hides the toolbar Give feedback link when the flag is on", () => {
    h.flags.hideFeedback = true;
    try {
      mount();
      expect(screen.queryByText("Give feedback")).toBeNull();
    } finally {
      h.flags.hideFeedback = false;
    }
  });
});

describe("Year tabs — single line", () => {
  it("keeps the Year N label on one line", () => {
    mount();
    const tab2 = document.getElementById("year-tab-2");
    expect(tab2).toBeTruthy();
    expect(tab2.style.whiteSpace).toBe("nowrap");
  });
});

describe("stats5 — two-tile monochrome total", () => {
  it("shows Total EC (whole degree, including the fixed Year 2) and PPD EC, and drops Compulsory/Electives/Conflicts", () => {
    mount();
    // Scoped to the rail: the phone progress bar repeats the Total-EC figure.
    const rail = within(document.querySelector(".validation-sidebar"));
    expect(rail.getByText("Total EC")).toBeTruthy();
    // Empty plan: 0 EC planned + the fixed 60 EC Year 2 = 60 / (60 + 60).
    expect(rail.getByText("60.0 / 120")).toBeTruthy();
    expect(screen.getByText("PPD EC")).toBeTruthy();
    expect(screen.queryByText("Compulsory")).toBeNull();
    expect(screen.queryByText("Electives")).toBeNull();
    expect(screen.queryByText("Conflicts")).toBeNull();
  });

  it("renders the stats5 box after the Plan requirements panel in DOM order", () => {
    mount();
    const statsEl = within(document.querySelector(".validation-sidebar")).getByText("Total EC").closest(".stats5");
    const checklistHeading = screen.getByText("Plan requirements");
    expect(statsEl).toBeTruthy();
    const position = checklistHeading.compareDocumentPosition(statsEl);
    expect(Boolean(position & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });
});
