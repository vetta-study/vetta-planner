// @vitest-environment jsdom
//
// Founder, 2026-10-11: a TUM plan over the 124 EC hard cap still exports, after
// the student confirms. The export modal renders this report with the export
// gate attached, so it must not say "ready for submission" above a red
// "Credit Limit Exceeded" row, nor count the excess as a mandatory failure.
// Submission keeps treating the same finding as blocking.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import TUM_CONFIG from "../../scripts/catalogues/tum.config.json";
import { exportBlockingTypes, getSubmissionGate, runValidation } from "../lib/validation.js";
import { ValidationReport } from "./ValidationReport.jsx";

afterEach(() => {
  cleanup();
});

const TUM = TUM_CONFIG.rulesConfig;

const course = (code, ec, q, category, tracks = []) => ({
  course: { code, name: code, ec, quarters: [q], span: 1, prereqs: [], category, tracks },
  assignedQ: q,
  compulsory: false,
});
const mm = (code, ec, q, track) => course(code, ec, q, "mastermodule", track ? [track] : []);

// Pillars 50 + Flex 15 + 60 EC of the other categories = 125 counted EC, every
// other rule met. `gesamtTrack` moves column 1's course elsewhere to add a
// column_low on top.
function overCapPlan(gesamtTrack = "GESAMT") {
  return [
    mm("G", 30, 1, gesamtTrack),
    mm("A", 5, 1, "ANTRIEB"),
    mm("F", 5, 1, "FLUID"),
    mm("S", 5, 2, "STRUKTUR"),
    mm("D", 5, 2, "DYNAMIK"),
    mm("FX", 15, 2),
    course("SK", 2, 1, "schluesselkompetenzen"),
    course("FP", 11, 3, "forschungspraxis"),
    course("HP", 8, 3, "hochschulpraktika"),
    course("E", 9, 3, "ergaenzungen"),
    course("THESIS", 30, 4, "thesis"),
  ];
}

function withGate(plan, blockingTypes) {
  const v = runValidation(plan, TUM);
  return { ...v, gate: getSubmissionGate(v, { blockPrereqOrdering: false, blockingTypes }) };
}

const isRedRow = (el) => (el.getAttribute("style") || "").includes("background");

describe("ValidationReport — over the credit cap", () => {
  it("export gate: an advisory remark, never 'ready for submission'", () => {
    const validation = withGate(overCapPlan(), exportBlockingTypes(false));
    expect(validation.gate.status).toBe("acknowledge");
    const { container } = render(<ValidationReport validation={validation} />);
    const text = container.textContent;
    expect(text).toContain("Study plan approved with advisory remarks");
    expect(text).toContain("credits above the permitted maximum");
    expect(text).not.toContain("ready for submission");
    const row = screen.getByTestId("finding-total-high");
    expect(row.textContent).toMatch(/125\.0 EC accumulated, permitted maximum: 124 EC/);
    expect(isRedRow(row)).toBe(false);
  });

  it("export gate with a real failure as well: counts one requirement and draws one red row", () => {
    const validation = withGate(overCapPlan("STUDSPEZ"), exportBlockingTypes(false));
    expect(validation.gate.blocking.map((f) => f.type)).toEqual(["column_low"]);
    const { container } = render(<ValidationReport validation={validation} />);
    expect(container.textContent).toContain("1 mandatory requirement is not met");
    expect(isRedRow(screen.getByTestId("finding-total-high"))).toBe(false);
  });

  it("submission gate (default list): the same plan is still blocked, in red", () => {
    const validation = withGate(overCapPlan(), undefined);
    expect(validation.gate.status).toBe("blocked");
    const { container } = render(<ValidationReport validation={validation} />);
    expect(container.textContent).toContain("Study plan does not meet mandatory submission requirements");
    expect(isRedRow(screen.getByTestId("finding-total-high"))).toBe(true);
  });
});
