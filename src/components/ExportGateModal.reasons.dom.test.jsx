// @vitest-environment jsdom
//
// The export gate must say WHY a plan is blocked. On TUM the SPO column rules
// (per-column min/max, column total, the semester-2 exam deadline) block the
// export, but the findings list used to drop them without a word: the student
// saw every category box green under "Plan Cannot Be Exported Yet" and took it
// for a bug. These plans run through the real runValidation + getSubmissionGate
// with the real TUM rulesConfig, exactly as App.jsx's handlePrint does.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import TUM_CONFIG from "../../scripts/catalogues/tum.config.json";
import { resetLocaleToEnglish, setLocale } from "../lib/i18n.js";
import { getSubmissionGate } from "../lib/submissionGate.js";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { runValidation } from "../lib/validation.js";
import { ExportGateModal } from "./ExportGateModal.jsx";

const TUM = TUM_CONFIG.rulesConfig;

beforeEach(() => {
  hydrateTenantConfig({ slug: "tum", ...TUM_CONFIG });
});

afterEach(() => {
  cleanup();
  resetLocaleToEnglish();
});

const course = (code, ec, q, category, tracks = []) => ({
  course: { code, name: `${code} Course`, ec, quarters: [q], span: 1, prereqs: [], category, tracks },
  assignedQ: q,
  compulsory: false,
});
const mm = (code, ec, q, track) => course(code, ec, q, "mastermodule", track ? [track] : []);

// A complete, valid 120 EC TUM plan: every category and every column in range.
function validPlan() {
  return [
    mm("G", 10, 1, "GESAMT"),
    mm("A", 10, 1, "ANTRIEB"),
    mm("F", 10, 1, "FLUID"),
    course("SK", 2, 1, "schluesselkompetenzen"),
    mm("S", 10, 2, "STRUKTUR"),
    mm("D", 10, 2, "DYNAMIK"),
    mm("X", 10, 2, "STUDSPEZ"),
    course("FP", 11, 3, "forschungspraxis"),
    course("HP", 8, 3, "hochschulpraktika"),
    course("E", 9, 3, "ergaenzungen"),
    course("THESIS", 30, 4, "thesis"),
  ];
}

function gated(plan) {
  const v = runValidation(plan, TUM);
  return { ...v, gate: getSubmissionGate(v, { blockPrereqOrdering: false }) };
}

function renderGate(plan) {
  const validation = gated(plan);
  render(<ExportGateModal validation={validation} onConfirmExport={() => {}} onClose={() => {}} />);
  return validation;
}

const types = (v) => v.findings.map((f) => f.type);

describe("ExportGateModal — blocking reasons with the real TUM rules", () => {
  it("the valid baseline plan is not blocked (sanity check of the fixture)", () => {
    expect(gated(validPlan()).gate.status).not.toBe("blocked");
  });

  it("column below its minimum: names the column and the EC numbers, categories stay green", () => {
    // GESAMT course swapped for a STUDSPEZ one: Master's modules still 60/60,
    // so every category passes, but column 1 has 0 of its 5 EC minimum.
    const plan = validPlan().map((p) => (p.course.code === "G" ? mm("G", 10, 1, "STUDSPEZ") : p));
    const v = renderGate(plan);
    expect(types(v)).toContain("column_low");
    expect(types(v)).not.toContain("category_low");

    expect(screen.getByText("Plan Cannot Be Exported Yet")).toBeTruthy();
    const row = screen.getByTestId("finding-column-low");
    expect(row.textContent).toContain("Column 1 · Overall System: below the 5 EC minimum");
    expect(row.textContent).toContain("0.0 EC planned. Add at least 5.0 EC to this column.");
    // The credit box shows the failing column, and only that one.
    const boxes = screen.getAllByTestId("credit-box-column");
    expect(boxes).toHaveLength(1);
    expect(boxes[0].textContent).toContain("Column 1");
    expect(boxes[0].textContent).toContain("allowed: 5+ EC");
    // Translated status line instead of the English validation.js summary.
    expect(screen.getByText("1 mandatory requirement is not met. Fix it below.")).toBeTruthy();
    expect(screen.queryByText(/Submission not permitted/)).toBe(null);
  });

  // Founder decision 2026-10-09: a column over its max only WARNS — the EC
  // above it do not count (FPSO Anlage 1, "maximal 15 Credits"), but the plan
  // is not invalid. Pillars 45 + Flex 20 = 65 planned, 60 counted; total
  // 125 planned, 120 counted (so not over the 124 hard cap either).
  const flexSurplusPlan = () => [
    mm("G", 10, 1, "GESAMT"),
    mm("A", 10, 1, "ANTRIEB"),
    mm("F", 10, 1, "FLUID"),
    course("SK", 2, 1, "schluesselkompetenzen"),
    mm("S", 10, 2, "STRUKTUR"),
    mm("D", 5, 2, "DYNAMIK"),
    mm("FX1", 10, 2),
    mm("FX2", 10, 2),
    course("FP", 11, 3, "forschungspraxis"),
    course("HP", 8, 3, "hochschulpraktika"),
    course("E", 9, 3, "ergaenzungen"),
    course("THESIS", 30, 4, "thesis"),
  ];

  it("column above its maximum alone: exportable, amber warning that the surplus does not count", () => {
    const v = renderGate(flexSurplusPlan());
    expect(types(v)).toContain("column_high");
    expect(v.gate.status).toBe("acknowledge");
    expect(screen.queryByText("Plan Cannot Be Exported Yet")).toBe(null);

    const row = screen.getByTestId("finding-column-high");
    expect(row.textContent).toContain("Credits That Do Not Count");
    expect(row.textContent).toContain(
      "Column 7 · Engineering Flexibilization: 20.0 EC planned, only 15 EC count towards the degree"
    );
    // No red row anywhere: the warning is not dressed as a blocker.
    expect(screen.queryByTestId("finding-column-total")).toBe(null);
    expect(screen.queryByTestId("finding-total-low")).toBe(null);
  });

  it("column above its maximum, in German (Sie-form register)", () => {
    setLocale("de");
    renderGate(flexSurplusPlan());
    const row = screen.getByTestId("finding-column-high");
    expect(row.textContent).toContain("Nicht angerechnete EC");
    expect(row.textContent).toContain(
      "Spalte 7 · Engineering Flexibilization: 20.0 EC geplant, nur 15 EC werden für den Abschluss angerechnet"
    );
  });

  it("surplus Flex EC cannot fill the 60/120: blocked by the counted totals, never by column_high", () => {
    // Pillars 40 + Flex 20: 60 planned but 55 counted; total 120 planned, 115 counted.
    const plan = flexSurplusPlan().map((p) =>
      p.course.code === "D" ? mm("D", 5, 2, "DYNAMIK") : p.course.code === "S" ? mm("S", 5, 2, "STRUKTUR") : p
    );
    const v = renderGate(plan);
    expect(v.gate.status).toBe("blocked");
    expect(v.gate.blocking.map((f) => f.type).sort()).toEqual(["column_total_low", "total_ec_low"]);

    expect(screen.getByTestId("finding-column-total").textContent).toContain(
      "55.0 EC across all columns. Add at least 5.0 EC of master's modules. (5.0 EC above a column maximum do not count)"
    );
    expect(screen.getByTestId("finding-total-low").textContent).toContain(
      "115.0 EC accumulated, minimum required: 120 EC (5.0 EC above a column maximum do not count)"
    );
    // Blocking reasons come first; the amber surplus remark sits below them.
    const warn = screen.getByTestId("finding-column-high");
    expect(warn.parentElement.firstElementChild).not.toBe(warn);
  });

  it("column total below 60 EC: one row, not a second Master's modules row for the same gap", () => {
    const plan = validPlan().filter((p) => p.course.code !== "X");
    const v = renderGate(plan);
    // Validation still reports both; only the display collapses them.
    expect(types(v)).toContain("column_total_low");
    expect(types(v)).toContain("category_low");

    expect(screen.getByTestId("finding-column-total").textContent).toContain(
      "Master's-module columns: below the 60 EC total50.0 EC across all columns. Add at least 10.0 EC of master's modules."
    );
    expect(screen.queryAllByTestId("finding-category-low")).toHaveLength(0);
    // Gate blocks on 3 findings (total, category, column total); the student sees 2 rows and "2".
    expect(v.gate.blocking).toHaveLength(3);
    expect(screen.getByTestId("finding-total-low")).toBeTruthy();
    expect(screen.getByText("2 mandatory requirements are not met. Fix them below.")).toBeTruthy();
  });

  it("keeps the category row when its gap differs from the column total", () => {
    // Same 50 EC in both, but a different category minimum: two distinct problems.
    const v = gated(validPlan().filter((p) => p.course.code !== "X"));
    const findings = v.findings.map((f) =>
      f.type === "category_low" && f.data.category === "mastermodule" ? { ...f, data: { ...f.data, min: 55 } } : f
    );
    const blocking = v.gate.blocking.map(
      (f) => findings.find((g) => g.type === f.type && g.data?.category === f.data?.category) || f
    );
    render(
      <ExportGateModal
        validation={{ ...v, findings, gate: { ...v.gate, blocking } }}
        onConfirmExport={() => {}}
        onClose={() => {}}
      />
    );
    expect(screen.getByTestId("finding-column-total")).toBeTruthy();
    expect(screen.getAllByTestId("finding-category-low")[0].textContent).toContain(
      "Master's modules Credit Requirement Not Met"
    );
  });

  it("exam deadline: no column 1-6 module by semester 2", () => {
    const late = new Set(["G", "A", "F", "S", "D", "X"]);
    const plan = validPlan().map((p) => (late.has(p.course.code) ? { ...p, assignedQ: 3 } : p));
    const v = renderGate(plan);
    expect(types(v)).toContain("column_deadline_missed");

    const row = screen.getByTestId("finding-column-deadline");
    expect(row.textContent).toContain("No column 1-6 exam by Sem2");
    expect(row.textContent).toContain("Plan at least one master's module from columns 1–6 in Sem 2 or earlier.");
  });

  it("category below its minimum: Lab courses", () => {
    const plan = validPlan().filter((p) => p.course.code !== "HP");
    renderGate(plan);
    const rows = screen.getAllByTestId("finding-category-low").map((r) => r.textContent);
    expect(rows.some((r) => r.includes("Lab courses Credit Requirement Not Met"))).toBe(true);
    expect(rows.some((r) => r.includes("0.0 EC accumulated, minimum required: 8 EC"))).toBe(true);
  });

  it("renders the column reason and the status line in German", () => {
    setLocale("de");
    const plan = validPlan().map((p) => (p.course.code === "G" ? mm("G", 10, 1, "STUDSPEZ") : p));
    renderGate(plan);

    expect(screen.getByTestId("finding-column-low").textContent).toContain(
      "0.0 EC geplant. Fügen Sie dieser Spalte mindestens 5.0 EC hinzu."
    );
    expect(screen.getByTestId("finding-column-low").textContent).toContain("Spalte 1 · ");
    expect(screen.getByText("1 Pflichtanforderung ist nicht erfüllt. Bitte beheben Sie diese unten.")).toBeTruthy();
    expect(screen.getAllByTestId("credit-box-column")[0].textContent).toContain("zulässig: 5+ EC");
  });
});
