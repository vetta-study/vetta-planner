// @vitest-environment jsdom
// Pure component test — wired to the REAL fold math
// (planStructure.js's previewRestructureMoves/buildRestructuredPlan, the same
// pair App.jsx passes in), so this file cannot drift from production the way
// its former hand-rolled stand-ins did (see
// docs/archive/multi-semester-structure-plan.md §6, the span-tail rule).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRestructuredPlan, previewRestructureMoves } from "../lib/planStructure.js";
import { RestructureDialog } from "./RestructureDialog.jsx";

afterEach(() => {
  cleanup();
});

var CONFIG = { customMin: 4, customMax: 12 };

function entry(code, name, assignedQ, span) {
  return { course: { code, name, span: span || 1 }, assignedQ };
}

var previewMoves = previewRestructureMoves;
var buildPlan = buildRestructuredPlan;

function noWarnings() {
  return { findings: [] };
}

describe("RestructureDialog — preview move list", () => {
  it("growing (m >= n) is a no-op: 'no placements change' note, no move rows", () => {
    render(
      <RestructureDialog
        n={4}
        config={CONFIG}
        rules={{}}
        completedCredits={0}
        completedCodes={new Set()}
        planA={[entry("AE1", "Fatigue", 3)]}
        planB={null}
        splitCourseCodes={[]}
        previewMoves={previewMoves}
        buildPlan={buildPlan}
        runValidation={noWarnings}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
    fireEvent.click(screen.getByLabelText("More semesters"));
    fireEvent.click(screen.getByLabelText("More semesters"));
    fireEvent.click(screen.getByLabelText("More semesters"));
    fireEvent.click(screen.getByLabelText("More semesters"));
    expect(screen.getByText(/Growing: no placements change/)).toBeTruthy();
  });

  it("shrinking lists every moved course with its from -> to semesters", () => {
    render(
      <RestructureDialog
        n={8}
        config={CONFIG}
        rules={{}}
        completedCredits={0}
        completedCodes={new Set()}
        planA={[entry("AE1", "Fatigue of Structures", 7), entry("AE2", "Composite Design", 2)]}
        planB={null}
        splitCourseCodes={[]}
        previewMoves={previewMoves}
        buildPlan={buildPlan}
        runValidation={noWarnings}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
    // Target defaults to n=8; shrink to 4.
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    expect(screen.getByText(/1 course will move/)).toBeTruthy();
    // fold(7,4) = 3 (docs/archive/multi-semester-structure-plan.md's own example).
    expect(screen.getByText(/Fatigue of Structures/)).toBeTruthy();
    // AE2 at Q2 already fits inside m=4 — never listed as moved.
    expect(screen.queryByText(/Composite Design/)).toBeNull();
  });

  it("lists a growing move instead of promising nothing changes (the pinned thesis)", () => {
    // The real previewMoves pins the thesis to the last legal period, so
    // growing 4 -> 8 moves it. The dialog used to show "Growing: no placements
    // change" unconditionally while the confirm handler moved it anyway.
    render(
      <RestructureDialog
        n={4}
        config={CONFIG}
        rules={{}}
        completedCredits={0}
        completedCodes={new Set()}
        planA={[{ course: { code: "TH", name: "MSc Thesis", span: 1, category: "thesis" }, assignedQ: 4 }]}
        planB={null}
        splitCourseCodes={[]}
        previewMoves={previewMoves}
        buildPlan={buildPlan}
        runValidation={noWarnings}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
    fireEvent.click(screen.getByLabelText("More semesters"));

    expect(screen.queryByText(/Growing: no placements change/)).toBeNull();
    expect(screen.getByText(/1 course will move/)).toBeTruthy();
    expect(screen.getByText(/MSc Thesis/)).toBeTruthy();
  });

  it("counts in the singular for one course and the plural for more (i18n.js has no ICU plurals)", () => {
    render(
      <RestructureDialog
        n={8}
        config={CONFIG}
        rules={{}}
        completedCredits={0}
        completedCodes={new Set()}
        planA={[entry("AE1", "Fatigue of Structures", 7), entry("AE2", "Aeroelasticity", 5)]}
        planB={null}
        splitCourseCodes={[]}
        previewMoves={previewMoves}
        buildPlan={buildPlan}
        runValidation={noWarnings}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
    // 8 -> 6: only the Sem-7 course is out of range.
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    expect(screen.getByText(/1 course will move/)).toBeTruthy();
    expect(screen.queryByText(/1 courses will move/)).toBeNull();

    // 6 -> 4: the Sem-5 course folds too.
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    expect(screen.getByText(/2 courses will move/)).toBeTruthy();
  });

  it("span-tail rule: an entry whose tail spills past m folds even though assignedQ<=m", () => {
    // Q3 start with span 2 -> occupies Q3,Q4. Shrinking to m=3 leaves no room
    // for the tail (Q4 > 3), so it must fold even though assignedQ(3) <= m(3).
    render(
      <RestructureDialog
        n={4}
        config={{ customMin: 3, customMax: 12 }}
        rules={{}}
        completedCredits={0}
        completedCodes={new Set()}
        planA={[entry("SP2", "Span-2 course", 3, 2)]}
        planB={null}
        splitCourseCodes={[]}
        previewMoves={previewMoves}
        buildPlan={buildPlan}
        runValidation={noWarnings}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    expect(screen.getByText(/1 course will move/)).toBeTruthy();
    expect(screen.getByText(/Span-2 course/)).toBeTruthy();
  });

  it("a split thesis whose second half would land past m auto-unsplits (shown in the move row)", () => {
    render(
      <RestructureDialog
        n={8}
        config={CONFIG}
        rules={{}}
        completedCredits={0}
        completedCodes={new Set()}
        planA={[entry("THESIS", "MSc Thesis", 7)]}
        planB={null}
        splitCourseCodes={["THESIS"]}
        previewMoves={previewMoves}
        buildPlan={buildPlan}
        runValidation={noWarnings}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    fireEvent.click(screen.getByLabelText("Fewer semesters"));
    expect(screen.getByText(/un-split/)).toBeTruthy();
  });

  it("confirm calls onConfirm with the target semester count", () => {
    var onConfirm = vi.fn();
    render(
      <RestructureDialog
        n={4}
        config={CONFIG}
        rules={{}}
        completedCredits={0}
        completedCodes={new Set()}
        planA={[]}
        planB={null}
        splitCourseCodes={[]}
        previewMoves={previewMoves}
        buildPlan={buildPlan}
        runValidation={noWarnings}
        onConfirm={onConfirm}
        onClose={() => {}}
      />
    );
    fireEvent.click(screen.getByLabelText("More semesters"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onConfirm).toHaveBeenCalledWith(5);
  });
});
