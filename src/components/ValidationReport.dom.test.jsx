// @vitest-environment jsdom
//
// The superseded_course branch of the findings list. A finding with no
// renderer is the usual way this class of work ships invisible — the gate
// counts it, the summary mentions it, and the student never sees a word.
//
// Background: TU Delft's 2026-2027 reform merged AE4ASM002 + AE4ASM003 +
// AE4ASM004 into the 15 EC AE4ASM010. One real plan holds the core AND all
// three predecessors, so 9 EC of its total cannot be earned. The card badge
// already says each predecessor is retired; this block is the only place that
// names the consequence.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ValidationReport } from "./ValidationReport.jsx";

afterEach(() => {
  cleanup();
});

function supersededValidation(overrides = {}) {
  return {
    summary: "Mandatory requirements satisfied. Advisory remarks: superseded courses counted twice.",
    hasBlockingErrors: false,
    gate: { status: "acknowledge" },
    findings: [
      {
        type: "superseded_course",
        severity: "warning",
        blocking: false,
        items: [
          { code: "AE4ASM002", name: "Designing Materials", ec: 3, supersededBy: "AE4ASM010" },
          { code: "AE4ASM003", name: "Linear Modelling", ec: 3, supersededBy: "AE4ASM010" },
          { code: "AE4ASM004", name: "Manufacturing", ec: 3, supersededBy: "AE4ASM010" },
        ],
        data: { doubleCountedEC: 9 },
      },
    ],
    ...overrides,
  };
}

describe("ValidationReport — superseded_course", () => {
  it("renders the finding with the EC figure the student must act on", () => {
    render(<ValidationReport validation={supersededValidation()} />);
    const block = screen.getByTestId("finding-superseded");
    expect(block.textContent).toMatch(/Credits Counted Twice/i);
    expect(block.textContent).toMatch(/9 EC/);
  });

  it("names each course and what replaced it", () => {
    render(<ValidationReport validation={supersededValidation()} />);
    const text = screen.getByTestId("finding-superseded").textContent;
    for (const code of ["AE4ASM002", "AE4ASM003", "AE4ASM004"]) expect(text).toContain(code);
    expect(text).toContain("AE4ASM010");
  });

  it("does not call the plan blocked — the finding is advisory", () => {
    // It moves the gate to `acknowledge`, never to `blocked`. Saying
    // "does not meet mandatory submission requirements" over a advisory
    // remark would stop a student exporting a plan they are allowed to print.
    render(<ValidationReport validation={supersededValidation()} />);
    expect(screen.queryByText(/does not meet mandatory submission requirements/i)).toBeNull();
    expect(screen.getByText(/approved with advisory remarks/i)).toBeTruthy();
  });

  it("renders nothing when no finding is present", () => {
    const { container } = render(
      <ValidationReport validation={{ findings: [], summary: "", hasBlockingErrors: false }} />
    );
    expect(container.firstChild).toBeNull();
  });
});
