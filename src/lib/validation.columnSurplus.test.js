// Founder decision 2026-10-09: an SPO module column OVER its maximum (TUM
// column 7 Engineering Flexibilization max 15, column 6 Studiengangspezifische
// Modulwahl max 35) only WARNS. The EC above the maximum do not count towards
// the degree (FPSO Anlage 1: "maximal 15/35 Credits"), so they are left out of
// the 60 EC column total and the 120 EC total — but the plan is not invalid.
// Column below its min, column total < 60, deadline, categories and total EC
// stay blocking. Real TUM rulesConfig throughout.
import { describe, expect, it } from "vitest";
import TUM_CONFIG from "../../scripts/catalogues/tum.config.json";
import {
  EXPORT_BLOCKING_TYPES,
  exportBlockingTypes,
  getSubmissionGate,
  SUBMISSION_BLOCKING_TYPES,
} from "./submissionGate.js";
import { runValidation } from "./validation.js";

const TUM = TUM_CONFIG.rulesConfig;

const course = (code, ec, q, category, tracks = []) => ({
  course: { code, name: code, ec, quarters: [q], span: 1, prereqs: [], category, tracks },
  assignedQ: q,
  compulsory: false,
});
const mm = (code, ec, q, track) => course(code, ec, q, "mastermodule", track ? [track] : []);

// Non-master's part of a TUM plan: 2 + 11 + 8 + 9 + 30 = 60 EC, every category in range.
const rest = () => [
  course("SK", 2, 1, "schluesselkompetenzen"),
  course("FP", 11, 3, "forschungspraxis"),
  course("HP", 8, 3, "hochschulpraktika"),
  course("E", 9, 3, "ergaenzungen"),
  course("THESIS", 30, 4, "thesis"),
];

// Pillar columns 1-5 at `pillarEc` total (G carries the remainder over 4x5),
// plus `flexEc` of column-7 Flex modules. G sits in Sem 1, so §38(2) is met.
function plan({ pillarEc = 45, flexEc = 15, studspezEc = 0 } = {}) {
  const p = [
    mm("G", pillarEc - 20, 1, "GESAMT"),
    mm("A", 5, 1, "ANTRIEB"),
    mm("F", 5, 1, "FLUID"),
    mm("S", 5, 2, "STRUKTUR"),
    mm("D", 5, 2, "DYNAMIK"),
    ...rest(),
  ];
  if (flexEc > 0) p.push(mm("FX", flexEc, 2));
  if (studspezEc > 0) p.push(mm("SS", studspezEc, 2, "STUDSPEZ"));
  return p;
}

function judge(p) {
  const v = runValidation(p, TUM);
  const gate = getSubmissionGate(v, { blockPrereqOrdering: false });
  const types = v.findings.map((f) => f.type);
  return { v, gate, types, blockingTypes: gate.blocking.map((f) => f.type).sort() };
}

const find = (v, type) => v.findings.find((f) => f.type === type);

describe("TUM config the rule is checked against", () => {
  it("reads the numbers this file relies on", () => {
    const flex = TUM.moduleColumns.find((c) => c.key === "FLEX");
    const studspez = TUM.moduleColumns.find((c) => c.key === "STUDSPEZ");
    expect([flex.n, flex.min, flex.max]).toEqual([7, 0, 15]);
    expect([studspez.n, studspez.max]).toEqual([6, 35]);
    expect(TUM.moduleColumnMinTotal).toBe(60);
    expect([TUM.minTotalEC, TUM.maxTotalEC, TUM.maxTotalECHard]).toEqual([120, 120, 124]);
  });
});

describe("submission gate — a column over its maximum only warns", () => {
  it("over-max Flex alone: exportable, column_high is an acknowledge-level warning", () => {
    // Pillars 45 + Flex 20 = 65 planned, 60 counted. Total 125 planned, 120 counted.
    const { v, gate, types } = judge(plan({ pillarEc: 45, flexEc: 20 }));
    expect(types).toContain("column_high");
    expect(gate.status).toBe("acknowledge");
    expect(gate.blocking).toEqual([]);
    const f = find(v, "column_high");
    expect(f).toMatchObject({ severity: "warning", blocking: false });
    expect(f.data).toMatchObject({ key: "FLEX", n: 7, ec: 20, max: 15, notCounted: 5 });
    expect(gate.acknowledge.map((x) => x.type)).toContain("column_high");
    expect(v.hasBlockingErrors).toBe(false);
  });

  it("over-max Flex + a pillar column under its min: blocked by the min only", () => {
    // Column 1 (GESAMT) emptied into STUDSPEZ: 0 / 5+.
    const p = plan({ pillarEc: 45, flexEc: 20 }).map((e) => (e.course.code === "G" ? mm("G", 25, 1, "STUDSPEZ") : e));
    const { blockingTypes, types } = judge(p);
    expect(types).toContain("column_high");
    expect(blockingTypes).toEqual(["column_low"]);
  });

  it("over-max STUDSPEZ (column 6, max 35): same treatment", () => {
    // Pillars 25 + STUDSPEZ 40 = 65 planned, 60 counted; total 125 planned, 120 counted.
    const { v, gate } = judge(plan({ pillarEc: 25, flexEc: 0, studspezEc: 40 }));
    expect(find(v, "column_high").data).toMatchObject({ key: "STUDSPEZ", n: 6, ec: 40, max: 35, notCounted: 5 });
    expect(gate.status).toBe("acknowledge");
    // Pillars 20 + STUDSPEZ 40: 55 counted → the column total blocks, not column_high.
    const short = judge(plan({ pillarEc: 25, flexEc: 0, studspezEc: 40 }).filter((e) => e.course.code !== "D"));
    expect(short.blockingTypes).toEqual(["column_low", "column_total_low", "total_ec_low"]);
  });

  it("an explicit blockingTypes override can still block column_high", () => {
    const v = runValidation(plan({ pillarEc: 45, flexEc: 20 }), TUM);
    const gate = getSubmissionGate(v, { blockingTypes: ["column_high"], blockPrereqOrdering: false });
    expect(gate.status).toBe("blocked");
  });
});

describe("column total and total EC count only the EC under each column's max", () => {
  // [description, pillars, flex, expected column_high, expected blocking types, counted column total, counted total]
  const cases = [
    ["Flex exactly 15: no warning, 60/120 met", 45, 15, false, [], 60, 120],
    ["Flex 15.5: warning, 0.5 not counted, still 60/120", 45, 15.5, true, [], 60, 120],
    [
      "Flex 15.5 with pillars 44.5: 60 planned but 59.5 counted",
      44.5,
      15.5,
      true,
      ["column_total_low", "total_ec_low"],
      59.5,
      119.5,
    ],
    [
      "Flex 15 with pillars 44.5: 59.5, short without any surplus (category row agrees)",
      44.5,
      15,
      false,
      ["category_low", "column_total_low", "total_ec_low"],
      59.5,
      119.5,
    ],
    ["Flex 20 with pillars 40: 60 planned, 55 counted", 40, 20, true, ["column_total_low", "total_ec_low"], 55, 115],
  ];

  it.each(cases)("%s", (_d, pillarEc, flexEc, high, blocking, columnTotal, total) => {
    const { v, types, blockingTypes } = judge(plan({ pillarEc, flexEc }));
    expect(types.includes("column_high")).toBe(high);
    expect(blockingTypes).toEqual(blocking);
    const colLow = find(v, "column_total_low");
    if (colLow) expect(colLow.data.ec).toBeCloseTo(columnTotal, 9);
    const totLow = find(v, "total_ec_low");
    if (totLow) expect(totLow.data.total).toBeCloseTo(total, 9);
    // The planned-EC summary is untouched: the student still sees what they planned.
    expect(find(v, "ec_summary").data.total).toBeCloseTo(60 + pillarEc + flexEc, 9);
    const flex = find(v, "ec_summary").data.columns.find((c) => c.key === "FLEX");
    expect(flex.ec).toBeCloseTo(flexEc, 9);
    expect(flex.counted).toBeCloseTo(Math.min(flexEc, 15), 9);
  });

  it("the category row keeps planned EC (60 / 60 passes) while the counted column total blocks", () => {
    const { v, types } = judge(plan({ pillarEc: 40, flexEc: 20 }));
    expect(types).not.toContain("category_low");
    expect(find(v, "column_total_low").data).toMatchObject({ ec: 55, min: 60, notCounted: 5 });
    expect(find(v, "total_ec_low").data).toMatchObject({ total: 115, required: 120, notCounted: 5 });
  });

  it("the 124 hard cap applies to counted EC: 20 surplus Flex EC over a full plan stays exportable", () => {
    // Pillars 45 + Flex 35: 140 planned, 120 counted.
    const { v, gate } = judge(plan({ pillarEc: 45, flexEc: 35 }));
    expect(find(v, "total_ec_high")).toBeUndefined();
    expect(gate.status).toBe("acknowledge");
    expect(find(v, "column_high").data.notCounted).toBe(20);
  });

  it("counted EC above the hard cap still block submission: pillars 50 + Flex 20 = 125 counted", () => {
    const { v, blockingTypes } = judge(plan({ pillarEc: 50, flexEc: 20 }));
    expect(blockingTypes).toEqual(["total_ec_high"]);
    expect(find(v, "total_ec_high").data).toMatchObject({ total: 125, max: 124, notCounted: 5 });
  });

  it("a tenant without moduleColumns is untouched (no notCounted, same total)", () => {
    const rc = { ...TUM, moduleColumns: [], moduleColumnMinTotal: null };
    const v = runValidation(plan({ pillarEc: 40, flexEc: 20 }), rc);
    expect(v.findings.some((f) => f.type === "total_ec_low")).toBe(false);
    expect(v.findings.some((f) => f.data?.notCounted != null)).toBe(false);
  });
});

describe("export gate — too many credits never refuses the PDF", () => {
  // Founder, 2026-10-11: over the 124 hard cap is a remark the student
  // confirms. The submission default still lists total_ec_high, because the AI
  // coach and the pacing check read that list as "what still has to be fixed".
  it("125 counted EC: export asks for confirmation instead of blocking", () => {
    const v = runValidation(plan({ pillarEc: 50, flexEc: 20 }), TUM);
    const exportGate = getSubmissionGate(v, { blockPrereqOrdering: false, blockingTypes: exportBlockingTypes(false) });
    expect(exportGate.status).toBe("acknowledge");
    expect(exportGate.blocking).toEqual([]);
    expect(exportGate.acknowledge.map((f) => f.type)).toContain("total_ec_high");
    expect(getSubmissionGate(v, { blockPrereqOrdering: false }).status).toBe("blocked");
  });

  it("only total_ec_high left the export list", () => {
    expect(EXPORT_BLOCKING_TYPES).toEqual(SUBMISSION_BLOCKING_TYPES.filter((type) => type !== "total_ec_high"));
    expect(SUBMISSION_BLOCKING_TYPES).toContain("total_ec_high");
  });

  it("an exportAdvisoryOnly tenant (TU Delft) keeps the full list: its PDF still reads DRAFT over the cap", () => {
    expect(exportBlockingTypes(true)).toBe(SUBMISSION_BLOCKING_TYPES);
    expect(exportBlockingTypes(false)).toBe(EXPORT_BLOCKING_TYPES);
  });
});
