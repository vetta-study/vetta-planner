// @vitest-environment jsdom
//
// /api/peer-stats is requested ONCE per tenant/track/profile, not once per
// visit to the planner — GitHub issue #124 W6.
//
// The effect has to keep `step` in its dependency list (the request cannot go
// out before the student has picked a track), but `step` also changes every
// time they walk back to "About You" and forward again. Before the ref, each of
// those round trips re-ran the same cohort aggregate: a GROUP BY over
// plan_courses joined to plans, per student, per navigation. At 300 students in
// October that is the difference between one query and dozens.
//
// Tested through the REAL App, like App.interestSearch.dom.test.jsx: the
// request lives in App.jsx's own effect, so a component-level test would pass
// whether or not the wiring exists at all. `useStepNav` is mocked with a
// MUTABLE step so navigation can be driven without the router, and the track
// and profile are chosen through the real step-1 pickers rather than seeded —
// the cache key is built from those two values, and seeding them would test the
// seed rather than the key.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./lib/api.js";

const h = vi.hoisted(() => {
  // App.jsx reads its persisted state once at module load, so this has to be
  // written before the import — a beforeEach would be far too late.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 1, track: "", profile: "" }));
  return { step: 1 };
});

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("./lib/api.js", () => ({
  api: {
    // The effect is gated on this; with a static build there is no endpoint to
    // ask and the whole feature is correctly inert.
    backendEnabled: true,
    lookupProfession: vi.fn(),
    getProfessionByCode: vi.fn(() => Promise.resolve(null)),
    logEvent: vi.fn(),
    fetchPeerStats: vi.fn(() => Promise.resolve({ courses: [] })),
  },
}));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: h.step, navStep: vi.fn() }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses([
      { code: "AE1", name: "Fatigue", ec: 5, category: "ppd", tracks: ["ASM", "FPP"], quarters: [1], tags: [] },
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
    aiNotice: "",
    aiError: "",
    refinePrompt: "",
    aiPromptVersion: 0,
    aiUsage: null,
    dismissedCodes: [],
    setAiSug: () => {},
    setAiR: () => {},
    setAiReasonings: () => {},
    setAiTargetQ: () => {},
    setAiRemoveSug: () => {},
    setAiMoveSug: () => {},
    setAiNotice: () => {},
    setAiError: () => {},
    setRefinePrompt: () => {},
    resetSuggestions: () => {},
    askAI: () => {},
    fetchColumnSuggestions: () => {},
    reconcileAfterAccept: () => {},
    dismissSuggestion: () => {},
  }),
}));

let rerenderApp;

const peerCalls = () => vi.mocked(api.fetchPeerStats).mock.calls;

async function mount() {
  const App = (await import("./App.jsx")).default;
  // A FRESH element every time: React bails out of reconciliation when the
  // element is referentially identical to the previous one, so re-rendering the
  // same `tree` constant would never re-read the mocked step and every
  // navigation in this file would silently be a no-op.
  const tree = () => (
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  const utils = render(tree());
  rerenderApp = () => utils.rerender(tree());
  await waitFor(() => expect(screen.getByText(/Select your Track/)).toBeTruthy());
}

// Flips the mocked step and lets the effects that the change schedules run.
async function goToStep(step) {
  h.step = step;
  await act(async () => {
    rerenderApp();
  });
}

async function pickTrack(label) {
  await goToStep(1);
  await act(async () => {
    fireEvent.click(screen.getByText(new RegExp(label)));
  });
}

// The profile buttons render twice (the narrow and wide layouts), so the first
// match is the one a student would actually hit.
async function pickProfile(label) {
  await act(async () => {
    fireEvent.click(screen.getAllByText(label)[0]);
  });
}

beforeEach(() => {
  h.step = 1;
  // afterEach resets the module registry, so App.jsx re-reads localStorage on
  // every mount — and App persists the track it was left on. Without this
  // re-seed each case would start from the previous case's track, and the
  // assertions about WHICH cohort was requested would be about the wrong one.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 1, track: "", profile: "" }));
  vi.clearAllMocks();
  vi.mocked(api.fetchPeerStats).mockResolvedValue({ courses: [] });
});

afterEach(() => {
  cleanup();
  vi.resetModules();
  rerenderApp = undefined;
});

describe("peer stats — one request per track/profile", () => {
  it("asks once when the student first reaches the planner with a track", async () => {
    await mount();
    await pickTrack("Aerospace Structures & Materials");
    expect(peerCalls()).toHaveLength(0); // still on step 1 — nothing to show yet

    await goToStep(3);
    expect(peerCalls()).toHaveLength(1);
    expect(peerCalls()[0]).toEqual(["tudelft", "ASM", ""]);
  });

  it("does not ask again on a re-render that changed neither track nor profile", async () => {
    await mount();
    await pickTrack("Aerospace Structures & Materials");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(1);

    for (let i = 0; i < 5; i++) {
      await act(async () => {
        rerenderApp();
      });
    }
    expect(peerCalls()).toHaveLength(1);
  });

  // The regression the ref exists for. `step` has to stay in the dependency
  // list, so without the cache every walk back to "About You" and forward again
  // re-ran the same cohort aggregate.
  it("does not ask again when the student leaves the planner and comes back", async () => {
    await mount();
    await pickTrack("Aerospace Structures & Materials");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(1);

    await goToStep(2);
    await goToStep(3);
    await goToStep(1);
    await goToStep(3);
    expect(peerCalls()).toHaveLength(1);
  });

  it("asks again when the student changes track", async () => {
    await mount();
    await pickTrack("Aerospace Structures & Materials");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(1);

    await pickTrack("Flight Performance & Propulsion");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(2);
    expect(peerCalls()[1][1]).toBe("FPP");
  });

  it("asks again when the student changes profile within the same track", async () => {
    await mount();
    await pickTrack("Aerospace Structures & Materials");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(1);

    await goToStep(1);
    await pickProfile("Design & Safety of Structures");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(2);
    // Same track, different cohort — which is the whole point of the profile
    // half of the key.
    expect(peerCalls()[1][1]).toBe("ASM");
    expect(peerCalls()[1][2]).not.toBe("");
  });

  // Not a cache of the DATA — a log of what has been REQUESTED. Going back to a
  // combination already asked for must not ask again.
  it("does not re-ask for a track/profile combination it has already fetched", async () => {
    await mount();
    await pickTrack("Aerospace Structures & Materials");
    await goToStep(3);
    await pickTrack("Flight Performance & Propulsion");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(2);

    // Clicking a track resets the profile, so this is exactly the ASM/"" pair
    // already fetched above.
    await pickTrack("Aerospace Structures & Materials");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(2);
  });

  // A transient 500 must not blank the badge for the rest of the session.
  it("retries a combination whose request failed", async () => {
    await mount();
    vi.mocked(api.fetchPeerStats).mockRejectedValueOnce(new Error("boom"));
    await pickTrack("Aerospace Structures & Materials");
    await goToStep(3);
    expect(peerCalls()).toHaveLength(1);

    await goToStep(1);
    await goToStep(3);
    expect(peerCalls()).toHaveLength(2);
  });
});
