// @vitest-environment jsdom
// Pins the Plan A / Plan B edit-handler divergences that usePlanEdits
// preserves on purpose (DIVERGENCE(A/B) comments in usePlanEdits.js). The
// founder has not yet decided which behaviour is intended
// (docs/plans/2026-09-24-code-cleanup-plan.md §5, decision 1). When that
// decision lands, these assertions are what should change, deliberately.
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import tudelftConfig from "../../scripts/catalogues/tudelft.config.json";
import tumConfig from "../../scripts/catalogues/tum.config.json";
import { resetLocaleToEnglish, setLocale } from "../lib/i18n.js";
import { GENERIC_RULES_DEFAULTS } from "../lib/rulesDefaults.js";
import { usePlanEdits } from "./usePlanEdits.js";

const h = vi.hoisted(() => ({ events: [], planWrites: 0 }));
vi.mock("../lib/track.js", () => ({
  trackEvent: (name, props) => h.events.push({ name, props }),
}));

const elective = { code: "EL1", name: "Elective", ec: 5, category: "elective", quarters: [1], span: 1 };
const mandatory = { code: "MAN1", name: "Mandatory", ec: 5, category: "core", quarters: [1], span: 1 };
const entry = (course, extra) => ({ course, assignedQ: 1, displayType: course.category, compulsory: false, ...extra });

let api;
let state;
function Harness({ initialA, initialB, extra = {} }) {
  const [planA, setPlanA] = useState(initialA);
  const [planB, setPlanB] = useState(initialB);
  const [confirmRemove, setConfirmRemove] = useState(null);
  state = { planA, planB, confirmRemove };
  // Counts plan writes, so a swap can be shown to land in ONE update.
  const setPlanACounted = (u) => {
    h.planWrites++;
    setPlanA(u);
  };
  const setPlanBCounted = (u) => {
    h.planWrites++;
    setPlanB(u);
  };
  api = usePlanEdits({
    plan: planA,
    setPlan: setPlanACounted,
    planA,
    setPlanA,
    planB,
    setPlanB,
    activePlan: "A",
    yv: 1,
    yvB: 1,
    n: 4,
    intakeOffset: 0,
    effectiveSplitCodes: [],
    getRulesConfig: () => ({ ...GENERIC_RULES_DEFAULTS, minTotalEC: 0 }),
    completedCredits: [],
    completedCodes: new Set(),
    aiRemoveSug: [],
    setAiRemoveSug: () => {},
    setAiNotice: (m) => {
      if (m) h.events.push({ name: "notice", props: m });
    },
    aiPromptVersion: null,
    aiQuality: {},
    aiProvenance: {},
    aiTargetQ: {},
    setAiSug: () => {},
    setAiMoveSug: () => {},
    reconcileAfterAccept: () => {},
    confirmRemove,
    setConfirmRemove,
    splitCourseCodes: [],
    setSplitCourseCodes: () => {},
    periodCount: 4,
    setPeriodCount: () => {},
    structureMode: null,
    setYv: () => {},
    periodsPerYear: 2,
    hasRemoteId: false,
    commitPlanChange: () => Promise.resolve({ ok: true }),
    setToast: () => {},
    setRefinePrompt: () => {},
    setRestructureOpen: () => {},
    ...extra,
    ...(extra.setPlanB ? {} : { setPlanB: setPlanBCounted }),
  });
  return null;
}

beforeEach(() => {
  h.events = [];
  h.planWrites = 0;
});
afterEach(() => cleanup());

describe("usePlanEdits — Plan A / Plan B divergences are preserved", () => {
  it("Plan A asks before removing a compulsory course; Plan B removes it at once", () => {
    const comp = entry(mandatory, { compulsory: true });
    render(<Harness initialA={[comp]} initialB={[comp]} />);
    act(() => api.tryRemove(comp));
    expect(state.confirmRemove).toBe(comp);
    expect(state.planA).toHaveLength(1);
    act(() => api.removePlanBEntry(comp));
    expect(state.planB).toHaveLength(0);
  });

  it("course_removed carries was_compulsory on Plan A and source on Plan B", () => {
    const el = entry(elective);
    render(<Harness initialA={[el]} initialB={[el]} />);
    act(() => api.tryRemove(el));
    act(() => api.removePlanBEntry(el));
    const removed = h.events.filter((e) => e.name === "course_removed").map((e) => e.props);
    expect(removed[0]).toEqual({ code: "EL1", was_compulsory: false, plan_variant: "A", wasAiSuggested: false });
    expect(removed[1]).toEqual({ code: "EL1", source: "planner", plan_variant: "B", wasAiSuggested: false });
  });

  it("ai_suggestion_removed_later fires on an AI removal for Plan A only", () => {
    const el = entry(elective, { aiSuggestion: { promptVersion: "v1", quality: null } });
    render(<Harness initialA={[el]} initialB={[el]} />);
    act(() => api.tryRemove(el, "ai_removal_accepted"));
    act(() => api.removePlanBEntry(el, "ai_removal_accepted"));
    const later = h.events.filter((e) => e.name === "ai_suggestion_removed_later").map((e) => e.props);
    expect(later).toEqual([{ code: "EL1", promptVersion: "v1", qualityScore: null }]);
  });

  it("an AI removal arms undo on Plan A; a manual move clears it on Plan A but not on Plan B", () => {
    // 0 EC so removing it cannot trip a workload finding and block the AI path.
    const el = entry({ ...elective, ec: 0 });
    const other = entry({ ...elective, code: "EL2", quarters: [1, 2] });
    render(<Harness initialA={[el, other]} initialB={[other]} />);
    act(() => api.tryRemove(el, "ai_removal_accepted"));
    expect(api.aiUndoAvailable).toBe(true);
    act(() => api.chQPlanB("EL2", 2));
    expect(state.planB[0].assignedQ).toBe(2);
    expect(api.aiUndoAvailable).toBe(true);
    act(() => api.chQ("EL2", 2));
    expect(state.planA[0].assignedQ).toBe(2);
    expect(api.aiUndoAvailable).toBe(false);
    const moved = h.events.filter((e) => e.name === "course_moved").map((e) => e.props.plan_variant);
    expect(moved).toEqual(["B", "A"]);
  });
});

// IDE pilot spec S6: the thesis guard in removeEntry (shared by Plan A and
// Plan B) only protects a compulsory thesis.
describe("usePlanEdits — thesis removal (IDE S6)", () => {
  const thesis = {
    code: "IDEM2001",
    name: "Graduation Project IPD",
    ec: 30,
    category: "thesis",
    quarters: [1],
    span: 2,
  };

  it("a compulsory thesis is still protected on Plan A and Plan B", () => {
    const comp = entry(thesis, { compulsory: true });
    render(<Harness initialA={[comp]} initialB={[comp]} />);
    act(() => api.tryRemove(comp));
    act(() => api.removePlanBEntry(comp));
    expect(state.planA).toHaveLength(1);
    expect(state.planB).toHaveLength(1);
    expect(state.confirmRemove).toBeNull();
  });

  it("zero change: a thesis entry without a compulsory field is protected", () => {
    const legacy = { course: thesis, assignedQ: 1, displayType: "thesis" };
    render(<Harness initialA={[legacy]} initialB={[]} />);
    act(() => api.tryRemove(legacy));
    expect(state.planA).toHaveLength(1);
  });

  it("a non-compulsory thesis (added from another programme) is removed like an elective", () => {
    const added = entry(thesis, { compulsory: false });
    render(<Harness initialA={[added]} initialB={[]} />);
    act(() => api.tryRemove(added));
    expect(state.planA).toHaveLength(0);
  });
});

// Removals become swaps. A removal the plan total cannot afford alone carries
// `swapFor`; accepting it applies the removal AND its paired add in one plan
// update and one undo step, through findSwapBlockingFindings — the verdict the
// server verifier used to approve the pair.
describe("usePlanEdits — an AI swap lands as one change", () => {
  // 10-15 EC band; the plan sits exactly at the 10 EC minimum.
  const rules = () => ({ ...GENERIC_RULES_DEFAULTS, minTotalEC: 10, maxTotalEC: 15, quarterUnderloadEC: 0 });
  const out = { code: "OUT", name: "Out", ec: 5, category: "elective", quarters: [1], span: 1 };
  const keep = { code: "KEEP", name: "Keep", ec: 5, category: "elective", quarters: [2], span: 1 };
  const inC = { code: "IN", name: "In", ec: 5, category: "elective", quarters: [1], span: 1 };
  const tiny = { code: "TINY", name: "Tiny", ec: 2, category: "elective", quarters: [1], span: 1 };
  const outEntry = entry(out);
  const plan = () => [outEntry, { ...entry(keep), assignedQ: 2 }];
  const swapTo = (partner) => ({
    getRulesConfig: rules,
    aiRemoveSug: [{ code: "OUT", reason: "Q1 is heavy", swapFor: partner.code }],
    aiSug: [partner],
    aiTargetQ: { [partner.code]: 1 },
  });
  const codes = (p) => p.map((e) => e.course.code);

  it("applies the removal and its paired add in a single plan update, undone in one step", () => {
    render(<Harness initialA={plan()} initialB={[]} extra={swapTo(inC)} />);
    act(() => api.acceptRemoval(outEntry, "browse"));
    expect(codes(state.planA)).toEqual(["KEEP", "IN"]);
    expect(h.planWrites).toBe(1);
    expect(api.aiUndoAvailable).toBe(true);
    const accepted = h.events.find((e) => e.name === "ai_removal_accepted");
    expect(accepted.props).toMatchObject({ code: "OUT", swapFor: "IN", source: "browse" });
    expect(h.events.some((e) => e.name === "ai_accepted" && e.props.code === "IN")).toBe(true);
    act(() => api.undoLastAiChange());
    expect(codes(state.planA)).toEqual(["OUT", "KEEP"]);
  });

  it("refuses the whole swap when the paired add cannot restore the total", () => {
    render(<Harness initialA={plan()} initialB={[]} extra={swapTo(tiny)} />);
    act(() => api.acceptRemoval(outEntry, "browse"));
    expect(codes(state.planA)).toEqual(["OUT", "KEEP"]);
    expect(h.planWrites).toBe(0);
    const notice = h.events.find((e) => e.name === "notice");
    expect(notice.props).toContain("Swapping OUT for TINY");
    expect(h.events.find((e) => e.name === "ai_apply_blocked").props).toMatchObject({ action: "swap" });
  });

  it("still refuses a lone removal that would take the total below the minimum", () => {
    const extra = { getRulesConfig: rules, aiRemoveSug: [{ code: "OUT", reason: "Q1 is heavy" }], aiSug: [] };
    render(<Harness initialA={plan()} initialB={[]} extra={extra} />);
    act(() => api.acceptRemoval(outEntry, "browse"));
    expect(codes(state.planA)).toEqual(["OUT", "KEEP"]);
    expect(h.events.find((e) => e.name === "ai_apply_blocked").props.findings).toContain("total_ec_low");
  });

  it("applies a Plan B swap in a single update too", () => {
    render(<Harness initialA={[]} initialB={plan()} extra={swapTo(inC)} />);
    act(() => api.removePlanBEntry(outEntry, "ai_removal_accepted"));
    expect(codes(state.planB)).toEqual(["KEEP", "IN"]);
    expect(h.planWrites).toBe(1);
  });

  it("hands its confirmation to reconcileAfterAccept so it is not overwritten", () => {
    const reconcileAfterAccept = vi.fn();
    render(<Harness initialA={plan()} initialB={[]} extra={{ ...swapTo(inC), reconcileAfterAccept }} />);
    act(() => api.acceptRemoval(outEntry, "browse"));
    expect(reconcileAfterAccept).toHaveBeenCalledTimes(1);
    const [nextPlan, opts] = reconcileAfterAccept.mock.calls[0];
    expect(codes(nextPlan)).toEqual(["KEEP", "IN"]);
    expect(opts).toEqual({ acceptedCodes: ["OUT"], notice: "Swapped OUT for IN." });
  });

  it("fires ai_accepted for the add only after the swap succeeds", () => {
    render(<Harness initialA={plan()} initialB={[]} extra={swapTo(tiny)} />);
    act(() => api.acceptRemoval(outEntry, "browse"));
    expect(h.events.some((e) => e.name === "ai_accepted")).toBe(false);
  });

  it("a Plan B swap fires ai_accepted for its add too", () => {
    render(<Harness initialA={[]} initialB={plan()} extra={swapTo(inC)} />);
    act(() => api.removePlanBEntry(outEntry, "ai_removal_accepted"));
    const accepted = h.events.find((e) => e.name === "ai_accepted");
    expect(accepted.props).toMatchObject({ code: "IN", from: "planB" });
  });

  it("the add-with-paired-removal notice also reaches reconcileAfterAccept instead of being overwritten", () => {
    const reconcileAfterAccept = vi.fn();
    // Hard 10 EC cap: IN only fits once OUT goes.
    const extra = {
      getRulesConfig: () => ({
        ...GENERIC_RULES_DEFAULTS,
        minTotalEC: 0,
        maxTotalEC: 10,
        maxTotalECHard: 10,
        quarterUnderloadEC: 0,
      }),
      aiRemoveSug: [{ code: "OUT", reason: "" }],
      aiSug: [inC],
      reconcileAfterAccept,
    };
    render(<Harness initialA={plan()} initialB={[]} extra={extra} />);
    act(() => api.addToPlan(inC, "ai_accepted", 1));
    expect(codes(state.planA)).toEqual(["KEEP", "IN"]);
    const opts = reconcileAfterAccept.mock.calls[0][1];
    expect(opts.acceptedCodes).toEqual(["OUT"]);
    expect(opts.notice).toContain("together with the AI's paired removal: OUT");
  });

  it("falls back to a plain removal once the partner is already in the plan", () => {
    const withPartner = [...plan(), entry(inC)]; // 15 EC: removing OUT alone lands on 10
    render(<Harness initialA={withPartner} initialB={[]} extra={swapTo(inC)} />);
    act(() => api.acceptRemoval(outEntry, "browse"));
    expect(codes(state.planA)).toEqual(["KEEP", "IN"]);
  });

  // IDE S6 meets the swap path: the thesis guard runs first, so only a
  // non-compulsory thesis can be swapped out; a compulsory one stays put.
  it("swaps out a non-compulsory thesis, never a compulsory one", () => {
    const thesisOut = (compulsory) => entry({ ...out, category: "thesis" }, { compulsory });
    const loose = thesisOut(false);
    render(<Harness initialA={[loose, { ...entry(keep), assignedQ: 2 }]} initialB={[]} extra={swapTo(inC)} />);
    act(() => api.acceptRemoval(loose, "browse"));
    expect(codes(state.planA)).toEqual(["KEEP", "IN"]);
    cleanup();
    h.planWrites = 0;
    const locked = thesisOut(true);
    render(<Harness initialA={[locked, { ...entry(keep), assignedQ: 2 }]} initialB={[]} extra={swapTo(inC)} />);
    act(() => api.acceptRemoval(locked, "browse"));
    expect(codes(state.planA)).toEqual(["OUT", "KEEP"]);
    expect(h.planWrites).toBe(0);
  });
});

// A LONE AI removal on the real tenant rules. The server verifier
// (removalNeedsSwap) approves these; the client refused them because the
// removal "created" a finding type the plan did not have before — TUM's
// over-max removals step total_ec_high down to total_ec_over_soft, and a
// removal can leave a period under the workload floor. Both are now judged by
// findRemovalBlockingFindings on both sides.
describe("usePlanEdits — a lone AI removal agrees with the server verdict", () => {
  const tum = () => tumConfig.rulesConfig; // 120 / soft 120 / advice 122 / hard 124; Sem load 25-35
  const tud = () => tudelftConfig.rulesConfig; // 60-65
  const c = (code, ec, q, category = "ergaenzungen", tracks = []) => ({
    course: { code, name: code, ec, category, quarters: [q], span: 1, prereqs: [], tracks },
    assignedQ: q,
    displayType: category,
    compulsory: false,
  });
  const tumBase = (e1 = 5, e2Sem = 3) => [
    c("THESIS", 30, 4, "thesis"),
    c("FP", 11, 3, "forschungspraxis"),
    c("SK", 2, 3, "schluesselkompetenzen"),
    c("HP", 8, 3, "hochschulpraktika"),
    c("G", 10, 1, "mastermodule", ["GESAMT"]),
    c("A", 10, 1, "mastermodule", ["ANTRIEB"]),
    c("F", 10, 1, "mastermodule", ["FLUID"]),
    c("S", 10, 2, "mastermodule", ["STRUKTUR"]),
    c("D", 10, 2, "mastermodule", ["DYNAMIK"]),
    c("X", 10, 2, "mastermodule", ["STUDSPEZ"]),
    c("E1", e1, 2),
    c("E2", 4, e2Sem),
  ];
  const tud66 = (t7 = 6, t6 = 10) => [
    c("PPD", 4, 1, "ppd"),
    c("T1", 12, 1, "elective"),
    c("T2", 12, 2, "elective"),
    c("T3", 5, 2, "elective"),
    c("T4", 10, 3, "elective"),
    c("T5", 6, 3, "elective"),
    c("T6", t6, 4, "elective"),
    c("T7", t7, 4, "elective"),
    c("R1", 1, 4, "elective"),
  ];
  const accept = (plan, code, rules) => {
    const extra = {
      getRulesConfig: rules,
      aiRemoveSug: [{ code, reason: "Plan total is over the maximum EC" }],
      aiSug: [],
    };
    render(<Harness initialA={plan} initialB={[]} extra={extra} />);
    act(() =>
      api.acceptRemoval(
        plan.find((p) => p.course.code === code),
        "panel"
      )
    );
    const blocked = h.events.find((e) => e.name === "ai_apply_blocked");
    return { removed: !state.planA.some((p) => p.course.code === code), findings: blocked?.props.findings || [] };
  };

  it.each([
    ["TUM 126 -> 124", () => [...tumBase(), c("R2", 2, 3), c("R4", 4, 1)], "R2", tum],
    ["TUM 126 -> 122", () => [...tumBase(), c("R2", 2, 3), c("R4", 4, 1)], "R4", tum],
    ["TUM 126 -> 120", () => [...tumBase(), c("R6", 6, 3)], "R6", tum],
    ["TUM 126 -> 120, leaving semester 3 under 25 EC", () => [...tumBase(5, 1), c("R6", 6, 3)], "R6", tum],
    ["TU Delft 66 -> 65", () => tud66(), "R1", tud],
    ["TU Delft 66 -> 60, leaving Q3 under 12 EC", () => tud66(), "T5", tud],
  ])("%s is applied", (_label, plan, code, rules) => {
    expect(accept(plan(), code, rules)).toEqual({ removed: true, findings: [] });
  });

  // A swap the student asked for on a plan that is already valid (2026-09-25,
  // tum-sandbox, "replace … with …" at exactly 120 EC). Same verdict the
  // server verifier gives: the 5-for-5 swap lands, the removal alone does not.
  it("TUM 120: a requested 5-for-5 swap is applied in one update", () => {
    const inC = { code: "IN5", name: "In", ec: 5, category: "ergaenzungen", quarters: [2], span: 1, prereqs: [] };
    const plan = tumBase();
    const e1 = plan.find((p) => p.course.code === "E1");
    const extra = {
      getRulesConfig: tum,
      aiRemoveSug: [{ code: "E1", reason: "Student asked to replace it", swapFor: "IN5" }],
      aiSug: [inC],
      aiTargetQ: { IN5: 2 },
    };
    render(<Harness initialA={plan} initialB={[]} extra={extra} />);
    act(() => api.acceptRemoval(e1, "browse"));
    const codes = state.planA.map((p) => p.course.code);
    expect(codes).toContain("IN5");
    expect(codes).not.toContain("E1");
    expect(h.planWrites).toBe(1);
    expect(h.events.some((e) => e.name === "ai_apply_blocked")).toBe(false);
  });

  it("TUM 120: the same removal without its paired add is refused", () => {
    expect(accept(tumBase(), "E1", tum)).toEqual({
      removed: false,
      findings: expect.arrayContaining(["total_ec_low"]),
    });
  });

  it("TUM 125 -> 119.5 is still refused", () => {
    const plan = [...tumBase(4.5), c("R55", 5.5, 3, "elective")];
    expect(accept(plan, "R55", tum)).toEqual({ removed: false, findings: ["total_ec_low"] });
  });

  it("TU Delft 66 -> 59.5 is still refused", () => {
    const result = accept(tud66(6.5, 9.5), "T7", tud);
    expect(result.removed).toBe(false);
    expect(result.findings).toContain("total_ec_low");
  });
});

describe("usePlanEdits — several courses added in one go (TUMonline calendar sheet)", () => {
  const A = { code: "A1", name: "A", ec: 5, category: "elective", quarters: [1, 2, 3, 4], span: 1 };
  const B = { code: "B1", name: "B", ec: 5, category: "elective", quarters: [1, 2, 3, 4], span: 1 };
  const C = { code: "C1", name: "C", ec: 5, category: "elective", quarters: [1, 2, 3, 4], span: 1 };

  it("lands as ONE plan change and ONE reconcile that sees every added course", () => {
    const reconcile = vi.fn();
    const base = entry(elective);
    render(<Harness initialA={[base]} initialB={[]} extra={{ reconcileAfterAccept: reconcile }} />);
    let added;
    act(() => {
      added = api.addManyToPlan(
        [
          { course: A, targetQ: 2 },
          { course: B, targetQ: undefined },
          { course: C, targetQ: 3 },
        ],
        "tumonline_calendar"
      );
    });
    expect(added).toEqual(["A1", "B1", "C1"]);
    expect(h.planWrites).toBe(1);
    expect(state.planA.map((e) => e.course.code)).toEqual(["EL1", "A1", "B1", "C1"]);
    expect(state.planA.find((e) => e.course.code === "A1").assignedQ).toBe(2);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0][0].map((e) => e.course.code)).toEqual(["EL1", "A1", "B1", "C1"]);
    const sources = h.events.filter((e) => e.name === "course_added").map((e) => e.props.source);
    expect(sources).toEqual(["tumonline_calendar", "tumonline_calendar", "tumonline_calendar"]);
  });

  it("skips courses already in the plan and does nothing when none is left", () => {
    const reconcile = vi.fn();
    render(<Harness initialA={[entry(elective)]} initialB={[]} extra={{ reconcileAfterAccept: reconcile }} />);
    let added;
    act(() => {
      added = api.addManyToPlan([{ course: elective }], "tumonline_calendar");
    });
    expect(added).toEqual([]);
    expect(h.planWrites).toBe(0);
    expect(reconcile).not.toHaveBeenCalled();
  });
});

describe("usePlanEdits — manual removal undo (2026-10-22 friction audit, finding 7)", () => {
  // Value: protects=a one-click remove is reversible and the undo keeps edits
  // made meanwhile; fails_when=the restore replaces the whole plan or never
  // fires; why_new=no test covered onCourseRemoved; seam=none; no_claim=the toast UI.
  it("hands the removed entry and a restore that puts only that entry back", () => {
    const el = entry(elective);
    const removed = [];
    render(
      <Harness
        initialA={[el]}
        initialB={[]}
        extra={{ onCourseRemoved: (e, restore) => removed.push({ e, restore }) }}
      />
    );
    act(() => api.tryRemove(el));
    expect(state.planA).toHaveLength(0);
    expect(removed).toHaveLength(1);
    expect(removed[0].e).toBe(el);
    act(() => removed[0].restore());
    expect(state.planA.map((p) => p.course.code)).toEqual([elective.code]);
    // Restoring twice does not duplicate the entry.
    act(() => removed[0].restore());
    expect(state.planA).toHaveLength(1);
  });

  it("does not fire for an AI removal, which keeps its own undo slot", () => {
    const el = entry(elective);
    const removed = [];
    render(<Harness initialA={[el]} initialB={[]} extra={{ onCourseRemoved: (e) => removed.push(e) }} />);
    act(() => api.tryRemove(el, "ai_removal_accepted"));
    expect(removed).toHaveLength(0);
  });
});

// The AI apply-guard refuses a change that would break a rule, and says why in
// a toast. That toast used to print the raw finding id ("It would create:
// total_ec_high"). It must name the problem in the student's own language, on
// all four routes into the guard: add, lone removal, swap and move. Unknown
// ids falling back to a generic sentence is pinned in
// src/lib/findingText.reason.test.js.
describe("usePlanEdits — a blocked AI change explains itself in plain words", () => {
  const RAW_ID = /[a-z]+(_[a-z]+)+/;
  // 10-15 EC band, no light-quarter rule, so the only objection is the total.
  const rules = () => ({ ...GENERIC_RULES_DEFAULTS, minTotalEC: 10, maxTotalEC: 15, quarterUnderloadEC: 0 });
  const mk = (code) => ({ code, name: code, ec: 5, category: "elective", quarters: [1, 2], span: 1 });
  const full = () => [entry(mk("P1")), { ...entry(mk("P2")), assignedQ: 2 }, entry(mk("P3"))];
  const lone = () => [entry(mk("OUT")), { ...entry(mk("KEEP")), assignedQ: 2 }];
  const notice = () => h.events.find((e) => e.name === "notice")?.props;

  const blockedAdd = () => {
    render(<Harness initialA={full()} initialB={[]} extra={{ getRulesConfig: rules }} />);
    act(() => api.addToPlan(mk("NEW"), "ai_accepted", 1));
  };
  const blockedRemoval = () => {
    const plan = lone();
    const extra = { getRulesConfig: rules, aiRemoveSug: [{ code: "OUT", reason: "x" }], aiSug: [] };
    render(<Harness initialA={plan} initialB={[]} extra={extra} />);
    act(() => api.acceptRemoval(plan[0], "browse"));
  };
  const blockedSwap = () => {
    const plan = lone();
    const tiny = { ...mk("TINY"), ec: 2 };
    const extra = {
      getRulesConfig: rules,
      aiRemoveSug: [{ code: "OUT", reason: "x", swapFor: "TINY" }],
      aiSug: [tiny],
      aiTargetQ: { TINY: 1 },
    };
    render(<Harness initialA={plan} initialB={[]} extra={extra} />);
    act(() => api.acceptRemoval(plan[0], "browse"));
  };
  const blockedMove = () => {
    const plan = [entry({ ...mk("MV"), quarters: [1] })];
    render(<Harness initialA={plan} initialB={[]} extra={{ getRulesConfig: rules }} />);
    act(() => api.applyAiMove("MV", 3, "A"));
  };
  const inGerman = (blocked) => {
    cleanup();
    h.events = [];
    setLocale("de");
    blocked();
  };

  afterEach(() => resetLocaleToEnglish());

  it("add: names the credit ceiling in English and German", () => {
    blockedAdd();
    expect(notice()).toBe(
      "NEW couldn't be added at that quarter. It would create: credits above the permitted maximum. Try a different quarter or Regenerate."
    );
    inGerman(blockedAdd);
    expect(notice()).toContain("NEW");
    expect(notice()).toContain("EC über dem zulässigen Maximum");
    expect(notice()).not.toContain("couldn't");
    expect(notice()).not.toMatch(RAW_ID);
  });

  it("removal: names the missing minimum in English and German", () => {
    blockedRemoval();
    expect(notice()).toContain("It would create: total credits below the required minimum.");
    expect(notice()).not.toMatch(RAW_ID);
    inGerman(blockedRemoval);
    expect(notice()).toContain("Gesamt-EC unter dem erforderlichen Minimum");
    expect(notice()).not.toContain("no longer safe");
    expect(notice()).not.toMatch(RAW_ID);
  });

  it("swap: names the missing minimum in English and German", () => {
    blockedSwap();
    expect(notice()).toContain("It would create: total credits below the required minimum.");
    expect(notice()).not.toMatch(RAW_ID);
    inGerman(blockedSwap);
    expect(notice()).toContain("Gesamt-EC unter dem erforderlichen Minimum");
    expect(notice()).not.toContain("no longer safe");
    expect(notice()).not.toMatch(RAW_ID);
  });

  it("move: says what the move would break, never a raw id, in English and German", () => {
    blockedMove();
    expect(notice()).toBe(
      "Moving MV there is no longer safe. It would create: out-of-range course placement. Regenerate the repair."
    );
    expect(notice()).not.toMatch(RAW_ID);
    inGerman(blockedMove);
    expect(notice()).toContain("MV");
    expect(notice()).not.toContain("no longer safe");
    expect(notice()).not.toMatch(RAW_ID);
  });

  it("the analytics event keeps the raw ids (only the toast is reworded)", () => {
    blockedAdd();
    expect(h.events.find((e) => e.name === "ai_apply_blocked").props.findings).toContain("total_ec_high");
  });
});
