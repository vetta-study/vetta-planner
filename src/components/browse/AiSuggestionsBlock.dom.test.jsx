// @vitest-environment jsdom
//
// "✦ Suggested for you" inside Browse (docs/plans/2026-09-18-ai-in-browse.md §2).
//
// The behaviour worth pinning is that the block is INVISIBLE until the student
// asks — an untouched Browse panel must look exactly as it does today — and
// that Add on a suggestion card is the accept path, tagged `browse` so the
// accept rate can be read per surface.
//
// `_aiInBrowse` is a live binding, so it is mocked with a getter and flipped
// per test, the same way the smoothing flags are.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ aiInBrowse: true }));

vi.mock("../../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _aiInBrowse() {
      return h.aiInBrowse;
    },
  };
});

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

import { AiSuggestionsProvider } from "../../hooks/AiSuggestionsContext.jsx";
import { storage } from "../../lib/storage.js";
import { trackEvent } from "../../lib/track.js";
import { BrowseElectives } from "../BrowseElectives.jsx";
import { AiSuggestionsBlock } from "./AiSuggestionsBlock.jsx";

const COURSES = [
  { code: "AE1000", name: "Aerodynamics", ec: 5, category: "ppd", quarters: [1, 2], tags: [], type: "elective" },
  { code: "AE2000", name: "Structures", ec: 4, category: "me", quarters: [1], tags: [], type: "elective" },
];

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

function renderBlock(ai, props = {}) {
  return render(
    <AiSuggestionsProvider value={ai}>
      <AiSuggestionsBlock courses={COURSES} plan={[]} periodCount={4} offset={0} {...props} />
    </AiSuggestionsProvider>
  );
}

const block = () => screen.queryByTestId("ai-suggestions-block");

afterEach(() => {
  cleanup();
  h.aiInBrowse = true;
  // The collapse preference is per browser, so it would otherwise leak from
  // one test into the next.
  localStorage.clear();
  vi.clearAllMocks();
});

describe("AiSuggestionsBlock — when it exists at all", () => {
  it("renders nothing before the student has asked", () => {
    renderBlock(makeAi());
    expect(block()).toBeNull();
  });

  it("appears while a request is in flight, with a live region", () => {
    renderBlock(makeAi({ loading: true, aiProgress: "Reading your plan…" }));
    expect(block()).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Reading your plan…");
  });

  it("is absent from the Plan B panel even with the flag on", () => {
    render(
      <AiSuggestionsProvider value={makeAi({ aiSug: [COURSES[0]] })}>
        <BrowseElectives
          courses={COURSES}
          plan={[]}
          filterProfile={false}
          onFilterProfileToggle={() => {}}
          track=""
          profile=""
          _isTUDelft={true}
          _isTUM={false}
          onAdd={() => {}}
          panel="b"
        />
      </AiSuggestionsProvider>
    );
    expect(block()).toBeNull();
    // …and neither is the ✦ button. Plan B's Browse panel is the same component
    // and the same FilterBar; an ask fired from there would have written Plan A.
    expect(screen.queryByRole("button", { name: /Suggest for me/ })).toBeNull();
  });

  it("is present in the Plan A panel with the flag on", () => {
    render(
      <AiSuggestionsProvider value={makeAi({ aiSug: [COURSES[0]] })}>
        <BrowseElectives
          courses={COURSES}
          plan={[]}
          filterProfile={false}
          onFilterProfileToggle={() => {}}
          track=""
          profile=""
          _isTUDelft={true}
          _isTUM={false}
          onAdd={() => {}}
        />
      </AiSuggestionsProvider>
    );
    expect(block()).toBeTruthy();
    expect(screen.getByRole("button", { name: /Suggest for me/ })).toBeTruthy();
  });

  it("stays out of the Plan A panel when the tenant flag is off", () => {
    h.aiInBrowse = false;
    render(
      <AiSuggestionsProvider value={makeAi({ aiSug: [COURSES[0]] })}>
        <BrowseElectives
          courses={COURSES}
          plan={[]}
          filterProfile={false}
          onFilterProfileToggle={() => {}}
          track=""
          profile=""
          _isTUDelft={true}
          _isTUM={false}
          onAdd={() => {}}
        />
      </AiSuggestionsProvider>
    );
    expect(block()).toBeNull();
  });
});

describe("AiSuggestionsBlock — suggestion cards", () => {
  it("renders one card per suggestion and accepts through the normal Add button", () => {
    const acceptSuggestion = vi.fn();
    renderBlock(makeAi({ aiSug: [COURSES[0]], acceptSuggestion }));
    const b = block();
    expect(within(b).getByText("Aerodynamics")).toBeTruthy();
    fireEvent.click(within(b).getByRole("button", { name: /Add/ }));
    expect(acceptSuggestion).toHaveBeenCalledTimes(1);
    expect(acceptSuggestion.mock.calls[0][0].code).toBe("AE1000");
    expect(acceptSuggestion.mock.calls[0][1]).toBe("browse");
  });

  it("keeps the per-card 'not interested' escape hatch", () => {
    const dismissSuggestion = vi.fn();
    renderBlock(makeAi({ aiSug: [COURSES[0]], dismissSuggestion }));
    fireEvent.click(screen.getByRole("button", { name: /Not interested/ }));
    // The surface is passed through so ai_dismissed carries the same
    // "browse" | "panel" breakdown ai_accepted and ai_suggested already do —
    // without it, a ✕ here and one in the accordion are indistinguishable.
    expect(dismissSuggestion).toHaveBeenCalledWith("AE1000", "browse");
  });

  it("shows the AI's reason for a course that is not in the plan yet", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiReasonings: { AE1000: "pairs with your Q1 course" } }));
    expect(within(block()).getByText("pairs with your Q1 course")).toBeTruthy();
  });
});

describe("AiSuggestionsBlock — header row, narrative, remove/move", () => {
  it("shows the quota badge and the undo action", () => {
    const undoLastAiChange = vi.fn();
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiCallsLeft: 3, aiUndoAvailable: true, undoLastAiChange }));
    const b = block();
    expect(within(b).getByText(/3 of \d+ left/)).toBeTruthy();
    fireEvent.click(within(b).getByRole("button", { name: "Undo last AI change" }));
    expect(undoLastAiChange).toHaveBeenCalledTimes(1);
  });

  it("surfaces an error as an alert", () => {
    renderBlock(makeAi({ aiError: "The AI is busy. Try again." }));
    expect(screen.getByRole("alert").textContent).toBe("The AI is busy. Try again.");
  });

  it("collapses the narrative to one line until Show more is pressed", () => {
    renderBlock(makeAi({ aiR: "A long explanation of why these courses fit your plan." }));
    const more = screen.getByRole("button", { name: "Show more" });
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
  });

  it("renders a compact remove row that calls acceptRemoval, tagged browse", () => {
    const acceptRemoval = vi.fn();
    renderBlock(makeAi({ aiRemoveSug: [{ code: "AE2000", reason: "Q1 is overloaded" }], acceptRemoval }), {
      plan: [{ course: COURSES[1], assignedQ: 1 }],
    });
    const b = block();
    expect(within(b).getByText(/AE2000 · Structures · Q1 is overloaded/)).toBeTruthy();
    fireEvent.click(within(b).getByRole("button", { name: "Remove" }));
    expect(acceptRemoval).toHaveBeenCalledTimes(1);
    expect(acceptRemoval.mock.calls[0][0].course.code).toBe("AE2000");
    expect(acceptRemoval.mock.calls[0][1]).toBe("browse");
  });

  // Removals become swaps: a removal paired with an add reads as one swap and
  // is accepted with one button; the add is not offered again as its own card.
  it("renders a paired removal as one swap row and hides the add's own card", () => {
    const acceptRemoval = vi.fn();
    renderBlock(
      makeAi({
        aiSug: [COURSES[0]],
        aiTargetQ: { AE1000: 2 },
        aiRemoveSug: [{ code: "AE2000", reason: "Q1 is overloaded", swapFor: "AE1000" }],
        acceptRemoval,
      }),
      { plan: [{ course: COURSES[1], assignedQ: 1 }] }
    );
    const b = block();
    const row = within(b).getByTestId("ai-swap-AE2000");
    // Both sides' EC and where the add lands, so the trade can be judged.
    expect(row.textContent).toContain(
      "Swap AE2000 · Structures (4 EC) for AE1000 · Aerodynamics (5 EC, Q2) · Q1 is overloaded"
    );
    expect(within(b).queryByRole("button", { name: "Remove" })).toBeNull();
    // AE1000 appears only inside the swap row, never as a separate add card.
    expect(within(b).getAllByText(/AE1000/)).toHaveLength(1);
    fireEvent.click(within(row).getByRole("button", { name: "Swap" }));
    expect(acceptRemoval).toHaveBeenCalledTimes(1);
    expect(acceptRemoval.mock.calls[0][0].course.code).toBe("AE2000");
    expect(acceptRemoval.mock.calls[0][1]).toBe("browse");
  });

  it("never renders a swap for a compulsory entry (the hook would not apply one)", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiRemoveSug: [{ code: "AE2000", reason: "", swapFor: "AE1000" }] }), {
      plan: [{ course: COURSES[1], assignedQ: 1, compulsory: true }],
    });
    expect(within(block()).queryByTestId("ai-swap-AE2000")).toBeNull();
  });

  it("falls back to a plain remove row once the swap's add is no longer pending", () => {
    renderBlock(makeAi({ aiSug: [], aiRemoveSug: [{ code: "AE2000", reason: "", swapFor: "AE1000" }] }), {
      plan: [{ course: COURSES[1], assignedQ: 1 }],
    });
    expect(within(block()).getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(within(block()).queryByTestId("ai-swap-AE2000")).toBeNull();
  });

  it("renders a compact move row that calls applyAiMove", () => {
    const applyAiMove = vi.fn();
    renderBlock(makeAi({ aiMoveSug: [{ code: "AE2000", from: 1, to: 3, reason: "" }], applyAiMove }), {
      plan: [{ course: COURSES[1], assignedQ: 1 }],
    });
    fireEvent.click(within(block()).getByRole("button", { name: "Move" }));
    expect(applyAiMove).toHaveBeenCalledWith("AE2000", 3, "A");
  });

  it("skips a remove/move row whose course has already left the plan", () => {
    renderBlock(
      makeAi({
        aiSug: [COURSES[0]],
        aiRemoveSug: [{ code: "AE2000", reason: "" }],
        aiMoveSug: [{ code: "AE2000", from: 1, to: 3, reason: "" }],
      })
    );
    const b = block();
    expect(within(b).queryByRole("button", { name: "Remove" })).toBeNull();
    expect(within(b).queryByRole("button", { name: "Move" })).toBeNull();
  });
});

// The collapse toggle (NEXT-STEPS 2026-09-18 queue item 1). A student who does
// not want AI help must be able to compress the block instead of scrolling past
// it, and that choice has to survive a re-render — but a fresh ✦ answer must
// still bring the block back, or the button in the FilterBar looks broken.
describe("AiSuggestionsBlock — collapse toggle", () => {
  it("hides the cards but keeps the header, and flips the toggle text", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    const b = block();
    expect(within(b).getByText("Aerodynamics")).toBeTruthy();

    fireEvent.click(within(b).getByRole("button", { name: "Hide suggestions" }));

    expect(block()).toBeTruthy();
    expect(within(block()).getByText(/AI suggestions for you/)).toBeTruthy();
    expect(within(block()).queryByText("Aerodynamics")).toBeNull();
    expect(within(block()).getByRole("button", { name: "Show suggestions" })).toBeTruthy();
  });

  it("expands again on a second press", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    fireEvent.click(screen.getByRole("button", { name: "Hide suggestions" }));
    fireEvent.click(screen.getByRole("button", { name: "Show suggestions" }));
    expect(within(block()).getByText("Aerodynamics")).toBeTruthy();
  });

  it("emits ai_block_collapsed / ai_block_expanded tagged browse", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    fireEvent.click(screen.getByRole("button", { name: "Hide suggestions" }));
    expect(trackEvent).toHaveBeenCalledWith("ai_block_collapsed", { source: "browse", trigger: "user" });
    fireEvent.click(screen.getByRole("button", { name: "Show suggestions" }));
    expect(trackEvent).toHaveBeenCalledWith("ai_block_expanded", { source: "browse", trigger: "user" });
  });

  it("survives a re-render — the collapsed state is per viewer, not per mount", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    fireEvent.click(screen.getByRole("button", { name: "Hide suggestions" }));
    cleanup();

    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    expect(within(block()).queryByText("Aerodynamics")).toBeNull();
    expect(within(block()).getByRole("button", { name: "Show suggestions" })).toBeTruthy();
  });

  it("re-expands when a new ✦ answer lands, and says the re-open was automatic", () => {
    const { rerender } = renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    fireEvent.click(screen.getByRole("button", { name: "Hide suggestions" }));
    expect(within(block()).queryByText("Aerodynamics")).toBeNull();

    // The ✦ button fires askAI: loading goes true, then the answer lands.
    rerender(
      <AiSuggestionsProvider value={makeAi({ loading: true })}>
        <AiSuggestionsBlock courses={COURSES} plan={[]} periodCount={4} offset={0} />
      </AiSuggestionsProvider>
    );
    // Still collapsed while the request is in flight — a student who collapsed
    // mid-request asked for a quiet panel, not for a progress line.
    expect(within(block()).queryByRole("status")).toBeNull();

    rerender(
      <AiSuggestionsProvider value={makeAi({ aiSug: [COURSES[1]] })}>
        <AiSuggestionsBlock courses={COURSES} plan={[]} periodCount={4} offset={0} />
      </AiSuggestionsProvider>
    );
    expect(within(block()).getByText("Structures")).toBeTruthy();
    expect(trackEvent).toHaveBeenCalledWith("ai_block_expanded", { source: "browse", trigger: "answer" });
  });
});

// ── W8: inline, not in a tinted box ───────────────────────────────────────────
// The form is the finding, not the wording: a brand-tinted dashed card at the
// top of the results is read as an ad and skipped whatever is written in it
// (~0.8% of fixations for ~25% of the area). These pin the three things that
// stop it being a box — no tinted surface, ordinary cards carrying a neutral
// provenance pill, and a rationale short enough to actually be read.
describe("AiSuggestionsBlock — W8 inline treatment", () => {
  it("paints no tint, no dashed outline and no card padding on the container", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    const s = block().style;
    expect(s.background).toBe("");
    expect(s.backgroundColor).toBe("");
    expect(s.border).toBe("");
    expect(s.padding).toBe("");
    // The brand tint token itself must not survive anywhere on the container.
    expect(block().getAttribute("style")).not.toMatch(/EAF7FC/i);
    expect(block().getAttribute("style")).not.toMatch(/dashed/);
    // …but it still has to clear the first ordinary result below it.
    expect(s.marginBottom).toBe("16px");
  });

  it("keeps the header as a section boundary — a hairline rule, never a filled surface", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    const header = screen.getByTestId("ai-suggestions-header");
    expect(header.style.borderBottom).toContain("1px solid");
    expect(header.style.background).toBe("");
    expect(within(header).getByText(/AI suggestions for you/)).toBeTruthy();
    // Phone width: header items wrap instead of forcing a horizontal scroll.
    expect(header.style.flexWrap).toBe("wrap");
  });

  // 2026-09-22: the pill was neutral (card background, P.text3 ink) and the
  // founder could not find it — with the tinted box gone it is the only thing
  // on the row saying a card came from the AI. It now carries the brand tint,
  // which is a deliberate, scoped exception to W8's no-tint rule: ONE chip, not
  // the container and not every chip (see the next test).
  it("gives every suggested card a brand-tinted '✦ suggested' pill", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0], COURSES[1]] }));
    for (const code of ["AE1000", "AE2000"]) {
      const pill = screen.getByTestId(`ai-suggested-pill-${code}`);
      expect(pill.textContent).toContain("suggested");
      // P.cyanLt / P.cyanDk — the default palette here because these tests
      // never run applyBranding(); under a tenant both are rewritten to that
      // tenant's hue and navy, which is why the assertion is "not the neutral
      // pair" rather than a hard-coded tenant colour.
      expect(pill.style.background).toBe("rgb(234, 247, 252)");
      expect(pill.style.color).toBe("rgb(0, 122, 141)");
      expect(pill.style.border).toContain("1px solid");
    }
  });

  // The tint is the marker of AI provenance and nothing else. "Auto-added to
  // meet requirements" is a footnote about how a course got into the plan, so
  // it stays neutral — two tinted chips per row is how the ad grows back.
  it("leaves the 'Auto-added' chip neutral so only one chip per row is tinted", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiProvenance: { AE1000: "auto" } }));
    const auto = screen.getByText("Auto-added to meet requirements");
    expect(auto.style.background).toBe("rgb(255, 255, 255)");
    expect(auto.getAttribute("style")).not.toMatch(/EAF7FC/i);
  });

  it("wraps the provenance row rather than overflowing it at 390px", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiReasonings: { AE1000: "pairs with your Q1 course" } }));
    const row = screen.getByTestId("ai-suggested-pill-AE1000").parentElement;
    expect(row.style.flexWrap).toBe("wrap");
  });

  it("keeps the 'Auto-added to meet requirements' chip for auto provenance", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiProvenance: { AE1000: "auto" } }));
    expect(screen.getByText("Auto-added to meet requirements")).toBeTruthy();
    expect(screen.getByTestId("ai-suggested-pill-AE1000")).toBeTruthy();
  });
});

describe("AiSuggestionsBlock — rationale is one line, but not lost", () => {
  const LONG = Array.from({ length: 34 }, (_, i) => `word${i + 1}`).join(" ");

  it("truncates the inline reason at 20 words with an ellipsis", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiReasonings: { AE1000: LONG } }));
    const short = screen.getByTestId("ai-reason-short-AE1000").textContent;
    expect(short.endsWith("…")).toBe(true);
    expect(short.replace("…", "").trim().split(/\s+/)).toHaveLength(20);
    expect(short).toContain("word20");
    expect(short).not.toContain("word21");
  });

  it("keeps the full reason reachable in the card's Details disclosure", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiReasonings: { AE1000: LONG } }));
    // Truncated-but-reachable, not truncated-and-lost.
    expect(screen.queryByTestId("ai-reason-full-AE1000")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    const full = screen.getByTestId("ai-reason-full-AE1000").textContent;
    expect(full).toContain("word34");
    expect(full).toContain("Why this is suggested");
  });

  it("leaves a short reason whole and adds no Details note for it", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]], aiReasonings: { AE1000: "pairs with your Q1 course" } }));
    expect(screen.getByTestId("ai-reason-short-AE1000").textContent).toBe("pairs with your Q1 course");
    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    expect(screen.queryByTestId("ai-reason-full-AE1000")).toBeNull();
  });
});

// The collapse key used to be the one storage key with no `aePlanner.` prefix
// and no tenant scope, so two tenants in one browser shared a single collapse
// state. Namespacing it must not cost the students who already collapsed it.
describe("AiSuggestionsBlock — collapse key is namespaced and migrated", () => {
  // jsdom's location is "/", so getActiveTenantSlug() resolves to the default
  // tenant — the same path App.jsx's STORAGE_KEY takes.
  const SCOPED_PREF = "aePlanner.tudelft.aiSuggestionsCollapsed.v1";
  const LEGACY_PREF = "ai-suggestions-collapsed";

  it("writes the collapse preference under the tenant-scoped key only", () => {
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    fireEvent.click(screen.getByRole("button", { name: "Hide suggestions" }));
    expect(localStorage.getItem(SCOPED_PREF)).toBe("1");
    expect(localStorage.getItem(LEGACY_PREF)).toBeNull();
  });

  it("adopts a legacy value once, then deletes the legacy key", () => {
    localStorage.setItem(LEGACY_PREF, "1");
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    // A student who collapsed the block before the rename still finds it
    // collapsed afterwards.
    expect(within(block()).queryByText("Aerodynamics")).toBeNull();
    expect(localStorage.getItem(SCOPED_PREF)).toBe("1");
    expect(localStorage.getItem(LEGACY_PREF)).toBeNull();
  });

  it("never lets a stale legacy key override a newer namespaced choice", () => {
    localStorage.setItem(SCOPED_PREF, "0");
    localStorage.setItem(LEGACY_PREF, "1");
    renderBlock(makeAi({ aiSug: [COURSES[0]] }));
    expect(within(block()).getByText("Aerodynamics")).toBeTruthy();
    // The legacy key is not read at all while the namespaced one is present.
    expect(localStorage.getItem(LEGACY_PREF)).toBe("1");
  });

  it("is not mistaken for a plan blob by storage.clearExcept()", () => {
    localStorage.setItem(SCOPED_PREF, "1");
    localStorage.setItem("aePlanner.tudelft.v1", '{"plan":[]}');
    storage.clearExcept([]);
    // The plan survives PLAN_BLOB_PATTERN; a display preference is ordinary
    // chrome and is cleared like any other — which is the intent, and the
    // reason the extra path segment matters.
    expect(localStorage.getItem("aePlanner.tudelft.v1")).toBe('{"plan":[]}');
    expect(localStorage.getItem(SCOPED_PREF)).toBeNull();
  });
});
