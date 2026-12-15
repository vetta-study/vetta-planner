// @vitest-environment jsdom
//
// IDE pilot spec S6 + S8.5 (docs/plans/2026-09-23-ide-tenant.md): the
// checklist rows and PDF remarks for a graduation project placed too early
// and for another programme's course. A placement finding WITHOUT an
// earliestPeriod — the only kind tum/tum-sandbox/tudelft can produce — keeps
// rendering nothing, exactly as before.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlanChecklist } from "./PlanChecklist.jsx";
import { ValidationReport } from "./ValidationReport.jsx";

const layout = vi.hoisted(() => ({ year: true }));
vi.mock("../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isYearLayout: () => layout.year,
    periodDisplayLabel: (p) => `Y${Math.ceil(p / 4)} Q${((p - 1) % 4) + 1}`,
  };
});

afterEach(cleanup);

const placement = (items) => ({
  type: "placement_out_of_range",
  severity: "warning",
  blocking: false,
  items,
  data: { maxQuarter: 8, quarterLabel: "Q" },
});
const notOpen = {
  type: "not_open_to_track",
  severity: "warning",
  blocking: false,
  items: [{ code: "IDEM2100-25", name: "IPD studio" }],
  data: { trackCode: "DFI" },
};
const validation = (findings) => ({
  findings,
  summary: "Mandatory requirements satisfied. Advisory remarks: x.",
  hasBlockingErrors: false,
  gate: { status: "acknowledge" },
});

describe("PlanChecklist — IDE rows", () => {
  it("names a graduation project placed too early, in Y/Q terms", () => {
    render(
      <PlanChecklist
        liveValidation={validation([placement([{ code: "IDEM1001", assignedQ: 3, lastQ: 4, earliestPeriod: 7 }])])}
      />
    );
    expect(screen.getByText("IDEM1001 cannot start in Y1 Q3 (earliest: Y2 Q3)")).toBeTruthy();
  });

  it("names another programme's course", () => {
    render(<PlanChecklist liveValidation={validation([notOpen])} />);
    expect(
      screen.getByText(
        "IDEM2100-25 belongs to another programme and cannot count towards yours (TER Appendix 1 Art. 5.3)"
      )
    ).toBeTruthy();
  });

  it("zero change: an out-of-range placement without earliestPeriod renders no row", () => {
    layout.year = false;
    const { container } = render(
      <PlanChecklist liveValidation={validation([placement([{ code: "AE4130", assignedQ: 3, lastQ: 3 }])])} />
    );
    expect(container.textContent).not.toMatch(/cannot start/);
    layout.year = true;
  });
});

describe("ValidationReport — IDE remarks", () => {
  it("adds a remark for a graduation project placed too early", () => {
    render(
      <ValidationReport
        validation={validation([placement([{ code: "IDEM1001", assignedQ: 3, lastQ: 4, earliestPeriod: 7 }])])}
        advisory
      />
    );
    const block = screen.getByTestId("finding-placement");
    expect(block.textContent).toMatch(/Placed Too Early/i);
    expect(block.textContent).toMatch(/IDEM1001 cannot start in Y1 Q3 \(earliest: Y2 Q3\)/);
  });

  it("adds a remark for another programme's course", () => {
    render(<ValidationReport validation={validation([notOpen])} advisory />);
    expect(screen.getByTestId("finding-not-open").textContent).toMatch(/IDEM2100-25 belongs to another programme/);
  });

  it("zero change: an out-of-range placement without earliestPeriod still renders no remark", () => {
    render(
      <ValidationReport validation={validation([placement([{ code: "AE4130", assignedQ: 3, lastQ: 3 }])])} advisory />
    );
    expect(screen.queryByTestId("finding-placement")).toBeNull();
  });
});
