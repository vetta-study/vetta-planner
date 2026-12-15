// @vitest-environment jsdom
//
// DOM tests for the "What I still need" gap picker (GitHub issue #124 W5).
//
// The constraints driving these come from the real `computePlanConstraints()`
// rather than a fabricated object, so the rows rendered here are the rows a
// student with that plan actually sees. What is asserted is the component's
// only two jobs: never choose a gap for the student, and apply the filter
// state gaps.js returned without editing it.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contrastOnWhite } from "../../lib/theme.js";
import { computePlanConstraints } from "../../lib/validation.js";
import { FilterBar } from "./FilterBar.jsx";

// jsdom serialises an inline colour as "rgb(r, g, b)"; contrastOnWhite takes hex.
function rgbToHex(value) {
  const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(value || "");
  if (!m) return "#000000";
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
}

const COURSES = [
  { code: "ERG1", name: "Supplementary A", ec: 6, category: "ergaenzungen", quarters: [1, 2], type: "elective" },
  { code: "LAB1", name: "Lab A", ec: 8, category: "hochschulpraktika", quarters: [1], type: "elective" },
  { code: "PPD1", name: "Ethics", ec: 5, category: "ppd", quarters: [1], type: "elective" },
];

const RULES_PPD = { minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12 };
const RULES_BUCKETS = {
  minTotalEC: 20,
  maxTotalEC: 30,
  categoryMinimums: [
    { category: "ergaenzungen", label: "Supplementary modules", min: 9 },
    { category: "hochschulpraktika", label: "Lab courses", min: 8 },
  ],
};

function constraintsFor(rules, plan = []) {
  return computePlanConstraints(plan, rules, COURSES, [], new Set(), 4);
}

// Every setter the picker can call, so a test can assert the full state it
// applied rather than only the one field it cares about.
function setters() {
  return {
    setFQ: vi.fn(),
    setFEC: vi.fn(),
    setFCat: vi.fn(),
    setFCol: vi.fn(),
    setFAssess: vi.fn(),
    setFilterPPD: vi.fn(),
    setFilterME: vi.fn(),
    setFilterAerospace: vi.fn(),
    setFiltersOpen: vi.fn(),
    markFilter: vi.fn(),
  };
}

function renderBar(extra = {}) {
  const s = extra.spies || setters();
  render(
    <FilterBar
      search=""
      setSearch={() => {}}
      _isTUDelft={false}
      _isTUM={false}
      filterPPD={false}
      filterME={false}
      filterProfile={false}
      onFilterProfileToggle={() => {}}
      filterAerospace={false}
      filtersOpen={false}
      activeHiddenFilterCount={0}
      hasAnyActiveFilter={false}
      resetAllFilters={() => {}}
      fQ={0}
      categoryOptions={[]}
      fCat=""
      _columns={[]}
      fCol=""
      ecOptions={[0]}
      fEC={0}
      fAssess=""
      planConstraints={null}
      {...s}
      {...extra}
    />
  );
  return s;
}

function gapButton(name) {
  return screen.getByRole("button", { name });
}

afterEach(cleanup);

describe("FilterBar — the gap control degrades to nothing", () => {
  it("renders no button at all when the constraints prop is not wired", () => {
    renderBar();
    expect(screen.queryByRole("button", { name: /What I still need/ })).toBeNull();
  });

  it("renders no button when the plan has nothing outstanding", () => {
    renderBar({ planConstraints: constraintsFor({ minTotalEC: 0, maxTotalEC: 65 }) });
    expect(screen.queryByRole("button", { name: /What I still need/ })).toBeNull();
    expect(screen.queryByRole("list", { name: "What I still need" })).toBeNull();
  });
});

describe("FilterBar — the picker lists the gaps and never picks one", () => {
  it("shows the gap count and opens a row per gap, collapsed by default", () => {
    renderBar({ planConstraints: constraintsFor(RULES_PPD) });
    const toggle = gapButton("What I still need (2)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("list", { name: "What I still need" })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const rows = screen.getByRole("list", { name: "What I still need" }).querySelectorAll("button");
    // Both gaps are offered — with two open, there is no correct silent choice.
    expect([...rows].map((r) => r.textContent)).toEqual(["PPD needs 4 more EC", "Your plan needs 60 more EC"]);
  });

  it("applies no filter merely by opening the picker", () => {
    const s = renderBar({ planConstraints: constraintsFor(RULES_PPD) });
    fireEvent.click(gapButton("What I still need (2)"));
    for (const fn of [s.setFCat, s.setFilterPPD, s.setFQ, s.markFilter]) expect(fn).not.toHaveBeenCalled();
  });

  it("lists one row per unmet category bucket, labelled from the tenant's own rules", () => {
    renderBar({
      planConstraints: constraintsFor(RULES_BUCKETS),
      categoryOptions: ["ergaenzungen", "hochschulpraktika"],
    });
    fireEvent.click(gapButton("What I still need (3)"));
    const rows = [...screen.getByRole("list", { name: "What I still need" }).querySelectorAll("button")];
    expect(rows.map((r) => r.textContent)).toEqual([
      "Supplementary modules needs 9 more EC",
      "Lab courses needs 8 more EC",
      "Your plan needs 20 more EC",
    ]);
  });

  it("hides a bucket the student cannot browse into", () => {
    renderBar({ planConstraints: constraintsFor(RULES_BUCKETS), categoryOptions: ["ergaenzungen"] });
    fireEvent.click(gapButton("What I still need (2)"));
    expect(screen.queryByText("Lab courses needs 8 more EC")).toBeNull();
  });
});

describe("FilterBar — applying a gap", () => {
  it("pushes the whole filter state through the parent's setters", () => {
    const s = renderBar({
      planConstraints: constraintsFor(RULES_BUCKETS),
      categoryOptions: ["ergaenzungen", "hochschulpraktika"],
    });
    fireEvent.click(gapButton("What I still need (3)"));
    fireEvent.click(gapButton("Lab courses needs 8 more EC"));

    expect(s.setFCat).toHaveBeenCalledWith("hochschulpraktika");
    // Every other facet is cleared, so the bucket is not half-hidden by a
    // pill the student set earlier.
    expect(s.setFQ).toHaveBeenCalledWith(0);
    expect(s.setFEC).toHaveBeenCalledWith(0);
    expect(s.setFCol).toHaveBeenCalledWith("");
    expect(s.setFAssess).toHaveBeenCalledWith("");
    expect(s.setFilterPPD).toHaveBeenCalledWith(false);
    expect(s.setFilterME).toHaveBeenCalledWith(false);
    expect(s.setFilterAerospace).toHaveBeenCalledWith(false);
  });

  it("flips the PPD toggle for a PPD-band gap", () => {
    const s = renderBar({ planConstraints: constraintsFor(RULES_PPD) });
    fireEvent.click(gapButton("What I still need (2)"));
    fireEvent.click(gapButton("PPD needs 4 more EC"));
    expect(s.setFilterPPD).toHaveBeenCalledWith(true);
    expect(s.setFCat).toHaveBeenCalledWith("");
  });

  it("reports one analytics event for the whole multi-facet change", () => {
    const s = renderBar({ planConstraints: constraintsFor(RULES_PPD) });
    fireEvent.click(gapButton("What I still need (2)"));
    fireEvent.click(gapButton("PPD needs 4 more EC"));
    expect(s.markFilter.mock.calls).toEqual([["gap", "ppd"]]);
  });

  it("closes the picker and reveals the pill row so the new filter is visible", () => {
    const s = renderBar({ planConstraints: constraintsFor(RULES_PPD) });
    const toggle = gapButton("What I still need (2)");
    fireEvent.click(toggle);
    fireEvent.click(gapButton("PPD needs 4 more EC"));
    expect(screen.queryByRole("list", { name: "What I still need" })).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(s.setFiltersOpen).toHaveBeenCalledWith(true);
  });
});

describe("FilterBar — phone-width affordances", () => {
  it("keeps the toggle and every gap row at a 44px minimum touch target", () => {
    renderBar({ planConstraints: constraintsFor(RULES_PPD) });
    const toggle = gapButton("What I still need (2)");
    expect(toggle.style.minHeight).toBe("44px");
    fireEvent.click(toggle);
    const rows = [...screen.getByRole("list", { name: "What I still need" }).querySelectorAll("button")];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.style.minHeight).toBe("44px");
  });

  // The phone layout of this row lives in index.html's max-width:700px block,
  // not in the inline styles, because it has to override them. These two class
  // names are the only handle it has: rename one here and the phone rules go
  // silently dead, which is exactly the bug that shipped on 2026-09-15.
  it("exposes the class hooks index.html's phone rules target", () => {
    renderBar({ onOpenCustom: () => {} });
    const custom = screen.getByRole("button", { name: /Custom course/ });
    expect(custom.className).toBe("browse-custom-btn");
    expect(custom.closest(".browse-filterbar")).not.toBeNull();

    const html = readFileSync(resolve("index.html"), "utf8");
    const phone = html.split("@media(max-width:700px)")[1].split("@media")[0];
    for (const sel of [".browse-filterbar>input", ".browse-filterbar>button", ".browse-custom-btn"]) {
      expect(phone).toContain(sel);
    }
  });
});

describe("FilterBar — one active style for every filter group", () => {
  // Each group used to pass its own activeColor into pillState — cyan for
  // quarter, purple for category/column/profile, green for assessment — so
  // "this filter is on" meant four different colours, and the purple/green
  // ones read as the category identity they were borrowed from.
  function renderChips() {
    return renderBar({
      _isTUM: true,
      filtersOpen: true,
      categoryOptions: ["ergaenzungen", "hochschulpraktika"],
      facetCounts: {
        quarter: { 0: 3, 1: 2 },
        category: { "": 3, ergaenzungen: 1, hochschulpraktika: 1 },
        assessment: { "": 3, exam: 2 },
        ec: { 0: 3, 5: 1 },
      },
    });
  }

  it("paints the active Category chip exactly like the active Quarter chip", () => {
    renderChips();
    // Both groups' "All" option is the selected one at these defaults.
    const actives = screen.getAllByRole("button", { name: /^All/ });
    expect(actives.length).toBeGreaterThanOrEqual(2);
    const fills = new Set(actives.map((b) => b.style.backgroundColor));
    expect(fills.size).toBe(1);
    // …and it is the AA-safe brand fill, not P.cyan (#00A6D6, white at 2.83:1).
    expect([...fills][0]).not.toBe("rgb(0, 166, 214)");
    expect(contrastOnWhite(rgbToHex([...fills][0]))).toBeGreaterThanOrEqual(4.5);
  });

  it("puts no purple or green on an active chip — category identity is not a control colour", () => {
    renderChips();
    for (const b of screen.getAllByRole("button", { name: /^All/ })) {
      expect(b.style.backgroundColor).not.toBe("rgb(123, 63, 160)"); // P.purple / planB
      expect(b.style.backgroundColor).not.toBe("rgb(111, 122, 0)"); // P.green (mist)
      expect(b.style.backgroundColor).not.toBe("rgb(13, 155, 106)"); // P.green (default)
    }
  });
});

// ── Phone compaction (.browse-filterbar-extra) ────────────────────────────
//
// The fold itself is a media query in index.html and jsdom applies no
// stylesheet, so what is pinned here is the CONTRACT the CSS keys on: the
// secondary controls sit inside a `.browse-filterbar-extra` wrapper, that
// wrapper carries `is-open` exactly when the Filters disclosure is open, and
// the Filters button changes colour while a folded filter is active. Get any
// of those wrong and the phone rule silently matches nothing while every
// assertion about the buttons themselves still passes.
describe("FilterBar — secondary controls are foldable at phone width", () => {
  function wrappers() {
    return document.querySelectorAll(".browse-filterbar-extra");
  }

  it("wraps the tenant toggles, gap picker, reset and custom-course button", () => {
    renderBar({
      _isTUDelft: true,
      hasAnyActiveFilter: true,
      onOpenCustom: () => {},
      planConstraints: constraintsFor(RULES_PPD),
    });
    const groups = wrappers();
    expect(groups.length).toBe(2);
    const inside = (name) => [...groups].some((g) => g.contains(screen.getByRole("button", { name })));
    expect(inside(/PPD only/)).toBe(true);
    expect(inside(/What I still need/)).toBe(true);
    expect(inside(/Reset filters/)).toBe(true);
    expect(inside(/Custom course/)).toBe(true);
  });

  it("leaves the search box, ✦ and the Filters toggle OUT of the fold", () => {
    renderBar({ _isTUDelft: true, onOpenCustom: () => {} });
    const groups = [...wrappers()];
    const filters = screen.getByRole("button", { name: /Filters/ });
    expect(groups.some((g) => g.contains(filters))).toBe(false);
    expect(groups.some((g) => g.contains(screen.getByRole("searchbox")))).toBe(false);
  });

  it("marks the wrapper is-open only while the Filters disclosure is open", () => {
    renderBar({ _isTUDelft: true, filtersOpen: false });
    expect([...wrappers()].every((g) => g.classList.contains("is-open"))).toBe(false);
    cleanup();
    renderBar({ _isTUDelft: true, filtersOpen: true });
    expect([...wrappers()].every((g) => g.classList.contains("is-open"))).toBe(true);
  });

  it("tints the Filters button when a folded filter is on, so its state is not invisible", () => {
    renderBar({ hasAnyActiveFilter: false });
    const off = screen.getByRole("button", { name: /Filters/ }).style.backgroundColor;
    cleanup();
    renderBar({ hasAnyActiveFilter: true });
    const on = screen.getByRole("button", { name: /Filters/ }).style.backgroundColor;
    expect(on).not.toBe(off);
  });
});

// ── Secondary pill row: one group per row, EC carries its unit ───────────
//
// Founder-reported bug: QTR and EC used to share a line (EC's chips visibly
// narrower and squeezed) while ASSESSMENT got a line to itself — which group
// shared a row depended on viewport width, not on anything semantic. The fix
// stacks every facet group in its own row unconditionally
// (flexDirection:"column" on the shared container), so the grouping is fixed
// layout rather than something that happens to work at one width. Also fixed
// in the same pass: the EC chips had no unit ("2 (11)"), and no horizontal
// padding at all (unlike every other group), which is what made them read as
// squeezed next to QTR.
describe("FilterBar — the secondary pill row groups QTR/EC/ASSESSMENT consistently", () => {
  function renderPillRow(extra = {}) {
    return renderBar({
      filtersOpen: true,
      ecOptions: [0, 2, 3, 4, 5],
      fEC: 0,
      facetCounts: {
        quarter: { 0: 120, 1: 42, 2: 33, 3: 52, 4: 31 },
        ec: { 0: 120, 2: 11, 3: 31, 4: 24, 5: 47 },
        assessment: { "": 120, exam: 111, noexam: 76 },
      },
      ...extra,
    });
  }

  it("stacks QTR, EC and ASSESSMENT one group per row — never two groups sharing a line", () => {
    renderPillRow();
    const qtrLabel = screen.getByText("QTR");
    const ecLabel = screen.getByText("EC");
    const assessLabel = screen.getByText("ASSESSMENT");
    // Each group label's immediate parent is the group's own flex row...
    const qtrRow = qtrLabel.parentElement;
    const ecRow = ecLabel.parentElement;
    const assessRow = assessLabel.parentElement;
    // ...and those three rows share one parent laid out as a column, so no
    // two of them can ever land on the same visual line regardless of width.
    const panel = qtrRow.parentElement;
    expect(ecRow.parentElement).toBe(panel);
    expect(assessRow.parentElement).toBe(panel);
    expect(panel.style.flexDirection).toBe("column");
    // The three groups are also three distinct rows, not one shared row.
    expect(new Set([qtrRow, ecRow, assessRow]).size).toBe(3);
  });

  it("labels the EC chips with their unit, matching the existing '{ec} EC' pattern", () => {
    renderPillRow();
    const ecGroup = within(screen.getByText("EC").parentElement);
    // "2 (11)" would be ambiguous; "2 EC (11)" reads as "2 EC, 11 courses".
    expect(ecGroup.getByRole("button", { name: "2 EC (11)" })).not.toBeNull();
    expect(ecGroup.getByRole("button", { name: "3 EC (31)" })).not.toBeNull();
    expect(ecGroup.getByRole("button", { name: "4 EC (24)" })).not.toBeNull();
    expect(ecGroup.getByRole("button", { name: "5 EC (47)" })).not.toBeNull();
    // The "All" option is not relabelled to "0 EC" — QTR has its own "All
    // (120)" chip too, so this has to stay scoped to the EC group.
    expect(ecGroup.getByRole("button", { name: "All (120)" })).not.toBeNull();
  });

  it("labels the EC chips 'up to N' when the browseEcUpTo flag is on (P2.4)", () => {
    renderPillRow({ ecUpTo: true });
    const ecGroup = within(screen.getByText("EC").parentElement);
    expect(ecGroup.getByRole("button", { name: "≤ 2 EC (11)" })).not.toBeNull();
  });

  it("keeps every EC chip at a 44px minimum tap target in both dimensions", () => {
    renderPillRow();
    const chip = screen.getByRole("button", { name: "2 EC (11)" });
    expect(chip.style.minHeight).toBe("44px");
    expect(chip.style.minWidth).toBe("44px");
  });

  // Founder report, 2026-09-22: "the numbers barely stay in there". The EC
  // pills were the tightest in the panel, so FACET_PILL now sets one type size
  // and one padding for every group — which only stays true if something
  // compares the groups to each other rather than checking EC on its own.
  // Phone width is reasoned from these values plus the row's flexWrap, not
  // measured: nothing here renders at a real viewport.
  it("gives QTR, EC and ASSESSMENT chips identical type and padding", () => {
    renderPillRow();
    const qtr = screen.getByRole("button", { name: "Q1 (42)" });
    const ec = screen.getByRole("button", { name: "2 EC (11)" });
    const assess = screen.getByRole("button", { name: "Has an exam (111)" });
    for (const chip of [qtr, ec, assess]) {
      // 11px is DESIGN.md's chip/meta step; 10px is what read as cramped.
      expect(chip.style.fontSize).toBe("11px");
      expect(chip.style.padding).toBe("0px 12px");
      expect(chip.style.minHeight).toBe("44px");
      expect(chip.style.minWidth).toBe("44px");
    }
  });

  it("leaves every group's chips reachable and independently clickable", () => {
    const s = renderPillRow();
    fireEvent.click(screen.getByRole("button", { name: "Q1 (42)" }));
    expect(s.setFQ).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "3 EC (31)" }));
    expect(s.setFEC).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByRole("button", { name: "Has an exam (111)" }));
    expect(s.setFAssess).toHaveBeenCalledWith("exam");
    // P0.1: the second pill is "No exam" and sends "noexam" (was "project").
    fireEvent.click(screen.getByRole("button", { name: "No exam (76)" }));
    expect(s.setFAssess).toHaveBeenCalledWith("noexam");
  });
});

describe("FilterBar — no em dash in the controls a student reads", () => {
  it("renders none", () => {
    renderBar({
      _isTUDelft: true,
      hasAnyActiveFilter: true,
      onOpenCustom: () => {},
      planConstraints: constraintsFor(RULES_PPD),
    });
    expect(document.body.textContent).not.toMatch(/—/);
  });
});
