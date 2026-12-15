// @vitest-environment jsdom
//
// The 2026-09-11 "Cool mist" pass followed TU DELFT's path through the app, so
// the surfaces only TUM renders — the Master's Modules columns page, the Year-2
// WS/SS semester grid — were never given the mist treatment, and neither was the
// Year-2 thesis picture on either tenant. Under `flat` none of that is visible;
// the day `MIST_SLUGS` grows a second slug, all of it is.
//
// These tests pin the mist branches AND their flat counterparts, because the
// whole value of the change is that `flat` stayed byte-identical: an assertion
// that only checked the mist side would pass just as happily if the branch were
// unconditional.
//
// Geometry and elevation are `var(--…)` strings (src/lib/theme.js -> T), which
// jsdom keeps verbatim but never resolves, so the assertions read the raw style
// attribute rather than a computed value.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  // App.jsx reads its persisted state ONCE at module load (`_stored`,
  // src/App.jsx:87) — without a track and profile the planner short-circuits to
  // "No track or profile selected." and there is no Year tablist to click.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 3, track: "ASM", profile: "MM" }));
  return {
    step: 3,
    variant: "mist",
    isTUM: false,
    moduleColumnsPage: false,
    rulesConfig: {
      categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 0 }],
      moduleColumns: [
        { key: "COL1", track: "COL1", label: "Overall System", min: 0, max: null },
        { key: "COL2", track: "COL2", label: "Propulsion", min: 5, max: null },
      ],
    },
    courses: [{ code: "MW1", name: "Flight Systems", ec: 5, category: "mastermodule", tracks: ["COL1", "ASM"] }],
  };
});

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: h.step, navStep: vi.fn() }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses(h.courses);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "Test Uni" };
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

// `_themeVariant` and `_isTUM` pick every branch under test; the rest of
// tenantFlags stays real so qN, qLabel and the step flow behave normally.
vi.mock("./lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _themeVariant() {
      return h.variant;
    },
    get _isCorporate() {
      return h.variant === "flat";
    },
    get _isTUM() {
      return h.isTUM;
    },
    get _moduleColumnsPage() {
      return h.moduleColumnsPage;
    },
    get _hydratedRulesConfig() {
      return h.rulesConfig;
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

function openYear2() {
  mount();
  fireEvent.click(screen.getByRole("tab", { name: "Year 2" }));
}

// The period panel is the ancestor carrying the min-height; walking up from the
// sub-label keeps this independent of how many wrappers sit in between.
function panelFor(label) {
  let el = screen.getByText(label);
  while (el && !(el.getAttribute("style") || "").includes("min-height")) el = el.parentElement;
  return el;
}

beforeEach(() => {
  h.step = 3;
  h.variant = "mist";
  h.isTUM = false;
  h.moduleColumnsPage = false;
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

describe("Year 2 · WS/SS semesters (a TUM-only surface)", () => {
  it("gives the semester panel the mist column treatment, like Year 1", () => {
    h.isTUM = true;
    openYear2();
    const style = panelFor("WS Year 2").getAttribute("style");
    expect(style).toContain("var(--col-bg)");
    expect(style).toContain("var(--r-col)");
    // The flat card's hairline is what made it read as a card on a card.
    expect(style).not.toContain("solid");
  });

  it("leaves that panel a flat bordered card under the corporate variant", () => {
    h.isTUM = true;
    h.variant = "flat";
    openYear2();
    const style = panelFor("WS Year 2").getAttribute("style");
    expect(style).not.toContain("var(--col-bg)");
    expect(style).toContain("var(--r-card)");
    expect(style).toContain("solid");
  });
});

describe("Year 2 · the fixed thesis picture", () => {
  // Since the 2026-09-19 smoothing pass these blocks use the Year-1 card
  // vocabulary verbatim (PlanCard.jsx): the chip is always there, and the
  // coloured stripe is the flat variants ONLY extra channel.
  it("carries the category as a chip under mist, never as a left stripe", () => {
    openYear2();
    // Q2 starts it, Q3 continues, Q4 concludes — one chip each.
    expect(screen.getAllByText("Thesis").length).toBe(3);
    expect(document.body.innerHTML).not.toContain("border-left: 4px");
  });

  it("keeps the chip and adds the left stripe under the corporate variant", () => {
    h.variant = "flat";
    openYear2();
    expect(screen.getAllByText("Thesis").length).toBe(3);
    expect(document.body.innerHTML).toContain("width: 3px");
  });
});

describe("Master's Modules columns page (a TUM-only surface)", () => {
  function openColumns() {
    h.step = 5;
    h.moduleColumnsPage = true;
    mount();
  }

  it("floats the column picker on shadow instead of outlining it, under mist", () => {
    openColumns();
    const style = screen.getByText("Propulsion").closest("button").getAttribute("style");
    expect(style).toContain("var(--shadow-card)");
    expect(style).toContain("var(--r-card)");
    expect(style).not.toContain("1.5px solid");
  });

  it("outlines it and adds no elevation under the corporate variant", () => {
    h.variant = "flat";
    openColumns();
    const style = screen.getByText("Propulsion").closest("button").getAttribute("style");
    expect(style).toContain("1.5px solid");
    expect(style).not.toContain("var(--shadow-card)");
  });

  // The readout used to be the same muted grey whatever the column's state —
  // and it is the one place a student can see that a column is still short.
  it("colours an unmet column's EC readout under mist", () => {
    openColumns();
    const readout = screen.getByText("0.0 / 5+ EC");
    expect(readout.getAttribute("style")).toContain("color:");
    expect(readout.className).toContain("tum-num");
  });

  it("leaves that readout uncoloured and merely dimmed under the corporate variant", () => {
    h.variant = "flat";
    openColumns();
    const style = screen.getByText("0.0 / 5+ EC").getAttribute("style");
    expect(style).toContain("opacity: 0.8");
    expect(style).not.toContain("color:");
  });
});
