// @vitest-environment jsdom
//
// "Start over" on the landing step (src/components/steps/LandingStep.jsx →
// App.jsx handleClearPlan). Production QA 2026-10-04: one TUM account had 33
// plan rows, and Start over deleted only the one the client held an id for,
// so the next load's hydration (listPlans → newest) brought an older one
// straight back. Start over now asks the server to erase every plan this user
// has in the tenant (DELETE /api/plans?all=1).
//
// Harness copied from App.saveState.dom.test.jsx (same api/catalogue/hook
// mocks, real Clerk poll with real timers), on the landing step instead of
// the planner.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // App.jsx snapshots persisted state at module load; Start over only renders
  // when planA is non-empty.
  localStorage.setItem(
    "aePlanner.tudelft.v1",
    JSON.stringify({
      step: 0,
      track: "ASM",
      profile: "MM",
      planA: [
        {
          course: { code: "AE1", name: "Fatigue", ec: 5, category: "ppd", tracks: ["ASM"], quarters: [1], tags: [] },
          assignedQ: 1,
          displayType: "ppd",
        },
      ],
    })
  );
});

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("./lib/api.js", () => ({
  api: {
    backendEnabled: true,
    getPlan: vi.fn(() => Promise.resolve(null)),
    listPlans: vi.fn(() => Promise.resolve({ plans: [] })),
    deletePlan: vi.fn(() => Promise.resolve()),
    deleteAllPlans: vi.fn(() => Promise.resolve({ deleted: 3, emptied: 0 })),
    markRead: vi.fn(),
    lookupProfession: vi.fn(),
    getProfessionByCode: vi.fn(() => Promise.resolve(null)),
    fetchPeerStats: vi.fn(() => Promise.resolve({ courses: [] })),
    upsertPlan: vi.fn(async () => ({ plan: { id: 999 } })),
  },
}));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 0, navStep: vi.fn() }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses([{ code: "AE1", name: "Fatigue", ec: 5, category: "ppd", tracks: ["ASM"], quarters: [1], tags: [] }]);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "Test Uni" };
  },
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
    // handleClearPlan resets these too; the saveState harness never clears.
    setAiProvenance: () => {},
    setAiQuality: () => {},
    setAiMoveSug: () => {},
    setAiError: () => {},
    setRefinePrompt: () => {},
    askAI: vi.fn(),
    fetchColumnSuggestions: vi.fn(),
    reconcileAfterAccept: () => {},
    dismissSuggestion: () => {},
  }),
}));

import App from "./App.jsx";
import { api } from "./lib/api.js";
import { HTTPError } from "./lib/apiFetch.js";

beforeEach(() => {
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

describe("stale client", () => {
  // api/plans.js answers an id-less save that would wipe an existing plan
  // with 409 stale_client. The app must re-hydrate (adopt the server plan),
  // not toast and not retry.
  it("re-runs sign-in hydration when the server answers 409 stale_client", async () => {
    api.upsertPlan.mockRejectedValueOnce(new HTTPError("stale_client", 409));
    window.Clerk = { loaded: true, user: { id: "user_1" } };
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    await waitFor(() => expect(api.upsertPlan).toHaveBeenCalled(), { timeout: 4000 });
    await waitFor(() => expect(api.listPlans).toHaveBeenCalledTimes(2), { timeout: 4000 });
    expect(screen.queryByText(/Could not save your plan/)).toBeNull();
  });
});

describe("Start over", () => {
  it("erases every server plan for this user in the tenant, not just the one the client holds", async () => {
    window.Clerk = { loaded: true, user: { id: "user_1" } };
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    // Sign-in arrives through App's 500ms Clerk poll; hydration then runs.
    await waitFor(() => expect(api.listPlans).toHaveBeenCalled(), { timeout: 4000 });

    fireEvent.click(screen.getByRole("button", { name: /Start over/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Yes, clear plan" }));

    await waitFor(() => expect(api.deleteAllPlans).toHaveBeenCalledWith("tudelft"), { timeout: 4000 });
    expect(api.deletePlan).not.toHaveBeenCalled();
  });
});
