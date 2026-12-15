// @vitest-environment jsdom
// AI-SUGGESTION-TEST-GAPS (Bug 1) — the Columns page's "Continue" button must
// hand the student over to the Planner tab WITH AI suggestions auto-populating
// (askAI("",false)) instead of landing them on an empty AI panel. The auto-fire
// is gated: it must NOT re-fire when suggestions (aiSug) or a prior reasoning
// (aiR) already exist — e.g. the student walked Back to the Columns page and
// Continued again — because that would burn a monthly AI call for nothing.
//
// App.jsx is a large monolithic component, so this mounts it with its heavy
// concerns mocked at the hook seam (useStepNav pinned to the Columns step,
// usePlanAI fully controllable, catalogue/sync/submissions stubbed) and tests
// ONLY the Continue button's onClick contract: navStep(3) + conditional askAI.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  navStep: vi.fn(),
  askAI: vi.fn(),
  fetchColumnSuggestions: vi.fn(),
  // Mutable so a test can walk About You (2) -> Columns (5) on ONE App
  // instance, which is the only way to observe state that has to survive the
  // step change (it used to be the Skip-AI opt-out; W7 removed that control,
  // and the Columns page still must not call askAI on the student's behalf).
  step: 5,
  isTUM: false,
  isTUDelft: false,
  catalogueReady: true,
  rulesConfig: {
    categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 0 }],
    moduleColumns: [{ key: "COL1", track: "COL1", label: "Overall System", min: 0, max: null }],
  },
  courses: [{ code: "MW1", name: "Flight Systems", ec: 5, category: "mastermodule", tracks: ["COL1"] }],
  // Mutable per-test AI state read by the usePlanAI mock below.
  state: { aiSug: [], aiR: "" },
}));

// Pin the wizard on the Columns step (5) and spy the navigation, so clicking
// Continue never actually mounts the full Planner view — this test owns the
// button's contract, not the Planner's render tree.
vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: h.step, navStep: h.navStep }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    if (h.catalogueReady && h.courses.length > 0) applyCourses(h.courses);
    return {
      catalogueReady: h.catalogueReady,
      catalogueLoading: false,
      catalogueError: null,
      tenantName: "Test Uni",
    };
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
    aiSug: h.state.aiSug,
    aiR: h.state.aiR,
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
    askAI: h.askAI,
    fetchColumnSuggestions: h.fetchColumnSuggestions,
    reconcileAfterAccept: () => {},
    dismissSuggestion: () => {},
  }),
}));

// Force the config-gated Columns page on (it is off for the default test
// tenant); everything else in tenantFlags stays real.
vi.mock("./lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _hydratedRulesConfig() {
      return h.rulesConfig;
    },
    _moduleColumnsPage: true,
    get _isTUM() {
      return h.isTUM;
    },
    // Controllable too: App's guide gating is now _isTUM||_isTUDelft, and the
    // real binding resolves from the URL (jsdom serves "/", whose tenant
    // default is tudelft), which would pin it true for every case below.
    get _isTUDelft() {
      return h.isTUDelft;
    },
  };
});

import App from "./App.jsx";

function renderColumnsPage() {
  const view = render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  // Mount effects (deep-link history seeding) call navStep themselves —
  // clear so assertions see only the Continue click's calls.
  h.navStep.mockClear();
  h.askAI.mockClear();
  return view;
}

beforeEach(() => {
  localStorage.clear();
  h.step = 5;
  h.isTUM = false;
  h.isTUDelft = false;
  h.catalogueReady = true;
  h.rulesConfig = {
    categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 0 }],
    moduleColumns: [{ key: "COL1", track: "COL1", label: "Overall System", min: 0, max: null }],
  };
  h.courses = [{ code: "MW1", name: "Flight Systems", ec: 5, category: "mastermodule", tracks: ["COL1"] }];
  h.state.aiSug = [];
  h.state.aiR = "";
  // Fire-and-forget analytics / peer-stats calls must never hit a network.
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

describe("Columns page Continue button — Planner handoff with AI auto-populate (Bug 1)", () => {
  it("recomputes columns and courses when tenant catalogue hydration completes", () => {
    h.catalogueReady = false;
    h.rulesConfig = {};
    h.courses = [];
    const view = renderColumnsPage();
    expect(screen.queryByRole("button", { name: /Overall System/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Continue" }).disabled).toBe(false);

    h.catalogueReady = true;
    h.rulesConfig = {
      categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 5 }],
      moduleColumns: [{ key: "COL1", track: "COL1", label: "Overall System", min: 5, max: null }],
    };
    h.courses = [{ code: "MW1", name: "Flight Systems", ec: 5, category: "mastermodule", tracks: ["COL1"] }];
    view.rerender(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );

    // Scoped to the column picker: the checklist's column row is a button too.
    expect(
      within(view.container.querySelector(".mc-cols")).getByRole("button", { name: /Overall System/i })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /MW1.*Flight Systems/i })).toBeTruthy();
    expect(screen.getByText("Overall System needs 5.0 more EC")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue" }).disabled).toBe(true);
  });

  // #124 W8. This Continue used to fire askAI() itself, which meant TUM — the
  // October pilot tenant — still got an auto-generated suggestion list, one
  // step after the TU Delft path stopped producing one. W8's whole purpose is
  // to measure how many students actually want suggestions, and an auto-fire
  // on the pilot tenant produces no such signal. No path generates the list
  // now; the panel waits for "Suggest courses for me".
  it("navigates to the Planner without firing askAI", () => {
    renderColumnsPage();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(h.navStep).toHaveBeenCalledWith(3);
    expect(h.askAI).not.toHaveBeenCalled();
  });

  it("does not fire askAI when suggestions are already populated (aiSug non-empty)", () => {
    h.state.aiSug = [{ code: "AE1", reason: "fits" }];
    renderColumnsPage();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(h.navStep).toHaveBeenCalledWith(3);
    expect(h.askAI).not.toHaveBeenCalled();
  });

  it("does not fire askAI when a prior AI reasoning exists (aiR set)", () => {
    h.state.aiR = "Here is why these fit";
    renderColumnsPage();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(h.navStep).toHaveBeenCalledWith(3);
    expect(h.askAI).not.toHaveBeenCalled();
  });
});

// The About You opt-out used to have to SURVIVE this step, because the Columns
// page's Continue fired askAI() unconditionally — so a student who explicitly
// opted out still burned an AI call and landed on an auto-expanded panel.
//
// Since #124 W8 removed that auto-fire there is nothing left to opt out of, so
// these now assert the stronger property: NEITHER About You button can produce
// an elective-suggestion call here. Kept rather than deleted because "the
// student pressed the skip button" and "the student pressed the normal button"
// are the two states that used to diverge, and a re-introduced auto-fire would
// show up in exactly one of them.
describe("Columns page Continue button — no AI call from either About You path", () => {
  function walkFromAboutYou(clickLabel) {
    h.isTUM = true; // TUM skips track selection, so About You renders standalone
    h.step = 2;
    const view = render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole("button", { name: clickLabel }));
    // navStep is a spy, so drive the step change by hand — same App instance,
    // which is the point: aiOptedOut must survive it.
    h.step = 5;
    view.rerender(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    h.navStep.mockClear();
    h.askAI.mockClear();
    h.fetchColumnSuggestions.mockClear();
    return view;
  }

  // The 'Skip AI suggestions' twin of this test went away with the button
  // itself (W7): About You now has exactly one forward control, so there is
  // only one path into the Columns page left to assert.
  it("does not fire askAI on Continue after the student chose the normal 'Continue'", () => {
    // The case that used to auto-fire: the student never opted out, so the old
    // `!aiOptedOut` guard let the Columns page call askAI on their behalf.
    walkFromAboutYou("Continue");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(h.navStep).toHaveBeenCalledWith(3);
    expect(h.askAI).not.toHaveBeenCalled();
  });
});

// The columns page is gated on feature_flags.moduleColumnsPage, NOT on _isTUM
// (see tenantFlags.js), so any tenant can opt in with a one-line config change.
// The guide it opens is hand-written per curriculum — SPO 2024, TUMonline and
// the seven SPO columns for TUM; quarters, PPD and the TU Delft study guide for
// TU Delft. A tenant with no section set of its own must get no button rather
// than another university's regulations presented as its own.
describe("Columns page guide button — tenant gating", () => {
  it("offers the guide on TUM", () => {
    h.isTUM = true;
    renderColumnsPage();
    expect(screen.getByRole("button", { name: "Open the study guide" })).toBeTruthy();
  });

  it("offers the guide on TU Delft, which has its own section set", () => {
    h.isTUDelft = true;
    renderColumnsPage();
    expect(screen.getByRole("button", { name: "Open the study guide" })).toBeTruthy();
  });

  it("hides the guide for a tenant with no section set that has the columns page switched on", () => {
    h.isTUM = false;
    h.isTUDelft = false;
    renderColumnsPage();
    expect(screen.queryByRole("button", { name: "Open the study guide" })).toBeNull();
  });
});

// The guide used to auto-open once and then live behind two ad-hoc "Guide"
// text buttons on two of the four screens. A student who dismissed the
// first-run overlay on the landing page had no way back to it from About You.
// The "?" is now the same control in the same corner of every header.
describe("Guide button — reachable from every step, not only first run", () => {
  it.each([
    ["landing", 0],
    ["About You", 2],
    ["module columns", 5],
  ])("offers the guide on the %s step", (_label, step) => {
    h.isTUM = true;
    h.step = step;
    renderColumnsPage();
    expect(screen.getAllByRole("button", { name: "Open the study guide" }).length).toBeGreaterThan(0);
  });
});

// The "Plan requirements" column rows looked like chips but did nothing
// (PostHog, Oct 2026: 76 dead clicks from 34 students; 9 then picked the
// column by hand). A row now opens its column, and on a phone — where the
// checklist sits below the whole course list — brings the list into view.
describe("Columns page — a requirements row opens its column", () => {
  function twoColumns() {
    h.rulesConfig = {
      categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 0 }],
      moduleColumns: [
        { key: "COL1", track: "COL1", label: "Overall System", min: 0, max: null },
        { key: "COL2", track: "COL2", label: "Propulsion", min: 0, max: null },
      ],
    };
    h.courses = [
      { code: "MW1", name: "Flight Systems", ec: 5, category: "mastermodule", tracks: ["COL1"] },
      { code: "MW2", name: "Rocket Engines", ec: 5, category: "mastermodule", tracks: ["COL2"] },
    ];
  }
  function clickPropulsionRow(container) {
    const checklist = container.querySelector(".plan-checklist");
    fireEvent.click(within(checklist).getByRole("button", { name: /Propulsion/ }));
  }
  function stubViewport(phone) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((q) => ({ matches: phone && q.includes("max-width"), media: q, addListener() {}, removeListener() {} }))
    );
  }

  it("shows the clicked column's courses", () => {
    twoColumns();
    const { container } = renderColumnsPage();
    expect(screen.getByRole("button", { name: /MW1.*Flight Systems/ })).toBeTruthy();
    clickPropulsionRow(container);
    expect(screen.getByRole("button", { name: /MW2.*Rocket Engines/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /MW1.*Flight Systems/ })).toBeNull();
  });

  it("marks the open column's row as current", () => {
    twoColumns();
    const { container } = renderColumnsPage();
    const checklist = within(container.querySelector(".plan-checklist"));
    expect(checklist.getByRole("button", { name: /Overall System/ }).getAttribute("aria-current")).toBe("true");
    expect(checklist.getByRole("button", { name: /Propulsion/ }).getAttribute("aria-current")).toBeNull();
    clickPropulsionRow(container);
    expect(checklist.getByRole("button", { name: /Propulsion/ }).getAttribute("aria-current")).toBe("true");
    expect(checklist.getByRole("button", { name: /Overall System/ }).getAttribute("aria-current")).toBeNull();
  });

  it("on a phone, scrolls the column strip into view with the opened chip visible", () => {
    twoColumns();
    stubViewport(true);
    const original = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const { container } = renderColumnsPage();
      clickPropulsionRow(container);
      const strip = container.querySelector(".mc-cols");
      const chip = strip.querySelector('[data-col-key="COL2"]');
      expect(scrollIntoView.mock.contexts).toEqual([chip, strip]);
      expect(scrollIntoView.mock.calls[0][0]).toEqual({ behavior: "smooth", inline: "nearest", block: "nearest" });
      // The strip lands at the top, so the course list sits right under it.
      expect(scrollIntoView.mock.calls[1][0]).toEqual({ behavior: "smooth", block: "start" });
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("jumps instead of gliding under reduced motion", () => {
    twoColumns();
    vi.stubGlobal(
      "matchMedia",
      vi.fn((q) => ({ matches: true, media: q, addListener() {}, removeListener() {} }))
    );
    const original = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const { container } = renderColumnsPage();
      clickPropulsionRow(container);
      expect(scrollIntoView.mock.calls.map((c) => c[0].behavior)).toEqual(["auto", "auto"]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("does not scroll on desktop, where the list is already beside the checklist", () => {
    twoColumns();
    stubViewport(false);
    const original = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const { container } = renderColumnsPage();
      clickPropulsionRow(container);
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
