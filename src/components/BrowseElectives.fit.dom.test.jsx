// @vitest-environment jsdom
//
// Browse "Will it count?" (docs/plans/2026-10-01-browse-relevance-spec.md §6)
// through the real panel: the fit line on cards, the "Best fit" default order,
// flag-off rendering nothing new, and the Plan B panel never getting fits.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import tumConfig from "../../scripts/catalogues/tum.config.json";
import { mkPlanEntry } from "../lib/planHelpers.js";
import { runValidation } from "../lib/validation.js";
import { BrowseElectives } from "./BrowseElectives.jsx";

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

const TUM = tumConfig.rulesConfig;

function course(code, name, tracks, { category = "mastermodule", ec = 5 } = {}) {
  return { code, name, ec, quarters: [1, 3], span: 1, category, tracks, prereqs: [], type: "elective" };
}
// Catalogue order puts the course that closes nothing first.
const COURSES = [
  course("K1", "Key Skills Seminar", [], { category: "other", ec: 3 }),
  course("G1", "Overall System Design", ["GESAMT"]),
  course("P1", "Rocket Propulsion", ["ANTRIEB"]),
];
// The plan already covers GESAMT, so only P1 closes an open column.
const PLAN = [mkPlanEntry(course("G0", "Aircraft Design", ["GESAMT"]), { isTUM: true })];

function fitContext(plan = PLAN) {
  return {
    plan,
    before: runValidation(plan, TUM),
    rulesConfig: TUM,
    splitCodes: [],
    makeEntry: (c, targetQ) => mkPlanEntry(c, { isTUM: true, targetQ }),
  };
}

function renderPanel(extra = {}) {
  return render(
    <BrowseElectives
      courses={COURSES}
      plan={PLAN}
      filterProfile={false}
      onFilterProfileToggle={() => {}}
      track=""
      profile=""
      _isTUDelft={false}
      _isTUM={true}
      onAdd={() => {}}
      {...extra}
    />
  );
}

const cardNames = () =>
  screen.getAllByText(/^(Key Skills Seminar|Overall System Design|Rocket Propulsion)$/).map((n) => n.textContent);

afterEach(cleanup);

describe("Browse fit line", () => {
  it("flag off (no fitContext): no fit line, catalogue order, no Best fit label", () => {
    renderPanel();
    expect(screen.queryByText(/Counts toward/)).toBeNull();
    expect(screen.queryByDisplayValue("Best fit")).toBeNull();
    expect(cardNames()).toEqual(["Key Skills Seminar", "Overall System Design", "Rocket Propulsion"]);
  });

  it("flag on: names the column a course closes and the EC left", () => {
    renderPanel({ fitContext: fitContext() });
    expect(screen.getByText("Counts toward Propulsion Systems · 0 EC left")).toBeTruthy();
  });

  it("flag on, empty box: the default sort reads Best fit and lifts the gap-closing course", () => {
    renderPanel({ fitContext: fitContext() });
    expect(screen.getByDisplayValue("Best fit")).toBeTruthy();
    expect(cardNames()[0]).toBe("Rocket Propulsion");
    // Re-orders, never filters.
    expect(cardNames()).toHaveLength(COURSES.length);
  });

  it("keeps Add enabled on every card, whatever the fit says", () => {
    renderPanel({ fitContext: fitContext() });
    for (const button of screen.getAllByRole("button", { name: "+ Add" })) expect(button.disabled).toBe(false);
  });

  it("the Plan B panel gets no fit lines even when a context is passed", () => {
    renderPanel({ fitContext: fitContext(), panel: "b" });
    expect(screen.queryByText(/Counts toward/)).toBeNull();
    expect(screen.queryByDisplayValue("Best fit")).toBeNull();
  });
});
