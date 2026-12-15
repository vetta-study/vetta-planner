// @vitest-environment jsdom
// featureFlags.resumeAtPlanner: a returning student whose saved plan already
// holds an elective is past the wizard, so the app sends them to the planner
// instead of to whichever step they happened to leave off at.
//
// This is NOT the landing CTA (src/App.resume.dom.test.jsx) — that one needs a
// click and keys off `aboutDone`. This path fires by itself on entry, and it
// deliberately does not use `aboutDone`: the reported TUM session had
// `aboutDone:false` with 20 electives saved, because walking back to "About
// You" without pressing Continue leaves the flag behind.
//
// App.jsx is one large component, so this mounts it with its heavy concerns
// stubbed at the hook seam and asserts only where it navigates.
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const COURSE = { code: "AE1", name: "Flight Dynamics", ec: 5, category: "elective", quarters: [1], tracks: ["T1"] };

const h = vi.hoisted(() => {
  // Named STORE, not KEY: gitleaks generic-api-key fires on `const KEY = "..."`.
  const STORE = "aePlanner.tudelft.v1";
  const entry = (code, compulsory) => ({
    course: { code, name: "Flight Dynamics", ec: 5, category: "elective", quarters: [1] },
    assignedQ: 1,
    displayType: compulsory ? "core" : "elective",
    compulsory,
  });
  const seed = (planA) => {
    localStorage.setItem(STORE, JSON.stringify({ step: 2, track: "T1", profile: "P1", aboutDone: false, planA }));
  };
  // Seeded HERE, not at module top level: `import App from "./App.jsx"` is
  // hoisted above any top-level statement, so a seed written there would land
  // after App.jsx has already taken its one localStorage snapshot.
  seed([entry("AE1", false)]);
  return { navStep: vi.fn(), step: 2, resumeAtPlanner: true, entryHadStep: false, entry, seed, STORE };
});

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: ({ fallback }) => ({
    step: h.step === undefined ? fallback : h.step,
    navStep: h.navStep,
    entryHadStep: h.entryHadStep,
  }),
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
    get _resumeAtPlanner() {
      return h.resumeAtPlanner;
    },
  };
});

import App from "./App.jsx";

function mount() {
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

beforeEach(() => {
  h.step = 2;
  h.resumeAtPlanner = true;
  h.entryHadStep = false;
  h.seed([h.entry("AE1", false)]);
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

describe("resumeAtPlanner", () => {
  it("sends a student whose saved plan holds an elective straight to the planner", () => {
    mount();
    expect(h.navStep).toHaveBeenCalledWith(3, { replace: true });
  });

  it("does nothing when the tenant has the flag off", () => {
    h.resumeAtPlanner = false;
    mount();
    expect(h.navStep).not.toHaveBeenCalledWith(3, { replace: true });
  });

  it("stays on the wizard when the saved plan is only pre-filled compulsory courses", async () => {
    // mkPlan() always seeds the compulsory rows, so plan length is not a
    // signal — only a real elective proves the wizard was finished. App.jsx
    // snapshots localStorage once at import, so a different saved plan needs a
    // fresh module; vi.mock registrations survive resetModules.
    h.seed([h.entry("AE1", true)]);
    vi.resetModules();
    const { default: FreshApp } = await import("./App.jsx");
    render(
      <MemoryRouter>
        <FreshApp />
      </MemoryRouter>
    );
    expect(h.navStep).not.toHaveBeenCalledWith(3, { replace: true });
  });

  it("leaves an explicit ?step= in the entry URL alone", () => {
    // A deep link, a Back/Forward walk, and the Home button all put ?step= in
    // the URL. Those are deliberate and must win over the resume jump.
    h.entryHadStep = true;
    mount();
    expect(h.navStep).not.toHaveBeenCalledWith(3, { replace: true });
  });

  it("does nothing when the student is already on the planner", () => {
    h.step = 3;
    mount();
    expect(h.navStep).not.toHaveBeenCalledWith(3, { replace: true });
  });

  it("does nothing on the columns page", () => {
    h.step = 5;
    mount();
    expect(h.navStep).not.toHaveBeenCalledWith(3, { replace: true });
  });

  it("is one-shot: a student who walks back to the wizard is not dragged forward again", () => {
    // Other mount effects navigate too, so count only this effect's own call.
    const jumps = () => h.navStep.mock.calls.filter((c) => c[0] === 3 && c[1]?.replace === true).length;
    const view = mount();
    expect(jumps()).toBe(1);
    h.step = 2;
    view.rerender(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    expect(jumps()).toBe(1);
  });
});
