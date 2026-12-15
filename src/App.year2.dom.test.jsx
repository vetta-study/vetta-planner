// @vitest-environment jsdom
//
// Regression: clicking "Year 2" on a NON-TUM tenant crashed the whole planner
// with `ReferenceError: qN is not defined` ("Can't find variable: qN" in
// Safari), dropping the student on the ErrorBoundary's "Something went wrong."
// screen.
//
// App.jsx renders `qN[1]`, `qN[2]` and `qN[3]` as the quarter sublabels of the
// fixed Year-2 thesis picture, but `qN` was missing from its import list
// (src/App.jsx:17). Nothing caught it: the Year-2 body branches on `_isTUM`,
// and TUM takes the OTHER branch, which never touches `qN`. So the crash was
// reachable only on TU Delft — and TU Delft had no test that opened Year 2.
//
// Two guards, because the import is easy to lose again in a 2000-line file:
// this test (behaviour), and biome's `correctness/noUndeclaredVariables`, now
// "error" in biome.json (the whole class, statically, repo-wide).
//
// Mounted at the hook seam like App.columns.dom.test.jsx — this owns the
// Year-2 render, not the catalogue, sync, submissions or AI.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  // App.jsx reads its persisted state ONCE at module load (`_stored`,
  // src/App.jsx:87), so this has to be written before the import below — a
  // beforeEach would be far too late. Without a track and profile the planner
  // never renders: src/App.jsx:2001 short-circuits to "No track or profile
  // selected." and there is no Year tablist to click.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 3, track: "ASM", profile: "MM" }));
  return {
    isTUM: false,
    // Real default for the jsdom "/" URL is tudelft — kept as the default
    // here too so the pre-existing tests below (which never touch this) see
    // the same behaviour as before this flag became controllable.
    isTUDelft: true,
    courses: [{ code: "AE1", name: "Fatigue of Structures", ec: 5, category: "mastermodule", tracks: ["ASM"] }],
  };
});

vi.mock("./hooks/useStepNav.js", () => ({
  // 3 = the planner itself, the only step with a Year tablist.
  useStepNav: () => ({ step: 3, navStep: vi.fn() }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses(h.courses);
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

// `_isTUM` decides which Year-2 body renders, so it has to be controllable.
// Everything else in tenantFlags stays real — including `qN`, whose absence
// from App.jsx's imports is the whole point of this file.
vi.mock("./lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _isTUM() {
      return h.isTUM;
    },
    get _isTUDelft() {
      return h.isTUDelft;
    },
  };
});

import App from "./App.jsx";
import { qN } from "./lib/tenantFlags.js";

function renderPlanner() {
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

function openYear2() {
  renderPlanner();
  fireEvent.click(screen.getByRole("tab", { name: "Year 2" }));
}

beforeEach(() => {
  // Deliberately NOT localStorage.clear(): the track/profile seeded in the
  // hoisted block above was already consumed at module load, but App writes
  // back to the same key on mount and clearing mid-suite only adds noise.
  h.isTUM = false;
  h.isTUDelft = true;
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

describe("Year 2 on a non-TUM tenant", () => {
  it("renders the fixed thesis picture instead of crashing the planner", () => {
    openYear2();
    // The ErrorBoundary's copy — present only if the render threw.
    expect(screen.queryByText("Something went wrong.")).toBeNull();
    expect(screen.getByText("Thesis continues")).toBeTruthy();
    expect(screen.getByText("Thesis concludes")).toBeTruthy();
  });

  // The actual regression. Asserting the rendered strings COME FROM qN (rather
  // than hardcoding "Nov-Jan") keeps the test honest if the tenant's term
  // scheme is ever reconfigured through display_config.termScheme.labels.
  it("labels Q2/Q3/Q4 from qN, which App.jsx has to import", () => {
    openYear2();
    for (const label of [qN[1], qN[2], qN[3]]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
  });

  it("still renders TUM's own Year 2, which takes the other branch", () => {
    h.isTUM = true;
    openYear2();
    expect(screen.queryByText("Something went wrong.")).toBeNull();
    expect(screen.getByText("WS Year 2")).toBeTruthy();
    expect(screen.getByText("SS Year 2")).toBeTruthy();
  });

  // Stage 0b (docs/plans/2026-09-22-w12-browse-keeps-grid.md §2). TUM's Year-2
  // columns were the only two in the app rendered WITHOUT `className="q-card"`,
  // so index.html:171 — `@media(max-width:700px){.q-card{padding:10px!important}}`
  // — never reached them. Every other column tightened on a phone; these two
  // kept 14px. Phone-only, TUM-only, and visible.
  it("gives TUM's two Year-2 columns the q-card class the phone padding rule keys on", () => {
    h.isTUM = true;
    const { container } = renderPlanner();
    fireEvent.click(screen.getByRole("tab", { name: "Year 2" }));
    expect(container.querySelectorAll(".grid2 .q-card")).toHaveLength(2);
  });

  it("gives TU Delft's Year-2 thesis columns the same class", () => {
    const { container } = renderPlanner();
    fireEvent.click(screen.getByRole("tab", { name: "Year 2" }));
    // Three thesis columns plus the Y2Q1Selector, which renders its own shell.
    expect(container.querySelectorAll(".grid4 .q-card").length).toBeGreaterThanOrEqual(3);
  });
});

// stats5 sidebar (planner Year 1 view): two tiles for everyone now — Total EC
// against the rulesConfig degree target, plus PPD EC only where the PPD
// concept exists (TU Delft). Compulsory/Electives/Conflicts tiles are gone.
describe("stats5 sidebar — two-tile total, monochrome", () => {
  // Scoped to the rail: the phone progress bar renders the same "Total EC"
  // figure (CSS shows one or the other, jsdom renders both).
  function openYear1() {
    const { container } = render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    return within(container.querySelector(".validation-sidebar"));
  }

  it("TU Delft: shows Total EC and PPD EC, nothing else, and counts the whole degree incl. the fixed Year 2", () => {
    h.isTUM = false;
    h.isTUDelft = true;
    const screen = openYear1();
    expect(screen.getByText("Total EC")).toBeTruthy();
    // Empty plan: 0 EC planned + the fixed 60 EC Year 2 = 60 / (60 + 60).
    expect(screen.getByText("60.0 / 120")).toBeTruthy();
    expect(screen.getByText("PPD EC")).toBeTruthy();
    expect(screen.queryByText("Compulsory")).toBeNull();
    expect(screen.queryByText("Electives")).toBeNull();
    expect(screen.queryByText("Conflicts")).toBeNull();
  });

  it("TUM: shows only Total EC (no PPD concept), nothing else, in a single centred column", () => {
    h.isTUM = true;
    h.isTUDelft = false;
    const screen = openYear1();
    const totalTile = screen.getByText("Total EC");
    expect(totalTile).toBeTruthy();
    const statsEl = totalTile.closest(".stats5");
    expect(statsEl).toBeTruthy();
    expect(statsEl.style.gridTemplateColumns).toBe("repeat(1,1fr)");
    expect(screen.queryByText("PPD EC")).toBeNull();
    expect(screen.queryByText("Compulsory")).toBeNull();
    expect(screen.queryByText("Electives")).toBeNull();
    expect(screen.queryByText("Conflicts")).toBeNull();
  });
});

// Phone pass (docs/plans/2026-10-11-mobile-ux.md). Under 1024px the rail
// stacks below the grid and the whole Browse list; on a phone the bar pinned to
// the bottom carries the same Total-EC figure and opens the same checklist in a
// bottom sheet.
describe("phone progress bar", () => {
  it("shows the rail's Total-EC figure, not a second computation", () => {
    h.isTUM = false;
    h.isTUDelft = true;
    const { container } = renderPlanner();
    const bar = container.querySelector(".phone-progress");
    expect(bar).toBeTruthy();
    expect(within(bar).getByText("60.0 / 120")).toBeTruthy();
    const rail = within(container.querySelector(".validation-sidebar"));
    expect(rail.getByText("60.0 / 120")).toBeTruthy();
  });

  it("opens the requirements checklist in a dialog, and closes it again", () => {
    const { container } = renderPlanner();
    expect(screen.queryByRole("dialog", { name: "Requirements" })).toBeNull();
    fireEvent.click(within(container.querySelector(".phone-progress")).getByRole("button", { name: /^Requirements/ }));
    const sheet = screen.getByRole("dialog", { name: "Requirements" });
    // The same PlanChecklist the rail renders: its Total EC row is in the sheet.
    expect(within(sheet).getAllByText(/Total EC/).length).toBeGreaterThan(0);
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Requirements" })).toBeNull();
  });

  it("leaves exactly one main landmark on the planner", () => {
    const { container } = renderPlanner();
    expect(container.querySelectorAll("main")).toHaveLength(1);
  });
});
