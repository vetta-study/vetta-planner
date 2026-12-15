// @vitest-environment jsdom
// IDE pilot spec S3.3 / S3.4 (docs/plans/2026-09-23-ide-tenant.md): under the
// year layout an AI card's target is a PERIOD (6 = Y2 Q2) while its chips are
// calendar SLOTS. The right chip must light up, a re-picked chip must stay in
// the suggestion's year, and a move reads "Y2 Q2 → Y1 Q2". Real tenantFlags,
// hydrated with an inline IDE-shaped fixture (8 periods, 4 per year).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

import { AiSuggestionsProvider } from "../../hooks/AiSuggestionsContext.jsx";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { AiSuggestionsBlock } from "./AiSuggestionsBlock.jsx";

const ELECTIVE = {
  code: "IDEM9",
  name: "Elective",
  ec: 5,
  category: "elective",
  quarters: [1, 2],
  tags: [],
  type: "elective",
};

function makeAi(over = {}) {
  return {
    aiSug: [],
    aiR: "",
    aiReasonings: {},
    aiTargetQ: {},
    setAiTargetQ: () => {},
    aiProvenance: {},
    aiQuality: {},
    aiRemoveSug: [],
    aiMoveSug: [],
    loading: false,
    aiProgress: "",
    aiError: "",
    aiCallsLeft: 3,
    aiCourseStats: {},
    aiNotice: "",
    aiPromptVersion: null,
    refinePrompt: "",
    setRefinePrompt: () => {},
    askAI: () => {},
    dismissSuggestion: () => {},
    aiPanelOpen: false,
    setAiPanelOpen: () => {},
    clerkUser: { id: "u1" },
    aiUndoAvailable: false,
    undoLastAiChange: () => {},
    acceptSuggestion: () => {},
    acceptRemoval: () => {},
    applyAiMove: () => {},
    peerCourses: [],
    peerGroupLabel: "students like you",
    feedbackUrl: "",
    ...over,
  };
}

function renderBlock(ai, plan = []) {
  return render(
    <AiSuggestionsProvider value={ai}>
      <AiSuggestionsBlock courses={[ELECTIVE]} plan={plan} periodCount={8} offset={0} />
    </AiSuggestionsProvider>
  );
}

beforeEach(() => {
  hydrateTenantConfig({
    slug: "ide-fixture",
    rulesConfig: {
      quarterLabel: "Q",
      planStructure: { modes: ["fullTime"], baseCount: 8, customMin: 8, customMax: 8, periodsPerYear: 4 },
    },
    featureFlags: { multiSemester: true },
    displayConfig: {},
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("AI card chips under the year layout", () => {
  it("highlights the slot of a year-2 target period", () => {
    renderBlock(makeAi({ aiSug: [ELECTIVE], aiTargetQ: { IDEM9: 6 } }));
    expect(screen.getByRole("button", { name: "Will be added to Q2" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Will be added to Q1" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("re-picking a chip keeps the suggestion in its own year", () => {
    const setAiTargetQ = vi.fn();
    renderBlock(makeAi({ aiSug: [ELECTIVE], aiTargetQ: { IDEM9: 6 }, setAiTargetQ }));
    fireEvent.click(screen.getByRole("button", { name: "Will be added to Q1" }));
    const updater = setAiTargetQ.mock.calls.at(-1)[0];
    expect(updater({ IDEM9: 6 })).toEqual({ IDEM9: 5 });
  });

  it("a move names year and quarter on both sides", () => {
    const plan = [{ course: ELECTIVE, assignedQ: 6, compulsory: false }];
    renderBlock(makeAi({ aiMoveSug: [{ code: "IDEM9", from: 6, to: 2, reason: "" }] }), plan);
    expect(screen.getByText(/Y2 Q2 → Y1 Q2/)).toBeTruthy();
  });
});
