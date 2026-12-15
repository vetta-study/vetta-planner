// @vitest-environment jsdom
//
// Browse reason shelves (docs/plans/2026-10-01-browse-relevance-spec.md §7,
// P2.1) through the real panel: off by default, shown only on the untouched
// view, See all applies the shelf's own filter, Plan B never shows them.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowseElectives } from "./BrowseElectives.jsx";

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

const flags = vi.hoisted(() => ({ shelves: true }));
vi.mock("../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _browseShelves() {
      return flags.shelves;
    },
    get _hydratedRulesConfig() {
      return { quarterOverloadEC: 35, minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12 };
    },
  };
});

const COURSES = [
  { code: "AE1000", name: "Aerodynamics", ec: 5, category: "ppd", quarters: [1, 2], tags: [], type: "elective" },
  { code: "AE2000", name: "Structures", ec: 4, category: "me", quarters: [1], tags: [], type: "elective" },
  { code: "AE3000", name: "Propulsion", ec: 5, category: "ppd", quarters: [2], tags: [], type: "elective" },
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

afterEach(() => {
  cleanup();
  flags.shelves = true;
});

describe("Browse reason shelves", () => {
  it("flag off: no shelves at all", () => {
    flags.shelves = false;
    renderPanel();
    expect(screen.queryByTestId("browse-shelves")).toBeNull();
  });

  it("flag on, untouched view: shows the PPD gap shelf with only PPD courses", () => {
    renderPanel();
    const shelf = screen.getByRole("region", { name: "Closes your gap: PPD" });
    expect(within(shelf).getByText("Aerodynamics")).toBeTruthy();
    expect(within(shelf).getByText("Propulsion")).toBeTruthy();
    expect(within(shelf).queryByText("Structures")).toBeNull();
  });

  it("See all applies the shelf's filter to the list and hides the shelves", () => {
    renderPanel();
    const shelf = screen.getByRole("region", { name: "Closes your gap: PPD" });
    fireEvent.click(within(shelf).getByRole("button", { name: "See all" }));
    expect(screen.queryByTestId("browse-shelves")).toBeNull();
    expect(screen.queryByText("Structures")).toBeNull();
  });

  it("a typed query hides the shelves", () => {
    renderPanel();
    fireEvent.change(screen.getByPlaceholderText("Search names, codes, tags, descriptions..."), {
      target: { value: "aero" },
    });
    expect(screen.queryByTestId("browse-shelves")).toBeNull();
  });

  it("an Add on the semester-with-room shelf targets that semester", () => {
    const onAdd = vi.fn(() => null);
    renderPanel({ onAdd });
    const room = screen.getByRole("region", { name: /with room$/ });
    fireEvent.click(within(room).getAllByRole("button", { name: "+ Add" })[0]);
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ code: "AE1000" }), undefined, 1);
  });

  it("the Plan B panel never shows shelves", () => {
    renderPanel({ panel: "b" });
    expect(screen.queryByTestId("browse-shelves")).toBeNull();
  });
});
