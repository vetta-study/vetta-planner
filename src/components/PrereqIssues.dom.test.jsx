// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrereqIssues } from "./PrereqIssues.jsx";

afterEach(() => {
  cleanup();
});

const missingItem = {
  code: "MW0050",
  name: "Thermodynamics",
  missing: ["MW0006 (missing from plan)"],
  unmet: [{ req: "MW0006", reason: "missing" }],
};

const orderingItem = {
  code: "MW0050",
  name: "Thermodynamics",
  missing: ["MW0006 (must be scheduled earlier)"],
  unmet: [{ req: "MW0006", reason: "ordering" }],
};

const catalogue = [{ code: "MW0006", name: "Fluid Mechanics" }];

describe("PrereqIssues — full variant", () => {
  it("names the responsible course and states the missing requirement as a sentence", () => {
    render(<PrereqIssues items={[missingItem]} variant="full" />);
    expect(screen.getByText("MW0050")).toBeTruthy();
    expect(screen.getByText("Thermodynamics")).toBeTruthy();
    expect(screen.getByText("↳ needs MW0006, not in your plan")).toBeTruthy();
  });

  it("resolves the requirement's course name from the catalogue when present", () => {
    render(<PrereqIssues items={[missingItem]} catalogue={catalogue} variant="full" />);
    expect(screen.getByText("↳ needs MW0006 Fluid Mechanics, not in your plan")).toBeTruthy();
  });

  it("states the ordering violation as needing the prereq scheduled before the dependent course", () => {
    render(<PrereqIssues items={[orderingItem]} variant="full" />);
    expect(screen.getByText("↳ needs MW0006, must be scheduled before MW0050")).toBeTruthy();
  });

  it("renders the code as a button that calls onFocusCourse when clicked", () => {
    const onFocusCourse = vi.fn();
    render(<PrereqIssues items={[missingItem]} onFocusCourse={onFocusCourse} variant="full" />);
    fireEvent.click(screen.getByRole("button", { name: "MW0050" }));
    expect(onFocusCourse).toHaveBeenCalledWith("MW0050");
  });

  it("renders the code as plain text (no button) without onFocusCourse", () => {
    render(<PrereqIssues items={[missingItem]} variant="full" />);
    expect(screen.queryByRole("button", { name: "MW0050" })).toBeNull();
    expect(screen.getByText("MW0050")).toBeTruthy();
  });

  it("falls back to rendering raw issue strings when unmet is absent", () => {
    const legacy = { code: "MW0050", name: "Thermodynamics", issues: ["MW0006 (missing from plan)"] };
    render(<PrereqIssues items={[legacy]} variant="full" />);
    expect(screen.getByText("MW0006 (missing from plan)")).toBeTruthy();
  });
});

describe("PrereqIssues — compact variant (inline on a PlanCard)", () => {
  it("renders only the requirement line, not the course code/name", () => {
    render(<PrereqIssues items={[missingItem]} variant="compact" />);
    expect(screen.getByText("↳ needs MW0006, not in your plan")).toBeTruthy();
    expect(screen.queryByText("Thermodynamics")).toBeNull();
  });
});

describe("PrereqIssues — no items", () => {
  it("renders nothing for an empty/undefined items array", () => {
    const { container: emptyContainer } = render(<PrereqIssues items={[]} variant="full" />);
    expect(emptyContainer.firstChild).toBeNull();
    const { container: undefContainer } = render(<PrereqIssues items={undefined} variant="full" />);
    expect(undefContainer.firstChild).toBeNull();
  });
});
