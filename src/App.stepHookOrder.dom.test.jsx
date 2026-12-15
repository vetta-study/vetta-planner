// @vitest-environment jsdom
// Regression test for the 2026-07-24 production incident: React minified
// error #310 ("Rendered more hooks than during the previous render") firing
// for TUM-tenant students immediately after the landing-page CTA.
//
// Root cause (see src/App.jsx, around the `if(step===0)return(...)` guard):
// two `useMemo` hooks for the Master-module "Columns" page data
// (`_columnsRC`/`_colValidation`) were declared textually AFTER that early
// return. React calls fewer hooks while step===0 (the landing page) than it
// does on every subsequent render — the very first transition away from the
// landing page within a mounted session throws #310. This is a real React
// hook-count mismatch, not something a shallow/mocked render can fake, so
// this test mounts <App/> with a *stateful* useStepNav mock (a real
// `useState` under the hood) so the click genuinely re-renders the same
// component instance with a different `step`, the same way the browser
// does — and asserts that transition does not throw.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A real (not spied-only) stateful useStepNav: step genuinely changes via
// setState when navStep() is called, so clicking "Begin Planning" re-renders
// the SAME App fiber with a different step — exactly what reproduces (and,
// post-fix, disproves) a hook-count mismatch between renders.
vi.mock("./hooks/useStepNav.js", async () => {
  const { useState } = await import("react");
  return {
    useStepNav: ({ fallback }) => {
      const [step, setStep] = useState(fallback ?? 0);
      return { step, navStep: (n) => setStep(n) };
    },
  };
});

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: () => ({ catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "TUM" }),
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

// TUM: the landing-page CTA skips track selection and jumps straight from
// step 0 to step 2 (see src/App.jsx's step-0 CTA `onClick`), auto-populating
// the plan via mkPlan() in the same click that crosses the step===0 boundary
// — the exact click that triggered the production incident.
vi.mock("./lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, _isTUM: true, showTumRedirect: () => false };
});

import App from "./App.jsx";

beforeEach(() => {
  localStorage.clear();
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

describe("App — hook order across the step===0 landing-page transition (regression, 2026-07-24 incident)", () => {
  it("does not throw when a TUM session navigates from the landing page (step 0) into the planner", () => {
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    expect(screen.getByRole("button", { name: "Begin Planning" })).toBeTruthy();

    // This click flips `step` from 0 to 2 within the same mounted App
    // instance (TUM skips the track-picker step). Pre-fix, React threw
    // "Rendered more hooks than during the previous render" (#310) here
    // because two useMemo hooks were declared after the step===0 early
    // return. fireEvent wraps the update in act(), so a hook-order error
    // surfaces as a thrown exception from this call.
    expect(() => {
      fireEvent.click(screen.getByRole("button", { name: "Begin Planning" }));
    }).not.toThrow();
  });
});
