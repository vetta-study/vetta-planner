// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { P, T } from "../lib/theme.js";
import { PlanChecklist } from "./PlanChecklist.jsx";

afterEach(() => {
  cleanup();
});

function prereqFinding(items, severity = "error") {
  return {
    findings: [{ type: "prerequisite", severity, blocking: false, items }],
  };
}

function ecSummary(categories) {
  return {
    findings: [
      {
        type: "ec_summary",
        severity: "info",
        blocking: false,
        data: { total: 80, quarters: [], categories },
      },
    ],
  };
}

describe("PlanChecklist — TUM category rows (rangeLabel + under/over/ok)", () => {
  it("renders an ok row with min+max range when within bounds", () => {
    render(
      <PlanChecklist
        liveValidation={ecSummary([
          { category: "forschungspraxis", label: "Forschungspraxis", ec: 11, min: 11, max: 11 },
        ])}
      />
    );
    expect(screen.getByText("Forschungspraxis: 11.0 / 11 EC")).toBeTruthy();
  });

  it("renders a failing (under) row with a min-only '+' range", () => {
    render(
      <PlanChecklist
        liveValidation={ecSummary([{ category: "mastermodule", label: "Mastermodule", ec: 30, min: 60 }])}
      />
    );
    const row = screen.getByText("Mastermodule: 30.0 / 60+ EC");
    expect(row).toBeTruthy();
  });

  it("renders a failing (over) row with a max-only '≤' range", () => {
    render(<PlanChecklist liveValidation={ecSummary([{ category: "thesis", label: "Thesis", ec: 35, max: 30 }])} />);
    expect(screen.getByText("Thesis: 35.0 / ≤30 EC")).toBeTruthy();
  });

  it("shows the Ask AI to fix button when any category row fails", () => {
    render(
      <PlanChecklist
        liveValidation={ecSummary([{ category: "mastermodule", label: "Mastermodule", ec: 30, min: 60 }])}
      />
    );
    expect(screen.getByText("Ask AI to fix this")).toBeTruthy();
  });

  it("does not show the fix button when all category rows pass", () => {
    render(
      <PlanChecklist
        liveValidation={ecSummary([
          { category: "forschungspraxis", label: "Forschungspraxis", ec: 11, min: 11, max: 11 },
        ])}
      />
    );
    expect(screen.queryByText("Ask AI to fix this")).toBeNull();
  });
});

// Prerequisite conflicts used to summarize as "Prerequisite conflicts (1
// course)" with no way to tell which course was responsible. The row now
// also renders each offending course's code, clickable when onFocusCourse
// is supplied so the student can jump straight to the card.
describe("PlanChecklist — prerequisite conflict row surfaces the responsible course", () => {
  const items = [{ code: "MW0050", name: "Thermodynamics", issues: ["MW0006 (missing from plan)"] }];

  it("renders the offending course code as plain text without onFocusCourse", () => {
    render(<PlanChecklist liveValidation={prereqFinding(items)} />);
    expect(screen.getByText("MW0050")).toBeTruthy();
  });

  it("renders the offending course code as a clickable button with onFocusCourse", () => {
    const onFocusCourse = vi.fn();
    render(<PlanChecklist liveValidation={prereqFinding(items)} onFocusCourse={onFocusCourse} />);
    const btn = screen.getByRole("button", { name: "MW0050" });
    fireEvent.click(btn);
    expect(onFocusCourse).toHaveBeenCalledWith("MW0050");
  });

  it("renders one code per conflicting course when there are several", () => {
    const multi = [...items, { code: "MW0099", name: "Fluid Dynamics", issues: ["MW0006 (missing from plan)"] }];
    render(<PlanChecklist liveValidation={prereqFinding(multi)} onFocusCourse={vi.fn()} />);
    expect(screen.getByRole("button", { name: "MW0050" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "MW0099" })).toBeTruthy();
  });
});

// ── Column reporting on the final planner ────────────────────────────────
// Regression cover: column bounds keep blocking submission after the student
// leaves the columns onboarding page, but the checklist used to drop
// column_low/column_high/column_total_low there. A plan with 60 EC of master's
// modules and 0 EC in Column 1 rendered entirely green, and no row carried
// fix:true so "Ask AI to fix this" never appeared either.

function ecSummaryWithColumns(columns, opts) {
  return {
    findings: [
      {
        type: "ec_summary",
        severity: "info",
        blocking: false,
        data: {
          total: 120,
          quarters: [],
          categories: opts?.categories || [{ category: "mastermodule", label: "Master's modules", ec: 60, min: 60 }],
          columns,
          columnTotalMin: opts?.columnTotalMin ?? 60,
        },
      },
    ],
  };
}

const COLS_OK = [
  { key: "GESAMT", n: 1, label: "Overall System", ec: 30, min: 5, max: null },
  { key: "FLEX", n: 7, label: "Engineering Flexibilization", ec: 30, min: 0, max: 35 },
];

describe("PlanChecklist — failing columns surface on the planner", () => {
  it("renders a failing column row on the planner, not only on the columns page", () => {
    const columns = [
      { key: "GESAMT", n: 1, label: "Overall System", ec: 0, min: 5, max: null },
      { key: "FLEX", n: 7, label: "Engineering Flexibilization", ec: 60, min: 0, max: null },
    ];
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(columns)} />);
    expect(screen.getByText("Column 1 · Overall System: 0.0 / 5+ EC")).toBeTruthy();
  });

  it("enables the AI fix button when only a column is failing", () => {
    const columns = [
      { key: "GESAMT", n: 1, label: "Overall System", ec: 0, min: 5, max: null },
      { key: "FLEX", n: 7, label: "Engineering Flexibilization", ec: 60, min: 0, max: null },
    ];
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(columns)} onFixConflicts={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Ask AI to fix this/i })).toBeTruthy();
  });

  // Over a column's max is a warning since 2026-10-09 (the surplus does not
  // count, the plan is still exportable): amber ⚠, never the red ✗, and it
  // does not arm "Ask AI to fix this" on its own.
  it("renders a column over its cap as an amber warning, not a blocker", () => {
    const columns = [
      { key: "GESAMT", n: 1, label: "Overall System", ec: 45, counted: 45, min: 5, max: null },
      { key: "FLEX", n: 7, label: "Engineering Flexibilization", ec: 20, counted: 15, min: 0, max: 15 },
    ];
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(columns)} onFixConflicts={vi.fn()} />);
    const text = "Column 7 · Engineering Flexibilization: 20.0 EC planned, only 15 EC count towards the degree";
    const row = screen.getByText(text).closest("div");
    expect(row.textContent).toContain("⚠");
    expect(row.textContent).not.toContain("✗");
    expect(screen.queryByText(/Master's modules total/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Ask AI to fix this/i })).toBeNull();
  });

  it("names the counted master's total when the surplus leaves it short", () => {
    // 40 + 20 planned = 60, so the category row passes; only 55 count.
    const columns = [
      { key: "GESAMT", n: 1, label: "Overall System", ec: 40, counted: 40, min: 5, max: null },
      { key: "FLEX", n: 7, label: "Engineering Flexibilization", ec: 20, counted: 15, min: 0, max: 15 },
    ];
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(columns)} onFixConflicts={vi.fn()} />);
    expect(screen.getByText("Master's modules: 60.0 / 60+ EC")).toBeTruthy();
    expect(screen.getByText("Master's modules total: 55.0 / 60 EC")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Ask AI to fix this/i })).toBeTruthy();
  });

  it("shows the over-max warning in German", async () => {
    const { setLocale, resetLocaleToEnglish } = await import("../lib/i18n.js");
    setLocale("de");
    try {
      const columns = [
        { key: "FLEX", n: 7, label: "Engineering Flexibilization", ec: 20, counted: 15, min: 0, max: 15 },
      ];
      render(<PlanChecklist liveValidation={ecSummaryWithColumns(columns, { columnTotalMin: 0 })} />);
      expect(
        screen.getByText(
          "Spalte 7 · Engineering Flexibilization: 20.0 EC geplant, nur 15 EC werden für den Abschluss angerechnet"
        )
      ).toBeTruthy();
    } finally {
      resetLocaleToEnglish();
    }
  });

  it("stays quiet about passing columns on the planner", () => {
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(COLS_OK)} />);
    expect(screen.queryByText(/Column 1 · Overall System/)).toBeNull();
    expect(screen.queryByText(/Column 7 · Engineering Flexibilization/)).toBeNull();
  });

  it("does not restate the master's-module deficit as a separate column-total row", () => {
    // Every mastermodule maps to exactly one column (FLEX is the catch-all), so
    // the column total is identically the "Master's modules" category EC and
    // both bounds are 60 — a combined-total row here would print the same
    // number, same deficit, twice in a row in a 300px sidebar.
    const columns = [{ key: "GESAMT", n: 1, label: "Overall System", ec: 40, min: 5, max: null }];
    render(
      <PlanChecklist
        liveValidation={ecSummaryWithColumns(columns, {
          categories: [{ category: "mastermodule", label: "Master's modules", ec: 40, min: 60 }],
        })}
      />
    );
    expect(screen.getByText("Master's modules: 40.0 / 60+ EC")).toBeTruthy();
    expect(screen.queryByText(/Master's modules total/)).toBeNull();
  });
});

describe("PlanChecklist — columns page defers the combined total", () => {
  it("shows the short total as advice, since Continue does not gate on it", () => {
    const columns = [{ key: "GESAMT", n: 1, label: "Overall System", ec: 25, min: 5, max: null }];
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(columns)} columnsOnly />);
    expect(screen.getByText("Master's modules total: 25.0 / 60 EC, you can add the rest on the planner")).toBeTruthy();
    // Advisory, so it must not light up the fix button.
    expect(screen.queryByRole("button", { name: /Ask AI to fix this/i })).toBeNull();
  });

  it("shows a satisfied total plainly", () => {
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(COLS_OK)} columnsOnly />);
    expect(screen.getByText("Master's modules total: 60.0 / 60 EC")).toBeTruthy();
  });
});

describe("PlanChecklist — completion signal", () => {
  it("reports all requirements met when every rendered row passes", () => {
    // The old `rows.length === 0` gate was unreachable for any tenant with
    // category minimums: ec_summary always emits rows.
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(COLS_OK)} />);
    expect(screen.getByText("All requirements met")).toBeTruthy();
  });

  it("does NOT claim all requirements met while a row is failing", () => {
    const columns = [{ key: "GESAMT", n: 1, label: "Overall System", ec: 0, min: 5, max: null }];
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(columns)} />);
    expect(screen.queryByText("All requirements met")).toBeNull();
  });

  it("does NOT claim all requirements met on the columns page while blocking findings stand", () => {
    // The columns page renders ONLY column rows — total_ec_* and the category
    // rows are deliberately skipped there. Keying the completion claim off
    // rendered rows alone therefore announced success over a 90/120 EC plan
    // with four unmet category minimums. It keys off blocking findings instead.
    const v = ecSummaryWithColumns(COLS_OK);
    v.findings.push(
      { type: "total_ec_low", severity: "error", blocking: true, data: { total: 90, required: 120 } },
      { type: "category_low", severity: "error", blocking: true, data: { category: "hochschulpraktika" } }
    );
    render(<PlanChecklist liveValidation={v} columnsOnly />);
    expect(screen.queryByText("All requirements met")).toBeNull();
  });

  it("does NOT claim all requirements met when a blocking finding renders no row at all", () => {
    // ppd_low/ppd_high are always skipped in favour of a row driven by the
    // ppdEc prop, which App.jsx supplies only for TU Delft — so a blocking PPD
    // finding can exist with nothing drawn for it.
    const v = ecSummaryWithColumns(COLS_OK);
    v.findings.push({ type: "ppd_low", severity: "error", blocking: true, data: { ec: 0, min: 4 } });
    render(<PlanChecklist liveValidation={v} />);
    expect(screen.queryByText("All requirements met")).toBeNull();
  });

  it("does NOT claim all requirements met when NOTHING is drawn but a blocking finding stands", () => {
    // The empty-rows branch short-circuited ahead of the blocking check, so
    // drawing no rows at all — the strongest version of the same mistake —
    // still announced success. Reachable only for a tenant with no category
    // minimums and no columns, which none ship today; closed as a latent hole.
    render(
      <PlanChecklist
        liveValidation={{ findings: [{ type: "ppd_low", severity: "error", blocking: true, data: {} }] }}
      />
    );
    expect(screen.queryByText("All requirements met")).toBeNull();
  });

  it("still claims all requirements met when nothing is drawn and nothing blocks", () => {
    render(<PlanChecklist liveValidation={{ findings: [] }} />);
    expect(screen.getByText("All requirements met")).toBeTruthy();
  });

  it("does NOT claim all requirements met while an advisory warning stands", () => {
    const v = ecSummaryWithColumns(COLS_OK);
    v.findings.push({
      type: "workload_overload",
      severity: "warning",
      blocking: false,
      items: [{ quarter: 3, ec: 38 }],
    });
    render(<PlanChecklist liveValidation={v} />);
    expect(screen.queryByText("All requirements met")).toBeNull();
  });
});

describe("PlanChecklist — the panel's own shape", () => {
  const failing = () => ecSummary([{ category: "mastermodule", label: "Mastermodule", ec: 30, min: 60 }]);

  it('does not paint "Ask AI to fix this" red — the button is the way OUT of the problem', () => {
    render(<PlanChecklist liveValidation={failing()} onFixConflicts={() => {}} />);
    const btn = screen.getByRole("button", { name: /Ask AI to fix this/i });
    // P.red / P.redLt under Cool mist (#A2191F) — the fill it used to carry.
    expect(btn.style.background).not.toBe(P.red);
    expect(btn.style.backgroundColor).not.toBe("rgb(162, 25, 31)");
    expect(btn.style.backgroundColor).toBe("rgb(255, 255, 255)"); // P.card
    expect(btn.style.color).not.toBe("rgb(255, 255, 255)");
  });

  it("rounds the vertical panel like the stats box beside it, not square", () => {
    const { container } = render(<PlanChecklist vertical liveValidation={failing()} onFixConflicts={() => {}} />);
    const panel = container.querySelector(".plan-checklist-vertical");
    expect(panel.style.borderRadius).toBe(T.rCard);
    // Its rule rows follow at the next step down the scale (never T.rSm).
    const row = screen.getByText("Mastermodule: 30.0 / 60+ EC").closest("div");
    expect(row.style.borderRadius).toBe(T.rMd);
  });
});

describe("PlanChecklist — PPD row severity colour", () => {
  const rgb = (hex) => {
    const h = hex.replace("#", "");
    return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`;
  };
  it("uses the same red as a blocking total-EC row when PPD is under the minimum", () => {
    const { container } = render(
      <PlanChecklist liveValidation={{ findings: [] }} loading={false} onFixConflicts={() => {}} ppdEc={0} vertical />
    );
    // Deepest element that carries the PPD text and its own background = the row itself.
    const matches = Array.from(container.querySelectorAll("*")).filter(
      (el) => /PPD: 0.0 EC/.test(el.textContent || "") && el.style?.background
    );
    const row = matches[matches.length - 1];
    expect(row).toBeTruthy();
    expect(row.style.background).toBe(rgb(P.redLt));
    expect(row.style.background).not.toBe(rgb(P.ppdLt));
  });
});

// Students clicked the Columns-page column rows expecting them to open that
// column (PostHog, Oct 2026: 76 dead clicks). onSelectColumn makes them real
// buttons; without it every caller keeps the static rows.
describe("PlanChecklist — clickable column rows (onSelectColumn)", () => {
  const columns = [
    { key: "GESAMT", n: 1, label: "Overall System", ec: 0, min: 5, max: null },
    { key: "FLEX", n: 7, label: "Engineering Flexibilization", ec: 20, min: 0, max: 15 },
  ];

  it("calls the callback with the clicked column's key", () => {
    const onSelectColumn = vi.fn();
    render(
      <PlanChecklist
        liveValidation={ecSummaryWithColumns(columns)}
        columnsOnly
        vertical
        onSelectColumn={onSelectColumn}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Column 1 · Overall System/ }));
    expect(onSelectColumn).toHaveBeenCalledWith("GESAMT");
    // The over-max (amber) row is a column row too.
    fireEvent.click(screen.getByRole("button", { name: /Column 7 · Engineering Flexibilization/ }));
    expect(onSelectColumn).toHaveBeenLastCalledWith("FLEX");
    expect(onSelectColumn).toHaveBeenCalledTimes(2);
  });

  it("marks only the selected column's row with aria-current", () => {
    render(
      <PlanChecklist
        liveValidation={ecSummaryWithColumns(columns)}
        columnsOnly
        vertical
        onSelectColumn={vi.fn()}
        selectedColumnKey="FLEX"
      />
    );
    expect(screen.getByRole("button", { name: /Column 7 ·/ }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: /Column 1 ·/ }).getAttribute("aria-current")).toBeNull();
  });

  it("keeps the non-column rows static", () => {
    render(
      <PlanChecklist liveValidation={ecSummaryWithColumns(columns)} columnsOnly vertical onSelectColumn={vi.fn()} />
    );
    expect(screen.getByText(/Master's modules total/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Master's modules total/ })).toBeNull();
  });

  it("renders no buttons when the prop is absent", () => {
    render(<PlanChecklist liveValidation={ecSummaryWithColumns(columns)} columnsOnly vertical />);
    expect(screen.getByText(/Column 1 · Overall System/)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
