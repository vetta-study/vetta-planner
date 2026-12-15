// @vitest-environment jsdom
// AI suggestions inside Browse (docs/plans/2026-09-18-ai-in-browse.md).
//
// TU Delft students met two search surfaces stacked on the planner: the "AI
// Recommendations" accordion and, below it, Browse. 34 of 69 AI asks were blank
// clicks and 5 of 29 askers accepted anything, while Browse alone supplied the
// adds. With featureFlags.aiInBrowse on there is ONE surface: the accordion is
// gone and the AI lives in the filter bar and above the results.
//
// This is the App-level contract only — that the flag swaps one surface for the
// other and that accepting from Browse reports itself as such. The block's own
// rendering is covered in src/components/browse/AiSuggestionsBlock.dom.test.jsx.
// Heavy hooks are mocked at their seam, same convention as
// App.aiTrigger.dom.test.jsx / App.columns.dom.test.jsx.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTenantSlug } from "./lib/tenant.js";

const h = vi.hoisted(() => ({
  courses: [],
  askAI: null,
  trackEvent: null,
  aiInBrowse: true,
  aiSug: [],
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
    aiSug: h.aiSug,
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
    aiCourseStats: {},
    aiNotice: "",
    aiPromptVersion: 7,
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

// The flag is a live binding, so it is read through a getter and flipped per
// test — never copied into a module const, which is the whole reason App reads
// it at render time.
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

function openBrowse() {
  fireEvent.click(screen.getByRole("button", { name: "Browse Electives" }));
  return document.getElementById("browse-panel");
}

beforeEach(() => {
  localStorage.clear();
  h.courses = CATALOGUE;
  h.aiInBrowse = true;
  h.aiSug = [];
  h.trackEvent = vi.fn();
  h.askAI = vi.fn();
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

describe("aiInBrowse on — one search surface, not two", () => {
  it("drops the AI Recommendations accordion from the planner", async () => {
    await mountPlanner();
    expect(screen.queryByRole("button", { name: /AI suggestions/i })).toBeNull();
    expect(screen.queryByText("AI Recommendations")).toBeNull();
  });

  it("puts ✦ Suggest for me inside the Browse panel", async () => {
    await mountPlanner();
    const panel = openBrowse();
    expect(within(panel).getByRole("button", { name: /Suggest for me/ })).toBeTruthy();
  });

  it("sends the Browse search text as the prompt, tagged source=browse", async () => {
    await mountPlanner();
    const panel = openBrowse();
    fireEvent.change(within(panel).getByPlaceholderText("Search names, codes, tags, descriptions..."), {
      target: { value: "fatigue" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: /Suggest for me/ }));
    expect(h.askAI).toHaveBeenCalledTimes(1);
    expect(h.askAI.mock.calls[0][0]).toBe("fatigue");
    expect(h.askAI.mock.calls[0][7]).toBe("browse");
  });

  // With the accordion gone, Browse is the ONLY place a Plan A AI answer can
  // land. An ask fired from the checklist while Browse is shut would have spent
  // a monthly AI call on a blank screen — and the "nothing here needs a fix"
  // notice takes the same invisible path, which is why Browse opens before the
  // prompt is even built.
  it("opens Browse when an AI fix is asked for from the checklist", async () => {
    await mountPlanner();
    expect(document.getElementById("browse-panel")).toBeNull();

    const fix = screen.queryAllByRole("button", { name: /Ask AI to fix this/ });
    // The button only lights up when the live validation has an AI-fixable
    // finding; an empty plan under this tenant's rules does. If that ever stops
    // being true this test would pass vacuously, so assert it.
    expect(fix.length).toBeGreaterThan(0);
    fireEvent.click(fix[0]);

    expect(document.getElementById("browse-panel")).toBeTruthy();
    expect(h.askAI).toHaveBeenCalledTimes(1);
  });

  it("reports an accept from the suggestions block as source=browse", async () => {
    h.aiSug = [CATALOGUE[0]];
    await mountPlanner();
    openBrowse();
    const block = screen.getByTestId("ai-suggestions-block");
    fireEvent.click(within(block).getByRole("button", { name: /Add/ }));
    expect(h.trackEvent).toHaveBeenCalledWith(
      "ai_accepted",
      expect.objectContaining({ code: "AE1", from: "planA", source: "browse" })
    );
  });
});

// The accordion is not "the other mode" any more — AiSuggestionsPanel.jsx was
// deleted on 2026-09-22 and Browse is the only Plan A AI surface there is. A
// deletion nothing asserts is a deletion a later merge can quietly undo, so
// these two pin it in both flag states.
describe("the AI Recommendations accordion is gone for good", () => {
  it("renders no accordion on the planner, and the in-Browse block instead", async () => {
    h.aiSug = [CATALOGUE[0]];
    await mountPlanner();
    expect(screen.queryByRole("button", { name: /AI suggestions/i })).toBeNull();
    expect(screen.queryByText("AI Recommendations")).toBeNull();
    expect(screen.queryByRole("button", { name: "Suggest courses for me" })).toBeNull();
    // ...and the surface that replaced it is actually there.
    openBrowse();
    expect(screen.getByTestId("ai-suggestions-block")).toBeTruthy();
  });

  it("brings no accordion back when a tenant explicitly opts out of aiInBrowse", async () => {
    h.aiInBrowse = false;
    h.aiSug = [CATALOGUE[0]];
    await mountPlanner();
    expect(screen.queryByRole("button", { name: /AI suggestions/i })).toBeNull();
    expect(screen.queryByText("AI Recommendations")).toBeNull();
    // Opting out now means no Plan A AI surface at all, not the old one back.
    const panel = openBrowse();
    expect(within(panel).queryByRole("button", { name: /Suggest for me/ })).toBeNull();
    expect(screen.queryByTestId("ai-suggestions-block")).toBeNull();
  });
});
