// @vitest-environment jsdom
// The AI can now say "keep this course, just take it in another period". That
// advice is worthless unless the button actually re-places the course, and
// dangerous unless it refuses when the new period would break something.
//
// usePlanAI.dom.test.jsx already covers how a raw `move` from the model is
// resolved into a card (and how a period the course does not run in is thrown
// away before it ever reaches the UI). This file owns the other half: App.jsx's
// applyAiMove — the apply-guard, the plan write, and the card retiring once
// accepted. App.jsx is a large monolith, so the heavy hooks are mocked at their
// seam and the planner is entered directly with a plan seeded through
// localStorage (which App snapshots at module load, hence resetModules + a
// dynamic import).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTenantSlug } from "./lib/tenant.js";

const h = vi.hoisted(() => ({
  courses: [],
  aiMoveSug: [],
  setAiMoveSug: null,
  setAiNotice: null,
  reconcileAfterAccept: null,
}));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: () => {} }),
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
    aiSug: [],
    aiR: "",
    aiReasonings: {},
    aiTargetQ: {},
    aiProvenance: {},
    aiQuality: {},
    aiRemoveSug: [],
    aiMoveSug: h.aiMoveSug,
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
    setAiMoveSug: h.setAiMoveSug,
    setAiNotice: h.setAiNotice,
    setAiError: () => {},
    setRefinePrompt: () => {},
    askAI: () => {},
    fetchColumnSuggestions: () => {},
    reconcileAfterAccept: h.reconcileAfterAccept,
    dismissSuggestion: () => {},
  }),
}));

// A deliberately small rulesConfig so the overload threshold is a known number
// (12 EC) rather than whatever the default tenant ships. Everything else in
// tenantFlags stays real.
vi.mock("./lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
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

function course(code, name, quarters) {
  return {
    code,
    name,
    ec: 5,
    quarters,
    span: 1,
    type: "elective",
    category: "elective",
    prereqs: [],
    tracks: ["ASM"],
    profiles: ["MM"],
  };
}

// Every course here is a 5 EC elective offered in both Q1 and Q3, so nothing a
// test does can be blocked by a course simply not running in the target period.
const MOVABLE = course("AE1", "Fatigue of Structures", [1, 3]);
const OTHER = course("AE2", "Composite Design", [1, 3]);
const FILL1 = course("AE3", "Flight Dynamics", [1, 3]);
const FILL2 = course("AE4", "Wind Energy", [1, 3]);
const CATALOGUE = [MOVABLE, OTHER, FILL1, FILL2];

async function mountPlanner(moveSug, planEntries) {
  h.courses = CATALOGUE;
  h.aiMoveSug = moveSug;
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ step: 3, track: "ASM", profile: "MM", activePlan: "A", planA: planEntries, planB: [] })
  );
  vi.resetModules();
  const App = (await import("./App.jsx")).default;
  const r = render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  // Plan A's move cards render inside Browse (AiSuggestionsBlock) since the
  // "AI Recommendations" accordion was deleted on 2026-09-22 — which is also
  // where the real flow puts the student, because App.jsx opens Browse before
  // it fires an AI request. Without this the "Move" button is simply not in
  // the DOM and every assertion below would be about the wrong thing.
  fireEvent.click(screen.getByRole("button", { name: "Browse Electives" }));
  return r;
}

function savedPlanA() {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  return Object.fromEntries(saved.planA.map((p) => [p.course.code, p.assignedQ]));
}

beforeEach(() => {
  localStorage.clear();
  h.setAiMoveSug = vi.fn();
  h.setAiNotice = vi.fn();
  h.reconcileAfterAccept = vi.fn();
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

describe("App — accepting an AI move suggestion", () => {
  it("re-places the course, leaves the rest of the plan alone, and retires the card", async () => {
    await mountPlanner(
      [{ code: "AE1", from: 1, to: 3, reason: "Q1 is carrying everything" }],
      [
        { course: MOVABLE, assignedQ: 1 },
        { course: OTHER, assignedQ: 1 },
      ]
    );

    // The card has to say where the course is going, not just that it moves.
    expect(screen.getByText(/→/)).toBeTruthy();
    expect(screen.getByText(/Q1 is carrying everything/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Move" }));

    // The move is real: AE1 is now in Q3, and AE2 — which nobody asked to move
    // — is untouched in Q1.
    expect(savedPlanA()).toEqual({ AE1: 3, AE2: 1 });
    // ...and the card is retired so it cannot be applied twice.
    expect(h.setAiMoveSug).toHaveBeenCalled();
    expect(h.reconcileAfterAccept).toHaveBeenCalled();
  });

  it("refuses a move that would overload the destination period", async () => {
    // Q3 already holds 10 EC against a 12 EC ceiling. Dropping a third 5 EC
    // course in makes it 15 — a workload problem the student did not have a
    // second ago, so the guard must reject the card instead of trusting it.
    await mountPlanner(
      [{ code: "AE1", from: 1, to: 3, reason: "balance the year" }],
      [
        { course: MOVABLE, assignedQ: 1 },
        { course: FILL1, assignedQ: 3 },
        { course: FILL2, assignedQ: 3 },
      ]
    );

    fireEvent.click(screen.getByRole("button", { name: "Move" }));

    expect(savedPlanA()).toEqual({ AE1: 1, AE3: 3, AE4: 3 });
    expect(h.reconcileAfterAccept).not.toHaveBeenCalled();
    // The student is told why, rather than the button silently doing nothing.
    expect(h.setAiNotice).toHaveBeenCalledWith(expect.stringMatching(/no longer safe/i));
    // ...in the student's words, never as the raw finding id.
    expect(h.setAiNotice).toHaveBeenCalledWith(expect.stringMatching(/workload above the recommended maximum/));
    expect(h.setAiNotice).not.toHaveBeenCalledWith(expect.stringMatching(/workload_overload/));
  });
});
