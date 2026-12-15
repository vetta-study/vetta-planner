// @vitest-environment jsdom
//
// W3 browse instrumentation (docs/archive/analytics-coverage-plan.md).
// These cover the FIRE SITES; the rules about what each payload may contain are
// unit-tested in src/lib/browseSearch.test.js.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackEvent } from "../lib/track.js";
import { BrowseElectives } from "./BrowseElectives.jsx";

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

// The tenant's `rulesConfig`, made switchable. It stays `{}` — i.e. ranked
// search OFF, the pre-W7 default for this file — for every test except the
// preference-ranking block at the bottom, which needs it on because there is
// no index to rank against without it. Everything else in tenantFlags stays
// real.
const tenantState = vi.hoisted(() => ({ rulesConfig: {} }));
vi.mock("../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _hydratedRulesConfig() {
      return tenantState.rulesConfig;
    },
  };
});

const COURSES = [
  { code: "AE1000", name: "Aerodynamics", ec: 5, category: "ppd", quarters: [1, 2], tags: ["flow"], type: "elective" },
  { code: "AE2000", name: "Structures", ec: 4, category: "me", quarters: [1], tags: ["solid"], type: "elective" },
  { code: "AE3000", name: "Propulsion", ec: 5, category: "ppd", quarters: [2], tags: ["engine"], type: "elective" },
];

function renderPanel(extra = {}) {
  return render(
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
      {...extra}
    />
  );
}

// Fires the debounce timer and lets React flush the effects it schedules.
function runDebounce(ms = 500) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function eventsOfType(type) {
  return trackEvent.mock.calls.filter((c) => c[0] === type);
}

function searchBox() {
  return screen.getByPlaceholderText("Search names, codes, tags, descriptions...");
}

beforeEach(() => {
  vi.useFakeTimers();
  trackEvent.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("browse_searched — debounce", () => {
  it("fires once, 500 ms after the last keystroke", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "aero" } });
    expect(eventsOfType("browse_searched")).toHaveLength(0);
    runDebounce();
    expect(eventsOfType("browse_searched")).toHaveLength(1);
  });

  it("does not fire before the window elapses", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "aero" } });
    runDebounce(499);
    expect(eventsOfType("browse_searched")).toHaveLength(0);
  });

  // The whole point of the debounce: a typed phrase is ONE search, not one per
  // character. This is also the event-budget test — see the volume note in the
  // W3 report.
  it("collapses a fluently typed phrase into a single event", () => {
    renderPanel();
    const box = searchBox();
    for (const v of ["a", "ae", "aer", "aero", "aerod"]) {
      fireEvent.change(box, { target: { value: v } });
      act(() => {
        vi.advanceTimersByTime(100); // faster than the 500 ms window
      });
    }
    expect(eventsOfType("browse_searched")).toHaveLength(0);
    runDebounce();
    const calls = eventsOfType("browse_searched");
    expect(calls).toHaveLength(1);
    expect(calls[0][1].query_length).toBe(5);
  });

  it("fires twice when the typist pauses mid-phrase", () => {
    renderPanel();
    const box = searchBox();
    fireEvent.change(box, { target: { value: "aero" } });
    runDebounce();
    fireEvent.change(box, { target: { value: "aerodynamics" } });
    runDebounce();
    expect(eventsOfType("browse_searched")).toHaveLength(2);
  });

  // A cleared box is a reset, not a search.
  it("does not fire when the box is cleared back to empty", () => {
    renderPanel();
    const box = searchBox();
    fireEvent.change(box, { target: { value: "aero" } });
    runDebounce();
    trackEvent.mockClear();
    fireEvent.change(box, { target: { value: "" } });
    runDebounce();
    expect(eventsOfType("browse_searched")).toHaveLength(0);
  });

  it("does not fire for a whitespace-only query", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "   " } });
    runDebounce();
    expect(eventsOfType("browse_searched")).toHaveLength(0);
  });

  // The leak test: type, close the panel, and the pending timer must not fire
  // into an unmounted component.
  it("cancels the pending timer on unmount", () => {
    const { unmount } = renderPanel();
    fireEvent.change(searchBox(), { target: { value: "aero" } });
    unmount();
    runDebounce(2000);
    expect(eventsOfType("browse_searched")).toHaveLength(0);
  });
});

describe("browse_searched — payload", () => {
  it("reports the real result count and no query when the search matched", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "Aerodynamics" } });
    runDebounce();
    const [, props] = eventsOfType("browse_searched")[0];
    expect(props.result_count).toBe(1);
    expect(props.had_results).toBe(true);
    expect(props).not.toHaveProperty("query");
  });

  it("carries the query only when nothing matched", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "zzzznotacourse" } });
    runDebounce();
    const [, props] = eventsOfType("browse_searched")[0];
    expect(props.result_count).toBe(0);
    expect(props.had_results).toBe(false);
    expect(props.query).toBe("zzzznotacourse");
  });

  it("truncates a very long zero-result query to 100 chars", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "q".repeat(400) } });
    runDebounce();
    expect(eventsOfType("browse_searched")[0][1].query).toHaveLength(100);
  });

  it("reports the filters active at fire time", () => {
    renderPanel();
    fireEvent.click(screen.getByText("PPD only"));
    fireEvent.change(searchBox(), { target: { value: "AE" } });
    runDebounce();
    expect(eventsOfType("browse_searched")[0][1].filters_active).toEqual(["ppd"]);
  });

  // Both Browse panels are the same component; without a stable panel id their
  // rows merge into one indistinguishable series.
  it("tags the Plan A panel 'a' by default", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "aero" } });
    runDebounce();
    expect(eventsOfType("browse_searched")[0][1].panel).toBe("a");
  });

  it("tags the Plan B panel 'b'", () => {
    renderPanel({ panel: "b", planLabel: "Plan B" });
    fireEvent.change(searchBox(), { target: { value: "aero" } });
    runDebounce();
    expect(eventsOfType("browse_searched")[0][1].panel).toBe("b");
  });
});

describe("browse_filtered", () => {
  it("fires once per filter click", () => {
    renderPanel();
    fireEvent.click(screen.getByText("PPD only"));
    expect(eventsOfType("browse_filtered")).toHaveLength(1);
  });

  it("reports the filter enum and its value", () => {
    renderPanel();
    fireEvent.click(screen.getByText("PPD only"));
    const [, props] = eventsOfType("browse_filtered")[0];
    expect(props.filter).toBe("ppd");
    expect(props.value).toBe(true);
  });

  // The count must be the one AFTER the filter applies. At click time the state
  // has not updated yet, which is why this fires from an effect.
  it("reports the post-filter result count, not the pre-filter one", () => {
    renderPanel();
    fireEvent.click(screen.getByText("PPD only"));
    // 3 courses before, 2 are category "ppd".
    expect(eventsOfType("browse_filtered")[0][1].result_count).toBe(2);
  });

  it("reports a deactivation with value false", () => {
    renderPanel();
    const ppd = screen.getByText("PPD only");
    fireEvent.click(ppd);
    fireEvent.click(ppd);
    const calls = eventsOfType("browse_filtered");
    expect(calls).toHaveLength(2);
    expect(calls[1][1].value).toBe(false);
    expect(calls[1][1].result_count).toBe(3);
  });

  // Reset clears ~9 facets at once; that is one student action and must be one
  // event, not nine.
  it("emits a single 'reset' event rather than one per cleared facet", () => {
    renderPanel();
    fireEvent.click(screen.getByText("PPD only"));
    trackEvent.mockClear();
    fireEvent.click(screen.getByText("Reset filters"));
    const calls = eventsOfType("browse_filtered");
    expect(calls).toHaveLength(1);
    expect(calls[0][1].filter).toBe("reset");
  });

  it("does not fire on a search keystroke", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "aero" } });
    runDebounce();
    expect(eventsOfType("browse_filtered")).toHaveLength(0);
  });

  it("carries the panel identity", () => {
    renderPanel({ panel: "b" });
    fireEvent.click(screen.getByText("PPD only"));
    expect(eventsOfType("browse_filtered")[0][1].panel).toBe("b");
  });

  it("does not fire on mount", () => {
    renderPanel();
    expect(eventsOfType("browse_filtered")).toHaveLength(0);
  });
});

describe("browse_course_inspected — from a Browse card", () => {
  it("fires on open with the course code and source 'browse'", () => {
    renderPanel();
    fireEvent.click(screen.getAllByText("Details")[0]);
    const calls = eventsOfType("browse_course_inspected");
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ course_code: "AE1000", source: "browse" });
  });

  // Firing on collapse too would make "courses inspected" read as double.
  it("does not fire again when the same card is collapsed", () => {
    renderPanel();
    const btn = screen.getAllByText("Details")[0];
    fireEvent.click(btn); // open
    fireEvent.click(btn); // collapse
    expect(eventsOfType("browse_course_inspected")).toHaveLength(1);
  });

  it("fires again on a genuine re-open", () => {
    renderPanel();
    const btn = screen.getAllByText("Details")[0];
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(eventsOfType("browse_course_inspected")).toHaveLength(2);
  });
});

// ── Intake offset ─────────────────────────────────────────────────────────
// `fQ` (the semester filter, and what mkPlanEntry receives as `targetQ`) is one
// of the STUDENT's own columns; `course.quarters` are CALENDAR slots. They
// coincide only at offset 0. Before this was threaded through, a spring student
// filtering "Q1" was shown September courses and the add landed in column 3.
describe("BrowseElectives — the semester filter is in the student's own columns", () => {
  // A card is identified by its NAME on screen; the code is not rendered in the
  // list row.
  function visibleCodes() {
    return COURSES.filter((c) => screen.queryByText(c.name) !== null).map((c) => c.code);
  }
  // The quarter pills live behind the collapsed "Filters" toggle. Each pill's
  // accessible name now carries a match count (GitHub issue #124 W4), e.g.
  // "Q1 (2)" — match by prefix rather than the old exact "Q{n}" string.
  //
  // The toggle is matched BY NAME as well as by aria-expanded: since W5 there
  // are two collapsed disclosures in this bar ("Filters" and "What I still
  // need"), so `{ expanded: false }` alone now matches both and throws.
  function pickColumn(n) {
    fireEvent.click(screen.getByRole("button", { name: /^Filters/, expanded: false }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Q${n} \\(\\d+\\)$`) }));
  }

  it("filters an autumn student by raw slot, exactly as before", () => {
    renderPanel({ periodCount: 4, offset: 0 });
    pickColumn(1);
    // AE1000 [1,2] and AE2000 [1] run in slot 1; AE3000 [2] does not.
    expect(visibleCodes()).toEqual(["AE1000", "AE2000"]);
  });

  it("maps the filter through the offset for a spring student", () => {
    renderPanel({ periodCount: 4, offset: 2 });
    // offset 2: the student's column 3 IS calendar slot 1.
    pickColumn(3);
    expect(visibleCodes()).toEqual(["AE1000", "AE2000"]);
  });

  // Column 1 is calendar slot 3, which nothing in this catalogue runs in.
  // Before the facet-count/disable feature (GitHub issue #124 W4) this pill
  // was clickable and silently returned zero results; now it is disabled
  // outright, since a disabled control can't be clicked into a dead end.
  it("disables the spring student's dead September pill instead of silently showing nothing", () => {
    renderPanel({ periodCount: 4, offset: 2 });
    fireEvent.click(screen.getByRole("button", { name: /^Filters/, expanded: false }));
    const q1 = screen.getByRole("button", { name: /^Q1 \(0\)$/ });
    expect(q1.disabled).toBe(true);
    fireEvent.click(q1);
    // A disabled control doesn't fire click, so no filter was actually applied.
    expect(visibleCodes()).toEqual(["AE1000", "AE2000", "AE3000"]);
  });

  it("labels a card's quarter chips with the columns the student will get", () => {
    renderPanel({ periodCount: 4, offset: 2 });
    // AE1000 runs in slots 1 and 2, which for this student are columns 3 and 4.
    expect(screen.getByRole("button", { name: "Will be added to Q3" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Will be added to Q4" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Will be added to Q1" })).toBeNull();
  });

  it("keeps an autumn student's chips on the raw slots", () => {
    renderPanel({ periodCount: 4, offset: 0 });
    expect(screen.getByRole("button", { name: "Will be added to Q1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Will be added to Q2" })).toBeTruthy();
  });
});

// ── Facet pill counts + disabling (GitHub issue #124 W4) ────────────────────
// Every quarter pill is counted with the QUARTER filter itself excluded
// (src/lib/browse/facetCounts.js) — so with the default 3-course fixture and
// no other filter active: All=3, Q1=2 (AE1000, AE2000), Q2=2 (AE1000,
// AE3000), Q3=0, Q4=0 (nothing in the fixture runs in Q3/Q4).
describe("BrowseElectives — filter pill counts and disabling", () => {
  function openFilters() {
    fireEvent.click(screen.getByRole("button", { name: /^Filters/, expanded: false }));
  }

  // The quarter group is identified by its "QTR" label — "All (n)" alone is
  // ambiguous, since the EC and assessment groups also have an "All" option.
  function quarterGroup() {
    return within(screen.getByText("QTR").closest("div"));
  }

  it("shows a match count on every quarter pill", () => {
    renderPanel();
    openFilters();
    const group = quarterGroup();
    expect(group.getByRole("button", { name: "All (3)" })).toBeTruthy();
    expect(group.getByRole("button", { name: "Q1 (2)" })).toBeTruthy();
    expect(group.getByRole("button", { name: "Q2 (2)" })).toBeTruthy();
    expect(group.getByRole("button", { name: "Q3 (0)" })).toBeTruthy();
    expect(group.getByRole("button", { name: "Q4 (0)" })).toBeTruthy();
  });

  // 07 §5 S1.8: with a query in the box the pills count the courses the
  // query matched, not the catalogue — "aero" matches AE1000 alone, which
  // runs in Q1 and Q2.
  it("counts the pills over the courses the query matched", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "aero" } });
    openFilters();
    const group = quarterGroup();
    expect(group.getByRole("button", { name: "All (1)" })).toBeTruthy();
    expect(group.getByRole("button", { name: "Q1 (1)" })).toBeTruthy();
    expect(group.getByRole("button", { name: "Q2 (1)" })).toBeTruthy();
    fireEvent.change(searchBox(), { target: { value: "" } });
    expect(quarterGroup().getByRole("button", { name: "All (3)" })).toBeTruthy();
  });

  it("disables a zero-count option that is not selected", () => {
    renderPanel();
    openFilters();
    const q3 = quarterGroup().getByRole("button", { name: "Q3 (0)" });
    expect(q3.disabled).toBe(true);
    expect(q3.style.cursor).toBe("not-allowed");
  });

  it("never disables the currently-selected option, even once its own count drops to zero", () => {
    renderPanel();
    openFilters();
    // Select Q2 while it still has matches (AE1000, AE3000).
    fireEvent.click(quarterGroup().getByRole("button", { name: "Q2 (2)" }));
    // "ME only" is never disabled itself (it's a toggle, not a counted
    // facet) — clicking it narrows to AE2000, which runs in Q1 only, so the
    // STILL-SELECTED Q2 pill now matches nothing.
    fireEvent.click(screen.getByText("ME only"));
    const q2 = quarterGroup().getByRole("button", { name: "Q2 (0)" });
    expect(q2.disabled).toBe(false);
  });

  it("hides a facet's whole pill group when every option would show zero results", () => {
    // Every course already "passed" — nothing can pass any filter, so the
    // quarter, EC and assessment groups (all facetCounts covers here; category
    // and column are already hidden for this non-TUM fixture) have nothing to
    // show and should not render at all, rather than a wall of disabled pills.
    renderPanel({ passedCodes: new Set(["AE1000", "AE2000", "AE3000"]) });
    openFilters();
    expect(screen.queryByText("QTR")).toBeNull();
    expect(screen.queryByText("EC")).toBeNull();
    expect(screen.queryByText("ASSESSMENT")).toBeNull();
  });
});

describe("ResultList — result capping", () => {
  // Create 50 test courses to exceed the 40-result cap.
  const MANY_COURSES = Array.from({ length: 50 }, (_, i) => ({
    code: `AE${1000 + i}`,
    name: `Course ${i + 1}`,
    ec: 5,
    category: "ppd",
    quarters: [1],
    tags: ["test"],
    type: "elective",
  }));

  it("renders at most 40 cards with a long list", () => {
    renderPanel({ courses: MANY_COURSES });
    const cards = screen.getAllByText(/^Course \d+$/);
    expect(cards).toHaveLength(40);
  });

  it("shows a 'Show X more' button when results exceed the cap", () => {
    renderPanel({ courses: MANY_COURSES });
    expect(screen.getByRole("button", { name: "Show 40 more" })).toBeTruthy();
  });

  it("displays 'Showing N of M' text when capped", () => {
    renderPanel({ courses: MANY_COURSES });
    expect(screen.getByText("Showing 40 of 50")).toBeTruthy();
  });

  it("adds exactly 40 more cards when 'Show more' is clicked", () => {
    renderPanel({ courses: MANY_COURSES });
    fireEvent.click(screen.getByRole("button", { name: "Show 40 more" }));
    const cards = screen.getAllByText(/^Course \d+$/);
    expect(cards).toHaveLength(50);
  });

  it("hides the 'Show more' button when all results are displayed", () => {
    renderPanel({ courses: MANY_COURSES });
    fireEvent.click(screen.getByRole("button", { name: "Show 40 more" }));
    expect(screen.queryByRole("button", { name: "Show 40 more" })).toBeNull();
  });

  it("resets the ceiling to 40 when the query changes", () => {
    renderPanel({ courses: MANY_COURSES });
    fireEvent.click(screen.getByRole("button", { name: "Show 40 more" }));
    expect(screen.getAllByText(/^Course \d+$/)).toHaveLength(50);
    // A query every course matches, so the candidate list stays at 50 and the
    // only thing that can bring the rendered count back to 40 is the reset.
    // Asserting on a shorter list would pass whether or not the ceiling moved.
    fireEvent.change(searchBox(), { target: { value: "Course" } });
    runDebounce();
    expect(screen.getAllByText(/^Course \d+$/)).toHaveLength(40);
    expect(screen.getByRole("button", { name: "Show 40 more" })).toBeTruthy();
  });

  it("resets the ceiling when a filter changes", () => {
    renderPanel({ courses: MANY_COURSES });
    fireEvent.click(screen.getByRole("button", { name: "Show 40 more" }));
    expect(screen.getAllByText(/^Course \d+$/)).toHaveLength(50);
    // Every fixture course is ppd and in quarter 1, so this narrows nothing —
    // again, only the reset can change the rendered count.
    fireEvent.click(screen.getByRole("button", { name: "PPD only" }));
    expect(screen.getAllByText(/^Course \d+$/)).toHaveLength(40);
  });

  // Regression, #124 W2. The first implementation keyed the reset on `shown`,
  // which is a fresh array on every parent render — so adding a course threw
  // the student back to the first 40 for doing the one thing this panel is
  // for. The reset is keyed on the query and filters instead.
  it("keeps the ceiling when the plan changes underneath it", () => {
    const { rerender } = renderPanel({ courses: MANY_COURSES });
    fireEvent.click(screen.getByRole("button", { name: "Show 40 more" }));
    expect(screen.getAllByText(/^Course \d+$/)).toHaveLength(50);

    // Simulate onAdd landing: the parent re-renders with a new plan array,
    // which is what used to reset the ceiling.
    rerender(
      <BrowseElectives
        courses={MANY_COURSES}
        plan={[{ course: MANY_COURSES[0], assignedQ: 1 }]}
        filterProfile={false}
        onFilterProfileToggle={() => {}}
        track=""
        profile=""
        _isTUDelft={true}
        _isTUM={false}
        onAdd={() => {}}
      />
    );

    // 49 left in the catalogue (one is now in the plan) and all still shown —
    // the student keeps their place. Before the fix this was 40.
    expect(screen.getAllByText(/^Course \d+$/)).toHaveLength(49);
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
  });

  it("does not show the cap UI when results fit within 40", () => {
    renderPanel(); // Uses default 3 COURSES
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
    expect(screen.queryByText(/Showing \d+ of \d+/)).toBeNull();
  });
});

// ── Level-0 preference ranking (GitHub issue #124 W7) ──────────────────────
//
// These run against the REAL search engine and the REAL lexicon — no mocked
// index. That is the point: the feature's failure mode is silent (terms that
// do not match the index's vocabulary simply score zero and nothing moves),
// and only an end-to-end ranking assertion can catch it. The index builds on
// an idle callback and behind a dynamic `import("minisearch")`, so this block
// runs on REAL timers and waits for the order to settle.
describe("BrowseElectives — preference ranking", () => {
  // Catalogue order is A, B, C. Only B is about what the profile asks for.
  const PREF_COURSES = [
    {
      code: "PX100",
      name: "Pref Course A",
      ec: 5,
      category: "ppd",
      quarters: [1],
      tags: [],
      type: "elective",
      desc: "Concrete structures and foundation engineering for civil works.",
    },
    {
      code: "PX200",
      name: "Pref Course B",
      ec: 5,
      category: "ppd",
      quarters: [1],
      tags: [],
      type: "elective",
      desc: "Design and certification of unmanned aerial vehicles for urban logistics.",
    },
    {
      code: "PX300",
      name: "Pref Course C",
      ec: 5,
      category: "ppd",
      quarters: [1],
      tags: [],
      type: "elective",
      desc: "Hydrology and water resource engineering in delta regions.",
    },
  ];

  // Deliberately written the way a student writes it — plural "vehicles", so
  // the fold has to happen for anything to match at all.
  const PROFILE = "Fly unmanned aerial vehicles\nurban logistics";

  function renderPrefPanel(extra = {}) {
    return renderPanel({ courses: PREF_COURSES, preferenceText: PROFILE, ...extra });
  }

  function shownNames() {
    return screen.queryAllByText(/^Pref Course [A-C]$/).map((el) => el.textContent);
  }

  // The inferred terms collapsed behind one toggle (the phone-width Browse
  // pass): they are a veto list, not filters, and a dozen chips inline were the
  // widest thing on a 390px panel. Every test below that vetoes a term has to
  // open the disclosure first, exactly as a student does.
  function openTerms() {
    fireEvent.click(screen.getByRole("button", { name: /^Show terms \(\d+\)$/ }));
  }

  function forMeToggle() {
    return screen.queryByRole("button", { name: "For me" });
  }

  // The index is async (idle callback + dynamic import), so every assertion
  // about ORDER has to wait for it. Waiting on the outcome rather than on a
  // timer is what makes this stable.
  async function waitForRanking() {
    await waitFor(() => {
      expect(shownNames()[0]).toBe("Pref Course B");
    });
  }

  beforeEach(() => {
    // The two live tenants have ranked search on; tum-sandbox has it off.
    tenantState.rulesConfig = { search: { enabled: true } };
    vi.useRealTimers();
  });

  afterEach(() => {
    tenantState.rulesConfig = {};
  });

  it("puts the course the profile is about first, without a query typed", async () => {
    renderPrefPanel();
    // Catalogue order before the index lands...
    expect(shownNames()).toEqual(["Pref Course A", "Pref Course B", "Pref Course C"]);
    // ...best-fit order after it does.
    await waitForRanking();
    expect(shownNames()).toEqual(["Pref Course B", "Pref Course A", "Pref Course C"]);
  });

  it("shows the SAME courses with the toggle on and off — it re-orders, it never filters", async () => {
    renderPrefPanel();
    await waitForRanking();
    const on = shownNames();

    fireEvent.click(forMeToggle());
    const off = shownNames();

    expect(off).toHaveLength(on.length);
    expect(off.slice().sort()).toEqual(on.slice().sort());
  });

  it("keeps the result count identical with a query typed as well", async () => {
    renderPrefPanel();
    await waitForRanking();
    fireEvent.change(searchBox(), { target: { value: "engineering" } });

    // "engineering" is in A and C, not in B — so the profile's course is not
    // even a candidate here, which is exactly the case a filter would get
    // wrong.
    await waitFor(() => {
      expect(shownNames()).toHaveLength(2);
    });
    const on = shownNames();

    fireEvent.click(forMeToggle());
    expect(shownNames()).toEqual(on);
  });

  it("restores byte-identical catalogue order when the toggle goes off", async () => {
    renderPrefPanel();
    await waitForRanking();
    fireEvent.click(forMeToggle());
    expect(shownNames()).toEqual(PREF_COURSES.map((c) => c.name));
  });

  it("is on by default and reports its state to assistive tech", async () => {
    renderPrefPanel();
    await waitForRanking();
    expect(forMeToggle().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(forMeToggle());
    expect(forMeToggle().getAttribute("aria-pressed")).toBe("false");
  });

  it("does not render the toggle at all when the tenant has ranked search off", () => {
    // tum-sandbox: rulesConfig.search.enabled is false. No index, so no
    // ranking and no dead control — and catalogue order, exactly as today.
    tenantState.rulesConfig = { search: { enabled: false } };
    renderPrefPanel();
    expect(forMeToggle()).toBeNull();
    expect(screen.queryByText("Ranked by your goals. No course is hidden.")).toBeNull();
    expect(shownNames()).toEqual(PREF_COURSES.map((c) => c.name));
  });

  it("does not render the toggle when the student has no profile", () => {
    renderPrefPanel({ preferenceText: "" });
    expect(forMeToggle()).toBeNull();
    expect(shownNames()).toEqual(PREF_COURSES.map((c) => c.name));
  });

  it("shows the inferred terms as chips, folded to what the index holds", async () => {
    renderPrefPanel();
    await waitForRanking();
    // Collapsed by default: the chips exist only once the student asks.
    expect(screen.queryByRole("button", { name: "vehicl" })).toBeNull();
    openTerms();
    // "vehicles" was folded to the stem the index stores. A chip reading
    // "vehicles" would mean the wrong tokenizer had been used.
    expect(screen.getByRole("button", { name: "vehicl" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "vehicles" })).toBeNull();
    expect(screen.getByRole("button", { name: "unmanned" })).toBeTruthy();
  });

  it("stops ranking by a term the student switches off", async () => {
    renderPrefPanel();
    await waitForRanking();
    openTerms();
    // Switching every term off leaves nothing to rank by, so the list falls
    // back to catalogue order — without losing a course.
    for (const term of ["unmanned", "aerial", "vehicl", "urban", "logistic"]) {
      const chip = screen.queryByRole("button", { name: term });
      if (chip) fireEvent.click(chip);
    }
    await waitFor(() => {
      expect(shownNames()).toEqual(PREF_COURSES.map((c) => c.name));
    });
    // Still three courses — a muted term hides nothing either.
    expect(shownNames()).toHaveLength(PREF_COURSES.length);
    expect(screen.getByRole("button", { name: "vehicl" }).getAttribute("aria-pressed")).toBe("false");
  });

  // The §7 rescue list is the engine's own "closest courses to what you typed",
  // capped at five. Re-ranking it by taste would make it mean something else,
  // and merging the preference hits into it would list a course twice.
  it("leaves the rescue 'closest courses' list exactly as the engine ordered it", async () => {
    renderPrefPanel();
    await waitForRanking();
    // Words no single course carries all of, so the strict AND pass comes back
    // empty; the number keeps soft AND (07 §5 S1.3) from dropping a word, so
    // the rescue pass takes over.
    fireEvent.change(searchBox(), { target: { value: "concrete hydrology 2099" } });
    await waitFor(() => {
      expect(screen.queryByText("No exact match. Closest courses:")).not.toBeNull();
    });

    const withPreference = shownNames();
    expect(withPreference.length).toBeGreaterThan(0);
    expect(new Set(withPreference).size).toBe(withPreference.length);

    fireEvent.click(forMeToggle());
    expect(shownNames()).toEqual(withPreference);
  });

  it("explains the preference match through the existing MatchWhy line", async () => {
    const { container } = renderPrefPanel();
    await waitForRanking();
    const why = container.querySelector(".match-why");
    expect(why).not.toBeNull();
    // W9 (2026-09-22) dropped the "Description ·" field-label prefix: naming a
    // quoted snippet "Description" restates what the quote already shows, and
    // redundant on-screen labelling measurably lowers comprehension. The quote
    // itself — the part that actually explains the match — is unchanged.
    expect(why.textContent).not.toContain("Description");
    expect(why.textContent).toContain("unmanned aerial vehicles");
  });
});

// ── Ranking attribution on browse_searched (GitHub issue #124 W9) ────────────
//
// W7 shipped preference ranking on top of W2's 40-result cap and W3's sort
// dropdown, and none of the three left a trace on the event. A row that cannot
// say what ordered the list, what the student asked to order it by, or whether
// the cap hid the rest of it cannot be used to judge ranking quality — which is
// the number the October pilot is supposed to move.
//
// `sort_mode` and `result_cap_hit` originate in ResultList and reach this
// component's payload through the onViewState reporter; these cases are the
// end-to-end proof that the plumbing carries REAL values and not defaults.
describe("browse_searched — ranking attribution, unranked tenant", () => {
  const MANY = Array.from({ length: 45 }, (_, i) => ({
    code: `AE${5000 + i}`,
    name: `Course ${i}`,
    ec: 5,
    category: "ppd",
    quarters: [1],
    tags: [],
    type: "elective",
  }));

  const firstSearch = () => eventsOfType("browse_searched")[0][1];

  // rulesConfig stays {} here — ranked search off, so the legacy substring path
  // runs and nothing was ordered by BM25.
  it("attributes the legacy substring path to the catalogue, never to relevance", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "Aero" } });
    runDebounce();
    expect(firstSearch().ranking_mode).toBe("catalogue");
    expect(firstSearch().mode).toBe("legacy");
  });

  it("defaults sort_mode to the dropdown's own initial value", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "Aero" } });
    runDebounce();
    expect(firstSearch().sort_mode).toBe("bestMatch");
  });

  // The real sequence: the student sorts A-Z with an empty box, then searches.
  // The dropdown locks while a query is live, so the ONLY way this field is
  // ever non-default is if it survives that lock — which is the whole reason
  // it is reported from ResultList rather than read off the disabled control.
  it("carries the sort the student had chosen before searching", () => {
    renderPanel({ courses: MANY });
    fireEvent.change(screen.getByDisplayValue("Catalogue order"), { target: { value: "name" } });
    fireEvent.change(searchBox(), { target: { value: "Course" } });
    runDebounce();
    expect(firstSearch().sort_mode).toBe("name");
  });

  it("reports result_cap_hit true when the 40-result ceiling hid matches", () => {
    renderPanel({ courses: MANY });
    fireEvent.change(searchBox(), { target: { value: "Course" } });
    runDebounce();
    expect(firstSearch().result_count).toBe(45);
    expect(firstSearch().result_cap_hit).toBe(true);
  });

  it("reports result_cap_hit false when everything fit on screen", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "Aero" } });
    runDebounce();
    expect(firstSearch().result_cap_hit).toBe(false);
  });

  it("reports result_cap_hit false after the student expands past the ceiling", () => {
    renderPanel({ courses: MANY });
    fireEvent.change(searchBox(), { target: { value: "Course" } });
    runDebounce();
    fireEvent.click(screen.getByText("Show 40 more"));
    fireEvent.change(searchBox(), { target: { value: "Course 1" } });
    runDebounce();
    const events = eventsOfType("browse_searched");
    expect(events.at(-1)[1].result_cap_hit).toBe(false);
  });

  it("ships all three fields on every row, so no row is un-attributable", () => {
    renderPanel();
    fireEvent.change(searchBox(), { target: { value: "Aero" } });
    runDebounce();
    expect(firstSearch()).toMatchObject({
      ranking_mode: expect.any(String),
      sort_mode: expect.any(String),
      result_cap_hit: expect.any(Boolean),
    });
  });
});

// Runs against the REAL search engine on REAL timers, for the same reason the
// preference-ranking block above does: preferenceActive is computed from the
// built index, and a mocked one would let a wrong value pass.
describe("browse_searched — ranking attribution, ranked tenant", () => {
  const RANKED_COURSES = [
    {
      code: "PY100",
      name: "Ranked Course A",
      ec: 5,
      category: "ppd",
      quarters: [1],
      tags: [],
      type: "elective",
      desc: "Concrete structures and foundation engineering for civil works.",
    },
    {
      code: "PY200",
      name: "Ranked Course B",
      ec: 5,
      category: "ppd",
      quarters: [1],
      tags: [],
      type: "elective",
      desc: "Design and certification of unmanned aerial vehicles for urban logistics.",
    },
  ];

  const PROFILE = "Fly unmanned aerial vehicles\nurban logistics";

  beforeEach(() => {
    tenantState.rulesConfig = { search: { enabled: true } };
    vi.useRealTimers();
  });

  afterEach(() => {
    tenantState.rulesConfig = {};
  });

  async function waitForSearchEvent() {
    await waitFor(
      () => {
        expect(eventsOfType("browse_searched").length).toBeGreaterThan(0);
      },
      { timeout: 3000 }
    );
    return eventsOfType("browse_searched").at(-1)[1];
  }

  it("attributes a BM25-ranked query to relevance", async () => {
    render(
      <BrowseElectives
        courses={RANKED_COURSES}
        plan={[]}
        filterProfile={false}
        onFilterProfileToggle={() => {}}
        track=""
        profile=""
        _isTUDelft={true}
        _isTUM={false}
        onAdd={() => {}}
      />
    );
    // Wait for the index before typing: before it lands the hook reports the
    // legacy fallback, and the assertion would be about the wrong code path.
    await waitFor(() => {
      expect(screen.queryAllByText(/^Ranked Course [AB]$/)).toHaveLength(2);
    });
    fireEvent.change(searchBox(), { target: { value: "certification" } });
    const props = await waitForSearchEvent();
    expect(props.mode).toBe("strict");
    expect(props.ranking_mode).toBe("relevance");
  });

  // The blend: the query produced the hits, the profile permuted them. The row
  // says preference because that is the ordering the student actually saw, and
  // `mode` still records that a ranked query was behind it.
  it("attributes a query the For me ranking re-ordered to preference, not relevance", async () => {
    render(
      <BrowseElectives
        courses={RANKED_COURSES}
        plan={[]}
        filterProfile={false}
        onFilterProfileToggle={() => {}}
        track=""
        profile=""
        _isTUDelft={true}
        _isTUM={false}
        onAdd={() => {}}
        preferenceText={PROFILE}
      />
    );
    // Settle the preference pass before typing — B ahead of A is the re-order.
    await waitFor(() => {
      expect(screen.queryAllByText(/^Ranked Course [AB]$/).map((el) => el.textContent)[0]).toBe("Ranked Course B");
    });
    fireEvent.change(searchBox(), { target: { value: "engineering" } });
    const props = await waitForSearchEvent();
    expect(props.ranking_mode).toBe("preference");
  });

  // Intent is not effect: the toggle defaults ON, but with no profile text
  // there are no terms, nothing is re-ordered, and calling the row
  // "preference" would credit a ranking that never ran.
  it("does not claim preference when the student has no profile to rank by", async () => {
    render(
      <BrowseElectives
        courses={RANKED_COURSES}
        plan={[]}
        filterProfile={false}
        onFilterProfileToggle={() => {}}
        track=""
        profile=""
        _isTUDelft={true}
        _isTUM={false}
        onAdd={() => {}}
        preferenceText=""
      />
    );
    await waitFor(() => {
      expect(screen.queryAllByText(/^Ranked Course [AB]$/)).toHaveLength(2);
    });
    fireEvent.change(searchBox(), { target: { value: "certification" } });
    const props = await waitForSearchEvent();
    expect(props.ranking_mode).not.toBe("preference");
  });
});

// NEXT-STEPS item 6 (2026-09-25): after a confirmed "Change structure", the
// ready-made question about the moved courses is dropped into THIS search box
// — the same box AiSuggestButton sends with ✦ — instead of the deleted
// accordion's refine input. App passes it as `seedSearch` and clears it via
// `onSeedConsumed` so a later remount of Browse does not re-apply it.
describe("seedSearch — restructure question lands in the Browse search box", () => {
  const SEED = "I shortened my plan from 8 to 4 semesters. Is Structures (Sem 7 → Sem 3) still fine?";

  it("fills the box, focuses it, and reports the seed consumed", () => {
    const onSeedConsumed = vi.fn();
    renderPanel({ seedSearch: SEED, onSeedConsumed });
    expect(searchBox().value).toBe(SEED);
    expect(document.activeElement).toBe(searchBox());
    expect(onSeedConsumed).toHaveBeenCalledWith(null);
  });

  it("leaves the box alone without a seed", () => {
    renderPanel({ seedSearch: null, onSeedConsumed: vi.fn() });
    expect(searchBox().value).toBe("");
  });

  // The seeded question is not a search the student ran: carrying it into
  // browse_searched would log a paragraph as a zero-result query. An edit
  // makes it theirs, and from then on it is tracked like any other search.
  it("does not report the untouched seed as a search, but does once the student edits it", () => {
    renderPanel({ seedSearch: SEED, onSeedConsumed: vi.fn() });
    runDebounce();
    expect(eventsOfType("browse_searched")).toHaveLength(0);
    fireEvent.change(searchBox(), { target: { value: "structures" } });
    runDebounce();
    expect(eventsOfType("browse_searched")).toHaveLength(1);
  });
});

// P2.4 (browse-relevance spec §7): on TU Delft Browse closes; reopening it
// must bring back the filters it closed with.
describe("filters survive closing and reopening Browse", () => {
  function memoryStorage() {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  }
  function pickQ2() {
    fireEvent.click(screen.getByRole("button", { name: /^Filters/, expanded: false }));
    fireEvent.click(within(screen.getByText("QTR").closest("div")).getByRole("button", { name: /^Q2/ }));
  }
  beforeEach(() => vi.stubGlobal("sessionStorage", memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("restores under React.StrictMode too (dev mounts twice)", () => {
    const strict = (extra) =>
      render(
        <StrictMode>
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
            rememberFilters={true}
            {...extra}
          />
        </StrictMode>
      );
    const first = strict();
    pickQ2();
    first.unmount();
    strict();
    expect(screen.queryByText("Structures")).toBeNull();
  });

  it("restores the semester filter after an unmount and remount", () => {
    const first = renderPanel({ rememberFilters: true });
    pickQ2();
    expect(screen.queryByText("Structures")).toBeNull();
    first.unmount();
    renderPanel({ rememberFilters: true });
    expect(screen.queryByText("Structures")).toBeNull();
    expect(screen.getByText("Propulsion")).toBeTruthy();
  });

  it("without rememberFilters (TUM, always open) nothing is restored", () => {
    const first = renderPanel();
    pickQ2();
    first.unmount();
    renderPanel();
    expect(screen.getByText("Structures")).toBeTruthy();
  });

  it("the Plan B panel neither restores nor saves", () => {
    const first = renderPanel({ panel: "b", rememberFilters: true });
    pickQ2();
    first.unmount();
    renderPanel({ panel: "b", rememberFilters: true });
    expect(screen.getByText("Structures")).toBeTruthy();
  });
});
