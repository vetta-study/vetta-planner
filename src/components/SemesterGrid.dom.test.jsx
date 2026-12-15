// @vitest-environment jsdom
//
// The period-column CHROME, which nothing in src/ asserted on before Stage 0
// (docs/plans/2026-09-22-w12-browse-keeps-grid.md §7.8): not `q-card`, not
// `grid2`/`grid4`, not the "High workload" notice. A green suite after a
// refactor of the band call pattern therefore proved almost nothing about
// what a student actually sees, so these ship WITH Stage 0 rather than after.
//
// Also owns the 0c regression: SemesterGrid used to read `qSubN[q-1]` — the
// tenant's CALENDAR array indexed by the student's own column number — so a
// spring-intake student saw one season label in Plan A (offset-aware) and a
// different one here and in Compare.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ecChipLabel } from "../lib/quarterBands.js";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { SemesterGrid } from "./SemesterGrid.jsx";

// The one figure bandFor reads. TUM: quarterOverloadEC 35, no planStructure
// block -> baseCount 4 -> scale 1 -> ok 20-35, heavy from 33.
const TUM_RULES = { quarterOverloadEC: 35, quarterUnderloadEC: 25 };
// Non-TUM keeps the 12-19 band, heavy from 17, cap at 19.
const DELFT_RULES = { quarterOverloadEC: 19, quarterUnderloadEC: 12 };

const DELFT_SUBLABELS = ["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"];

function asTUM() {
  hydrateTenantConfig({ slug: "tum", rulesConfig: TUM_RULES, displayConfig: {}, featureFlags: {} });
}

function asDelft() {
  hydrateTenantConfig({
    slug: "tudelft",
    rulesConfig: DELFT_RULES,
    displayConfig: { termScheme: { subLabels: DELFT_SUBLABELS } },
    featureFlags: {},
  });
}

function entry(code, ec, q, type) {
  return {
    course: { code, name: `${code} course`, ec, quarters: [q], span: 1, type: type || "elective" },
    assignedQ: q,
  };
}

function mount(props) {
  return render(
    <SemesterGrid
      plan={[]}
      qNums={[1, 2]}
      conflicts={[]}
      catalogue={[]}
      periodCount={4}
      rules={TUM_RULES}
      onRemove={() => {}}
      onChangeQ={() => {}}
      {...props}
    />
  );
}

afterEach(cleanup);

describe("SemesterGrid — the column shell", () => {
  beforeEach(asTUM);

  // index.html:171 is `@media(max-width:700px){.q-card{padding:10px!important}}`.
  // A column without the class keeps 14px padding on a phone while every
  // sibling column tightens — exactly the live defect Stage 0b fixed in
  // App.jsx's TUM Year-2 grid.
  it("puts q-card on every column, which is what carries the phone padding rule", () => {
    const { container } = mount({ qNums: [1, 2] });
    expect(container.querySelectorAll(".q-card")).toHaveLength(2);
  });

  it("picks the grid class from the number of periods, not the tenant", () => {
    const two = mount({ qNums: [1, 2] });
    expect(two.container.querySelector(".grid2")).toBeTruthy();
    cleanup();
    const four = mount({ qNums: [1, 2, 3, 4] });
    expect(four.container.querySelector(".grid4")).toBeTruthy();
    cleanup();
    // Any other length falls back to the data-cols-driven .grid-dyn
    // (index.html:59), so a 3-period structure is not a new CSS class.
    const three = mount({ qNums: [1, 2, 3] });
    expect(three.container.querySelector(".grid-dyn")?.getAttribute("data-cols")).toBe("3");
  });
});

describe("SemesterGrid — the EC chip comes from quarterBands, not a local ternary", () => {
  it("renders exactly the string ecChipLabel produces, ✓ prefix and all", () => {
    asTUM();
    mount({ plan: [entry("A", 25, 1)], qNums: [1, 2], rules: TUM_RULES });
    expect(screen.getByText(ecChipLabel(25, { ok: true }))).toBeTruthy();
    expect(screen.getByText("✓ 25.0 EC")).toBeTruthy();
    // The empty second period keeps the unprefixed form.
    expect(screen.getByText("0.0 EC")).toBeTruthy();
  });

  it("warns below the band rather than silently reading ok", () => {
    asTUM();
    mount({ plan: [entry("A", 5, 1)], qNums: [1, 2], rules: TUM_RULES });
    expect(screen.getByText("⚠ 5.0 EC")).toBeTruthy();
  });
});

describe("SemesterGrid — the workload notice", () => {
  it("nags at TUM's heavy threshold (33) and stays quiet just below it", () => {
    asTUM();
    mount({ plan: [entry("A", 32, 1)], qNums: [1, 2], rules: TUM_RULES });
    expect(screen.queryByText("High workload semester")).toBeNull();
    cleanup();
    mount({ plan: [entry("A", 33, 1)], qNums: [1, 2], rules: TUM_RULES });
    expect(screen.getByText("High workload semester")).toBeTruthy();
  });

  // tenantFlags.js:667, owner decision 2026-08-22: compulsory EC the student
  // cannot move does not earn an amber nudge. SemesterGrid passes no pinned
  // map, so this is quarterBands' immovableEcInQuarter fallback doing the work
  // the inline call used to do.
  it("withholds the nudge when compulsory courses alone reach the threshold", () => {
    asTUM();
    mount({ plan: [entry("C1", 20, 1, "core"), entry("C2", 13, 1, "profile")], qNums: [1, 2], rules: TUM_RULES });
    expect(screen.getByText("✓ 33.0 EC")).toBeTruthy();
    expect(screen.queryByText("High workload semester")).toBeNull();
  });

  it("calls it a quarter, and flags the hard cap, on a non-TUM tenant", () => {
    asDelft();
    mount({ plan: [entry("A", 18, 1)], qNums: [1, 2, 3, 4], rules: DELFT_RULES });
    expect(screen.getByText("High workload quarter")).toBeTruthy();
    cleanup();
    mount({ plan: [entry("A", 21, 1)], qNums: [1, 2, 3, 4], rules: DELFT_RULES });
    expect(screen.getByText("Exceeds 19 EC cap")).toBeTruthy();
  });
});

// Stage 0c. The sublabel array describes the TENANT'S CALENDAR, so it is
// indexed by the calendar slot the student's column lands in — not by the
// column number. At offset 0 the two coincide, which is why this went unseen.
describe("SemesterGrid — the sublabel follows the intake offset", () => {
  beforeEach(asDelft);

  it("is byte-identical to the old qSubN[q-1] read at offset 0", () => {
    const { container } = mount({ qNums: [1, 2, 3, 4], rules: DELFT_RULES });
    const cards = container.querySelectorAll(".q-card");
    DELFT_SUBLABELS.forEach((label, i) => {
      expect(within(cards[i]).getByText(label)).toBeTruthy();
    });
  });

  it("shifts the season by the offset while the column keeps its own number", () => {
    // catalogueSlotOf(s, 4, 2) = ((s-1+2) % 4) + 1, so column 1 lands in slot 3.
    const { container } = mount({ qNums: [1, 2, 3, 4], rules: DELFT_RULES, offset: 2 });
    const cards = container.querySelectorAll(".q-card");
    expect(within(cards[0]).getByText(DELFT_SUBLABELS[2])).toBeTruthy();
    expect(within(cards[1]).getByText(DELFT_SUBLABELS[3])).toBeTruthy();
    expect(within(cards[2]).getByText(DELFT_SUBLABELS[0])).toBeTruthy();
    expect(within(cards[3]).getByText(DELFT_SUBLABELS[1])).toBeTruthy();
  });
});
