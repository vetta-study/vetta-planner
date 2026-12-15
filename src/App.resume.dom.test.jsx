// @vitest-environment jsdom
// The landing CTA ("Resume Planning") used to restart the wizard from the top
// for a returning student: track selection, then About You, then the planner —
// even when every one of those answers was already saved. This pins the resume
// routing instead: skip each step the student already finished.
//
// The signal for "About You is done" is a persisted `aboutDone` flag, set by
// that step's single exit (Continue). W7 removed the redundant "Skip AI
// suggestions" button — it was behaviourally identical. The saved
// `step` cannot serve: it is written on every render, so by the time the
// student is looking at the landing page it is 0 again.
//
// App.jsx is one large component, so this mounts it with its heavy concerns
// stubbed at the hook seam and asserts only which step the CTA navigates to.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const COURSE = { code: "AE1", name: "Flight Dynamics", ec: 5, category: "elective", quarters: [1], tracks: ["T1"] };

// Seeded BEFORE App.jsx is imported: the module reads localStorage once at
// import time into `_stored`, which is what every _g() default reads.
const h = vi.hoisted(() => {
  // Named STORE, not KEY: gitleaks generic-api-key fires on `const KEY = "..."`.
  const STORE = "aePlanner.tudelft.v1";
  const seed = (extra) => {
    localStorage.setItem(
      STORE,
      JSON.stringify(
        Object.assign(
          {
            step: 0,
            track: "T1",
            profile: "P1",
            planA: [
              {
                course: { code: "AE1", name: "Flight Dynamics", ec: 5, category: "elective", quarters: [1] },
                assignedQ: 1,
                displayType: "elective",
                compulsory: false,
              },
            ],
          },
          extra
        )
      )
    );
  };
  // Seeded HERE, not at module top level: `import App from "./App.jsx"` is
  // hoisted above any top-level statement, so a seed written there would land
  // after App.jsx has already taken its one localStorage snapshot.
  seed({});
  return { navStep: vi.fn(), step: 0, isTUM: false, isTUDelft: false, seed, STORE };
});

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: ({ fallback }) => ({ step: h.step === undefined ? fallback : h.step, navStep: h.navStep }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses, applyTracks }) => {
    applyCourses([COURSE]);
    applyTracks({ T1: { name: "Track One", profiles: { P1: "Profile One" } } });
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
    get _isTUM() {
      return h.isTUM;
    },
    get _isTUDelft() {
      return h.isTUDelft;
    },
  };
});

import App from "./App.jsx";

function mount() {
  const view = render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  h.navStep.mockClear(); // mount effects navigate on their own
  return view;
}

function clickCta() {
  fireEvent.click(screen.getByRole("button", { name: /Resume Planning|Begin Planning/ }));
}

beforeEach(() => {
  h.step = 0;
  h.isTUM = false;
  h.isTUDelft = false;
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

describe("landing CTA — resume routing", () => {
  it("sends a returning student with a track and profile straight to About You", () => {
    mount();
    expect(screen.getByRole("button", { name: /Resume Planning/ })).toBeTruthy();
    clickCta();
    expect(h.navStep).toHaveBeenCalledWith(2);
  });

  it("sends a student who already skipped About You straight to the planner grid", () => {
    // One App instance, walked About You (2) -> landing (0): `aboutDone` is
    // component state, so the flag has to be set by the real button for the
    // landing CTA to see it.
    h.step = 2;
    const view = mount();
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/ }));
    expect(h.navStep).toHaveBeenCalledWith(3);
    h.step = 0;
    view.rerender(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    h.navStep.mockClear();
    clickCta();
    expect(h.navStep).toHaveBeenCalledWith(3);
  });

  it("sends a student who filled About You in straight to the planner grid", () => {
    h.step = 2;
    const view = mount();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(h.navStep).toHaveBeenCalledWith(3);
    h.step = 0;
    view.rerender(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    h.navStep.mockClear();
    clickCta();
    expect(h.navStep).toHaveBeenCalledWith(3);
  });

  it("persists the About You completion so the next visit resumes at the grid", () => {
    h.step = 2;
    mount();
    fireEvent.click(screen.getByRole("button", { name: /^Continue$/ }));
    expect(JSON.parse(localStorage.getItem(h.STORE)).aboutDone).toBe(true);
  });
});
