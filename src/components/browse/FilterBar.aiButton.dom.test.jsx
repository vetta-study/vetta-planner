// @vitest-environment jsdom
//
// The "✦ Suggest for me" button in the Browse filter bar
// (docs/plans/2026-09-18-ai-in-browse.md §2). Two things are pinned here: the
// button does not exist at all while `aiInBrowse` is off, and the text the
// student has typed into the search box is what reaches askAI — the search
// field IS the prompt, which is why the old panel's separate refine input is
// gone.
//
// `_aiInBrowse` is a live binding on tenantFlags.js, so it is mocked with a
// getter and flipped per test, the same way the smoothing flags are.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ aiInBrowse: false }));

vi.mock("../../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _aiInBrowse() {
      return h.aiInBrowse;
    },
  };
});

import { AiSuggestionsProvider } from "../../hooks/AiSuggestionsContext.jsx";
import { FilterBar } from "./FilterBar.jsx";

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
    aiCallsLeft: 5,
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

function renderBar({ ai = makeAi(), ...props } = {}) {
  render(
    <AiSuggestionsProvider value={ai}>
      <FilterBar
        search=""
        setSearch={() => {}}
        _isTUDelft={true}
        _isTUM={false}
        filterPPD={false}
        setFilterPPD={() => {}}
        filterME={false}
        setFilterME={() => {}}
        filterProfile={true}
        onFilterProfileToggle={() => {}}
        filterAerospace={false}
        setFilterAerospace={() => {}}
        filtersOpen={false}
        setFiltersOpen={() => {}}
        activeHiddenFilterCount={0}
        hasAnyActiveFilter={false}
        resetAllFilters={() => {}}
        fQ={0}
        setFQ={() => {}}
        categoryOptions={[]}
        fCat=""
        setFCat={() => {}}
        _columns={[]}
        fCol=""
        setFCol={() => {}}
        ecOptions={[0]}
        fEC={0}
        setFEC={() => {}}
        fAssess=""
        setFAssess={() => {}}
        planConstraints={null}
        markFilter={() => {}}
        {...props}
      />
    </AiSuggestionsProvider>
  );
}

const btn = () => screen.queryByRole("button", { name: /Suggest for me/ });

afterEach(() => {
  cleanup();
  h.aiInBrowse = false;
});

describe("FilterBar — ✦ Suggest for me", () => {
  it("is absent while the tenant flag is off", () => {
    renderBar();
    expect(btn()).toBeNull();
  });

  it("renders once the tenant opts in", () => {
    h.aiInBrowse = true;
    renderBar();
    expect(btn()).toBeTruthy();
  });

  it("passes the current search text to askAI, tagged as the browse surface", () => {
    h.aiInBrowse = true;
    const askAI = vi.fn();
    renderBar({ ai: makeAi({ askAI }), search: "wind" });
    fireEvent.click(btn());
    expect(askAI).toHaveBeenCalledTimes(1);
    expect(askAI.mock.calls[0][0]).toBe("wind");
    expect(askAI.mock.calls[0][1]).toBe(false);
    // 8th argument: the analytics source on ai_suggested.
    expect(askAI.mock.calls[0][7]).toBe("browse");
  });

  it("is disabled at quota zero and says why", () => {
    h.aiInBrowse = true;
    const askAI = vi.fn();
    renderBar({ ai: makeAi({ askAI, aiCallsLeft: 0 }) });
    expect(btn().disabled).toBe(true);
    expect(btn().getAttribute("title")).toBe("Out of AI suggestions this month");
    fireEvent.click(btn());
    expect(askAI).not.toHaveBeenCalled();
  });

  it("is disabled while a request is in flight", () => {
    h.aiInBrowse = true;
    renderBar({ ai: makeAi({ loading: true }) });
    expect(btn().disabled).toBe(true);
  });
});
