// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_STATE_VERDICT } from "../../lib/search/rank.js";
import { ResultList } from "./ResultList.jsx";

vi.mock("../cards/BrowseCard.jsx", () => ({
  periodLabel: (q) => `Q${q}`,
  // `data-peer` carries what the card was handed, so the #124 W6 passthrough is
  // observable here without re-testing the badge itself (that lives in
  // cards/BrowseCard.peerBadge.dom.test.jsx). An absent count renders as the
  // empty string, which is distinguishable from a real 0.
  BrowseCard: ({ course, peerCount, onAdd }) => (
    <div data-testid="browse-card" data-peer={peerCount === undefined ? "" : String(peerCount)}>
      {course.code}
      <button type="button" aria-label={`add ${course.code}`} onClick={() => onAdd(course)} />
    </div>
  ),
}));

vi.mock("../cards/MatchWhy.jsx", () => ({
  MatchWhy: () => <div data-testid="match-why" />,
}));

const COURSES_FIXTURE = [
  {
    code: "AE1000",
    name: "Zebra Engineering",
    ec: 3,
    quarters: [1],
    category: "ppd",
    tags: [],
    id: 1,
  },
  {
    code: "AE2000",
    name: "Alpha Structures",
    ec: 5,
    quarters: [2],
    category: "me",
    tags: [],
    id: 2,
  },
  {
    code: "AE3000",
    name: "Beta Propulsion",
    ec: 4,
    quarters: [3],
    category: "ppd",
    tags: [],
    id: 3,
  },
];

function renderResultList({
  shown = COURSES_FIXTURE,
  searchOut = { verdict: "MATCH", snippetFor: () => "", rescueResults: [] },
  search = "",
  onAdd = () => {},
  plan = [],
  courses = COURSES_FIXTURE,
  fQ = 0,
  setFQ = () => {},
  periodCount = 4,
  offset = 0,
  markFilter = () => {},
  resetKey = "key1",
  peerCounts,
  onViewState,
} = {}) {
  return render(
    <ResultList
      shown={shown}
      searchOut={searchOut}
      search={search}
      onAdd={onAdd}
      plan={plan}
      courses={courses}
      fQ={fQ}
      setFQ={setFQ}
      periodCount={periodCount}
      offset={offset}
      markFilter={markFilter}
      resetKey={resetKey}
      peerCounts={peerCounts}
      onViewState={onViewState}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("ResultList — sort dropdown", () => {
  it("renders the sort dropdown when results are shown", () => {
    renderResultList();
    const select = screen.getByRole("combobox");
    expect(select).toBeTruthy();
  });

  it("offers four sort modes", () => {
    renderResultList();
    const select = screen.getByRole("combobox");
    expect(select.querySelectorAll("option")).toHaveLength(4);
  });

  it("has correct option values", () => {
    renderResultList();
    const select = screen.getByRole("combobox");
    const options = Array.from(select.querySelectorAll("option")).map((opt) => opt.value);
    expect(options).toContain("bestMatch");
    expect(options).toContain("credits");
    expect(options).toContain("semester");
    expect(options).toContain("name");
  });

  it("disables the dropdown when search query is active", () => {
    renderResultList({ search: "aero" });
    const select = screen.getByRole("combobox");
    expect(select.disabled).toBe(true);
  });

  it("enables the dropdown when search query is empty", () => {
    renderResultList({ search: "" });
    const select = screen.getByRole("combobox");
    expect(select.disabled).toBe(false);
  });

  // A box holding only spaces is not a query — src/lib/search/engine.js:246
  // trims before deciding there is one, so there is no relevance ranking to
  // protect and the student keeps control of the order.
  it("leaves the dropdown enabled when the query is only whitespace", () => {
    renderResultList({ search: "   " });
    const select = screen.getByRole("combobox");
    expect(select.disabled).toBe(false);
  });
});

describe("ResultList — sort application", () => {
  it("sorts by name (A-Z) when selected", () => {
    renderResultList();
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: "name" } });

    const cards = screen.getAllByTestId("browse-card");
    const codes = cards.map((card) => card.textContent);
    // Alpha < Beta < Zebra
    expect(codes).toEqual(["AE2000", "AE3000", "AE1000"]);
  });

  it("sorts by credits (EC) when selected", () => {
    renderResultList();
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: "credits" } });

    const cards = screen.getAllByTestId("browse-card");
    const codes = cards.map((card) => card.textContent);
    // EC: 3 < 4 < 5
    expect(codes).toEqual(["AE1000", "AE3000", "AE2000"]);
  });

  it("sorts by semester (quarter) when selected", () => {
    renderResultList();
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: "semester" } });

    const cards = screen.getAllByTestId("browse-card");
    const codes = cards.map((card) => card.textContent);
    // Quarters: [1] < [2] < [3]
    expect(codes).toEqual(["AE1000", "AE2000", "AE3000"]);
  });

  it("keeps best-match order when selected", () => {
    renderResultList();
    const select = screen.getByRole("combobox");
    // First change to name order
    fireEvent.change(select, { target: { value: "name" } });
    // Then change back to best-match
    fireEvent.change(select, { target: { value: "bestMatch" } });

    const cards = screen.getAllByTestId("browse-card");
    const codes = cards.map((card) => card.textContent);
    // Back to input order: [AE1000, AE2000, AE3000]
    expect(codes).toEqual(["AE1000", "AE2000", "AE3000"]);
  });
});

describe("ResultList — pagination with sorting", () => {
  it("applies pagination after sorting, not before", () => {
    // Create 45 courses to exceed the 40-per-page limit
    // Names: "Course 0", "Course 1", ... "Course 44" so alphabetically:
    // "Course 0", "Course 1", ..., "Course 9", "Course 10", etc.
    const manyCourses = Array.from({ length: 45 }, (_, i) => ({
      code: `AE${i}`,
      name: `Course ${i}`,
      ec: 3 + (i % 5),
      quarters: [1 + (i % 4)],
      category: "ppd",
      tags: [],
      id: i,
    }));

    renderResultList({ shown: manyCourses });

    // Switch to name sort
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: "name" } });

    // Should show first 40 after sorting by name
    const cards = screen.getAllByTestId("browse-card");
    expect(cards).toHaveLength(40);

    // Verify the sort was applied: check the first few are sorted by name
    // When sorted alphabetically by "Course X": 0, 1, 10, 11, ..., 2, 20, ...
    expect(cards[0].textContent).toBe("AE0"); // Course 0
    expect(cards[1].textContent).toBe("AE1"); // Course 1
  });

  it("keeps the ceiling when the sort changes", () => {
    // Create 50 courses
    const manyCourses = Array.from({ length: 50 }, (_, i) => ({
      code: `AE${i}`,
      name: `Course ${i}`,
      ec: 3 + (i % 5),
      quarters: [1 + (i % 4)],
      category: "ppd",
      tags: [],
      id: i,
    }));

    renderResultList({ shown: manyCourses });

    // First, click "Show 40 more" to expand to 80 (if there are enough)
    const showMoreButton = screen.getByText(/Show 40 more/i);
    fireEvent.click(showMoreButton);

    // Verify we now show more
    let cards = screen.getAllByTestId("browse-card");
    expect(cards.length).toBeGreaterThan(40);
    const oldCardCount = cards.length;

    // Now change the sort
    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: "name" } });

    // The page should still show the same number of cards (pagination ceiling is preserved)
    cards = screen.getAllByTestId("browse-card");
    expect(cards.length).toBe(oldCardCount);
  });
});

describe("ResultList — sort UI visibility", () => {
  it("hides sort dropdown when no results", () => {
    renderResultList({ shown: [] });
    const selects = screen.queryAllByRole("combobox");
    expect(selects).toHaveLength(0);
  });

  it("shows sort dropdown alongside pagination info when both apply", () => {
    const manyCourses = Array.from({ length: 45 }, (_, i) => ({
      code: `AE${i}`,
      name: `Course ${i}`,
      ec: 3,
      quarters: [1],
      category: "ppd",
      tags: [],
      id: i,
    }));

    renderResultList({ shown: manyCourses });

    // Should see both "Showing X of Y" and the sort dropdown
    expect(screen.getByText(/Showing 40 of 45/)).toBeTruthy();
    expect(screen.getByRole("combobox")).toBeTruthy();
  });
});

describe("ResultList — sort forced by search", () => {
  it("ignores sort mode changes when search is active", () => {
    const courses = [
      { code: "AE1", name: "Zebra", ec: 3, quarters: [1], category: "ppd", tags: [], id: 1 },
      { code: "AE2", name: "Alpha", ec: 5, quarters: [2], category: "ppd", tags: [], id: 2 },
    ];

    renderResultList({ shown: courses, search: "aero" });

    // Try to change to name sort
    const select = screen.getByRole("combobox");
    expect(select.disabled).toBe(true);

    // Even if we could change it (which we can't, disabled), it should stay in BM25 order
    // Verify the order is still [AE1, AE2] (BM25 order)
    const cards = screen.getAllByTestId("browse-card");
    expect(cards[0].textContent).toBe("AE1");
    expect(cards[1].textContent).toBe("AE2");
  });
});

// ── Peer counts passthrough (GitHub issue #124 W6) ───────────────────────────
describe("ResultList — peer counts", () => {
  const peerFor = (code) =>
    Array.from(document.querySelectorAll('[data-testid="browse-card"]'))
      .find((el) => el.textContent === code)
      ?.getAttribute("data-peer");

  it("hands each card its own count and nothing to the others", () => {
    renderResultList({ peerCounts: new Map([["AE2000", 7]]) });
    expect(peerFor("AE2000")).toBe("7");
    expect(peerFor("AE1000")).toBe("");
    expect(peerFor("AE3000")).toBe("");
  });

  it("hands every card nothing when there are no peer stats at all", () => {
    // The anonymous-student and small-cohort case — App.jsx passes an empty
    // Map, and no card may invent a number from it.
    renderResultList({ peerCounts: new Map() });
    expect(peerFor("AE1000")).toBe("");
  });

  it("does not throw when the prop is absent", () => {
    expect(() => renderResultList()).not.toThrow();
    expect(peerFor("AE1000")).toBe("");
  });

  it("reaches the rescue 'closest courses' cards too", () => {
    // A course the query missed is still a course the student can add, so the
    // social proof has to travel with it.
    renderResultList({
      shown: [],
      searchOut: {
        verdict: "RESCUE",
        snippetFor: () => "",
        rescueResults: [COURSES_FIXTURE[0]],
        matchCount: 0,
      },
      search: "zzz",
      peerCounts: new Map([["AE1000", 4]]),
    });
    expect(peerFor("AE1000")).toBe("4");
  });
});

// ── View-state reporting for browse_searched (GitHub issue #124 W9) ──────────
// `sortMode` and the show-more ceiling live in this component and are wanted on
// an event assembled in BrowseElectives. They are REPORTED up rather than
// lifted: lifting would put the ceiling back inside the memoised parent's
// render churn, which is the bug the resetKey comment exists to prevent.
describe("ResultList — reports its view state upward", () => {
  const manyCourses = Array.from({ length: 45 }, (_, i) => ({
    code: `AE${1000 + i}`,
    name: `Course ${i}`,
    ec: 3,
    quarters: [1],
    category: "ppd",
    tags: [],
    id: i,
  }));

  const lastCall = (spy) => spy.mock.calls.at(-1)[0];

  it("reports on mount, so an event fired before any interaction still carries the truth", () => {
    const onViewState = vi.fn();
    renderResultList({ onViewState });
    expect(onViewState).toHaveBeenCalled();
    expect(lastCall(onViewState)).toEqual({ sortMode: "bestMatch", resultCapHit: false });
  });

  it("reports the sort mode the student picked", () => {
    const onViewState = vi.fn();
    renderResultList({ onViewState });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "name" } });
    expect(lastCall(onViewState).sortMode).toBe("name");
  });

  it("reports result_cap_hit when the 40-result ceiling is hiding matches", () => {
    const onViewState = vi.fn();
    renderResultList({ shown: manyCourses, courses: manyCourses, onViewState });
    expect(lastCall(onViewState).resultCapHit).toBe(true);
  });

  it("reports result_cap_hit false once the student has expanded past the ceiling", () => {
    const onViewState = vi.fn();
    renderResultList({ shown: manyCourses, courses: manyCourses, onViewState });
    fireEvent.click(screen.getByText("Show 40 more"));
    expect(lastCall(onViewState).resultCapHit).toBe(false);
  });

  it("reports false when every result fits", () => {
    const onViewState = vi.fn();
    renderResultList({ onViewState });
    expect(lastCall(onViewState).resultCapHit).toBe(false);
  });

  it("does not throw when no reporter is wired", () => {
    // The three other BrowseCard call sites do not care about this.
    expect(() => renderResultList({ shown: manyCourses, courses: manyCourses })).not.toThrow();
  });
});

// P0.3 (browse-relevance spec §3): the default option only claims "Best match"
// when something is ranked.
describe("ResultList — honest default sort label", () => {
  it("reads Catalogue order with an empty box and no preference ranking", () => {
    renderResultList({ search: "" });
    expect(screen.getByDisplayValue("Catalogue order")).toBeTruthy();
    expect(screen.queryByDisplayValue("Best match")).toBeNull();
  });

  it("reads Best match while a query is active", () => {
    renderResultList({ search: "aero" });
    expect(screen.getByDisplayValue("Best match")).toBeTruthy();
  });

  it("reads Best match when the For-me preference ranking is active", () => {
    renderResultList({
      search: "",
      searchOut: { verdict: "MATCH", snippetFor: () => "", rescueResults: [], preferenceActive: true },
    });
    expect(screen.getByDisplayValue("Best match")).toBeTruthy();
  });

  it("keeps the option value bestMatch either way, so analytics do not change", () => {
    renderResultList({ search: "" });
    expect(screen.getByRole("combobox").value).toBe("bestMatch");
  });
});

// docs/qa/2026-10-22-student-friction-audit.md findings 5 and 6.
describe("add confirmation owned by the list", () => {
  // Value: protects=the student sees where an added course landed even though
  // the card leaves the list; fails_when=the banner is dropped or shown for a
  // rejected add; why_new=BrowseCard's own test mounts the card alone, so the
  // unmount never happened there; seam=none; no_claim=visual placement.
  it("shows 'Added … → period ✓' with an Undo that calls the add's own undo", () => {
    vi.useFakeTimers();
    const undo = vi.fn();
    const onAdd = vi.fn(() => ({ period: 2, undo }));
    renderResultList({ onAdd });
    fireEvent.click(screen.getByLabelText("add AE1000"));
    expect(onAdd).toHaveBeenCalledTimes(1);
    const banner = screen.getByTestId("added-banner");
    expect(banner.textContent).toContain("Added Zebra Engineering → Q2 ✓");
    fireEvent.click(screen.getByText("Undo"));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("added-banner")).toBeNull();
    vi.useRealTimers();
  });

  it("shows nothing for a rejected add and clears itself after 5 s", () => {
    vi.useFakeTimers();
    const onAdd = vi.fn(() => null);
    renderResultList({ onAdd });
    fireEvent.click(screen.getByLabelText("add AE1000"));
    expect(screen.queryByTestId("added-banner")).toBeNull();
    onAdd.mockImplementation(() => ({ period: 1, undo: () => {} }));
    fireEvent.click(screen.getByLabelText("add AE2000"));
    expect(screen.getByTestId("added-banner")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(5100);
    });
    expect(screen.queryByTestId("added-banner")).toBeNull();
    vi.useRealTimers();
  });
});

describe("empty state for a course already in the plan", () => {
  // Value: protects=an in-plan search no longer reads as a broken search box;
  // fails_when=the FILTERED_OUT branch ignores matchedCourses; why_new=no test
  // covered the in-plan filter path; seam=none; no_claim=ranking.
  it("names the course instead of 'No results with these filters'", () => {
    renderResultList({
      shown: [],
      search: "Zebra",
      plan: [{ course: COURSES_FIXTURE[0], assignedQ: 1 }],
      searchOut: {
        verdict: EMPTY_STATE_VERDICT.FILTERED_OUT,
        matchCount: 1,
        matchedCourses: [COURSES_FIXTURE[0]],
        snippetFor: () => "",
        rescueResults: [],
      },
    });
    expect(screen.getByText("Zebra Engineering is already in your plan.")).toBeTruthy();
  });

  it("keeps the filter message when the matches are hidden by filters, not by the plan", () => {
    renderResultList({
      shown: [],
      search: "Zebra",
      plan: [],
      searchOut: {
        verdict: EMPTY_STATE_VERDICT.FILTERED_OUT,
        matchCount: 1,
        matchedCourses: [COURSES_FIXTURE[0]],
        snippetFor: () => "",
        rescueResults: [],
      },
    });
    expect(screen.getByText("No results with these filters. 1 course matches 'Zebra'.")).toBeTruthy();
  });
});
