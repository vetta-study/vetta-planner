// _pendingAfterAccept moved here from src/hooks/usePlanAI.test.js with the
// code; the applySuggestions tests below are new with the extraction.
import { describe, expect, it, vi } from "vitest";
import { de } from "../i18n/de.js";
import {
  _pendingAfterAccept,
  _pendingRemovalsAfterAccept,
  applySuggestions,
  swapPartnerCodes,
  swapPartnerFor,
} from "./applySuggestions.js";
import { computeCategoryTargets, computeEcTarget, computePlanConstraints, reconcileToBand } from "./validation.js";

// ── reconcileAfterAccept's post-accept trim (bug reported 2026-08-29) ────────
// "recommended the right amount of ec but once i accepted one the other
// suggested course disappeared making the plan novalid".
//
// These use the REAL validation.js functions, not mocks. The whole defect was
// an ordering one — the accepted course counted once in the headroom and again
// in the list trimmed against it — so a test that mocks the EC math cannot see
// it. `reconcileAfterAccept` is stubbed in every App-level DOM test, which is
// why this went unnoticed.
describe("_pendingAfterAccept", () => {
  const mkCourse = (code, ec) => ({ code, name: code, ec, quarters: [1], category: "ergaenzungen" });
  const mkEntry = (course) => ({ course, assignedQ: 1, displayType: "elective" });
  // The REAL four TUM keys, copied from scripts/catalogues/tum.config.json.
  //
  // Two earlier fixtures were wrong in instructive ways and are recorded here
  // so neither comes back:
  //   { minTotalEC: 120, maxTotalEC: 130 } — band far too loose for the trim to
  //     fire at all, so BOTH the buggy and the fixed ordering passed. It proved
  //     nothing.
  //   { minTotalEC: 120, maxTotalEC: 122 } — reproduced the bug, but collapsed
  //     the ADVICE ceiling (122) and the HARD cap (124) into one number. A
  //     regression making computeEcTarget read hardMax instead of adviceMax
  //     would have been invisible.
  // Keeping all four distinct is what lets "trims against 122, not 124" below
  // actually discriminate.
  const RULES = {
    minTotalEC: 120,
    maxTotalEC: 120,
    maxTotalECHard: 124,
    maxTotalECAdvice: 122,
    categoryMinimums: [
      { category: "mastermodule", label: "Master's modules", min: 60 },
      { category: "ergaenzungen", label: "Ergänzungen", min: 9 },
      { category: "forschungspraxis", label: "Research practice", min: 11, max: 11 },
    ],
  };

  // 110 EC of plan, then the student accepts a 5 EC card -> 115 EC.
  const planAt = (ec) => [mkEntry(mkCourse("BULK", ec))];
  const ACCEPTED = mkCourse("ACC", 5);
  const SIBLING = mkCourse("SIB", 5);

  function bandInputs(updatedPlan) {
    const hc = computePlanConstraints(updatedPlan, RULES, [], [], new Set(), 4);
    return { hc, ecTarget: computeEcTarget(hc, {}), categoryTargets: computeCategoryTargets(hc) };
  }

  it("removes the just-accepted course from the pending list", () => {
    const planCodes = new Set(["BULK", "ACC"]);
    const out = _pendingAfterAccept([ACCEPTED, SIBLING], planCodes, {});
    expect(out.map((s) => s.course.code)).toEqual(["SIB"]);
  });

  it("carries reason, provenance and quality through for the survivors", () => {
    const out = _pendingAfterAccept([SIBLING], new Set(["BULK"]), {
      aiReasonings: { SIB: "closes the gap" },
      aiProvenance: { SIB: "agent" },
      aiQuality: { SIB: { score: 0.8 } },
    });
    expect(out[0]).toMatchObject({ reason: "closes the gap", provenance: "agent", quality: { score: 0.8 } });
  });

  it("tolerates an empty or absent suggestion list", () => {
    expect(_pendingAfterAccept([], new Set(), {})).toEqual([]);
    expect(_pendingAfterAccept(undefined, new Set(), undefined)).toEqual([]);
  });

  // THE REGRESSION. Filtering after the band pass instead of before makes the
  // trim over-fire by exactly one card, which is what left the founder's plan
  // 5 EC short of the 120 minimum.
  it("keeps the sibling suggestion alive after an accept (filter BEFORE the band pass)", () => {
    const updatedPlan = planAt(110).concat([mkEntry(ACCEPTED)]); // 115 EC
    const { hc, ecTarget, categoryTargets } = bandInputs(updatedPlan);
    expect(hc.ecRemainingToMin).toBe(5); // still 5 short of 120

    const pending = _pendingAfterAccept([ACCEPTED, SIBLING], new Set(["BULK", "ACC"]), {});
    const reconciled = reconcileToBand(pending, hc, { ecTarget, categoryTargets, pool: [] });

    expect(reconciled.map((s) => s.course.code)).toEqual(["SIB"]);
    // and accepting it would actually close the gap
    expect(115 + reconciled.reduce((s, r) => s + r.course.ec, 0)).toBeGreaterThanOrEqual(120);
  });

  it("the OLD ordering loses that sibling — this is the bug, kept as the contrast case", () => {
    const updatedPlan = planAt(110).concat([mkEntry(ACCEPTED)]);
    const { hc, ecTarget, categoryTargets } = bandInputs(updatedPlan);

    // Old code: build pending from the raw aiSug (accepted still in it), trim,
    // and only THEN drop the accepted entry.
    const stale = [ACCEPTED, SIBLING].map((c) => ({ course: c, reason: "", provenance: undefined, quality: null }));
    const planCodes = new Set(["BULK", "ACC"]);
    const oldWay = reconcileToBand(stale, hc, { ecTarget, categoryTargets, pool: [] }).filter(
      (s) => !planCodes.has(s.course.code)
    );

    const newWay = reconcileToBand(_pendingAfterAccept([ACCEPTED, SIBLING], planCodes, {}), hc, {
      ecTarget,
      categoryTargets,
      pool: [],
    });

    expect(oldWay.length).toBeLessThan(newWay.length);
    expect(oldWay.map((s) => s.course.code)).not.toContain("SIB");
  });

  // Advice ceiling (122) vs hard cap (124). computeEcTarget steers to
  // adviceMax; the gate blocks at hardMax. An 8 EC pending set fits under a
  // 124-derived band and not under a 122-derived one, so this fails loudly if
  // the two are ever swapped.
  it("trims against the advice ceiling, not the hard cap", () => {
    const updatedPlan = planAt(110).concat([mkEntry(ACCEPTED)]); // gate 115
    const { hc, ecTarget, categoryTargets } = bandInputs(updatedPlan);
    expect(ecTarget).toEqual({ min: 5, max: 7 }); // hardMax would give max 9

    const pending = _pendingAfterAccept([ACCEPTED, mkCourse("S1", 5), mkCourse("S2", 3)], new Set(["BULK", "ACC"]), {});
    const out = reconcileToBand(pending, hc, { ecTarget, categoryTargets, pool: [] });
    expect(out).toHaveLength(1);
  });

  // The exact-ceiling case is where the old ordering was worst: it dropped
  // BOTH cards and left the plan at 115, below the 120 minimum and therefore
  // unsubmittable. The fix lands it on 122 — the advice ceiling exactly.
  it("lands exactly on the advice ceiling without trimming", () => {
    const updatedPlan = planAt(110).concat([mkEntry(ACCEPTED)]);
    const { hc, ecTarget, categoryTargets } = bandInputs(updatedPlan);

    const pending = _pendingAfterAccept([ACCEPTED, mkCourse("S1", 5), mkCourse("S2", 2)], new Set(["BULK", "ACC"]), {});
    const out = reconcileToBand(pending, hc, { ecTarget, categoryTargets, pool: [] });

    expect(out.map((s) => s.course.code)).toEqual(["S1", "S2"]);
    expect(115 + out.reduce((s, r) => s + r.course.ec, 0)).toBe(122);
  });

  // The category dimension, which the earlier fixture could not reach at all:
  // without categoryMinimums, categoryHeadroom is [] and the category-aware
  // branch never runs, so courses tagged with a category only LOOKED covered.
  // forschungspraxis is min=max=11, so accepting an 11 EC one leaves zero
  // category headroom and a second must be dropped — proving the accepted
  // course is counted once in the baseline, not zero times.
  it("counts the accepted course once in its category, not zero times", () => {
    const fp = (code) => ({ code, name: code, ec: 11, quarters: [1], category: "forschungspraxis" });
    const updatedPlan = planAt(100).concat([mkEntry(fp("FP1"))]);
    const { hc, ecTarget, categoryTargets } = bandInputs(updatedPlan);
    expect(hc.categoryHeadroom.find((c) => c.category === "forschungspraxis").ec).toBe(11);

    const pending = _pendingAfterAccept([fp("FP1"), fp("FP2")], new Set(["BULK", "FP1"]), {});
    const out = reconcileToBand(pending, hc, { ecTarget, categoryTargets, pool: [] });
    expect(out).toHaveLength(0);
  });
});

// ── applySuggestions — the answer → panel-state step of askAI ───────────────
// Pure since the extraction: everything it used to close over arrives in ctx,
// so it can be driven directly with plain fixtures and spy setters. These use a
// server-verified answer (`verification` present), which is the production
// path and skips the client band backstop, so the fixtures need no EC rules.
describe("applySuggestions", () => {
  const mk = (code, extra = {}) => ({ code, name: code, ec: 5, quarters: [1, 3], category: "elective", ...extra });
  const CORE = mk("CORE1", { type: "core", category: "core" });
  const E1 = mk("E1", { type: "elective" });
  const A = mk("A1");
  const B = mk("B1");

  function makeCtx(overrides = {}) {
    const setters = {
      setAiMoveSug: vi.fn(),
      setAiRemoveSug: vi.fn(),
      setAiSug: vi.fn(),
      setAiReasonings: vi.fn(),
      setAiTargetQ: vi.fn(),
      setAiProvenance: vi.fn(),
      setAiQuality: vi.fn(),
      setAiR: vi.fn(),
      setAiError: vi.fn(),
      setAiNotice: vi.fn(),
    };
    return {
      basePlan: [
        { course: CORE, assignedQ: 1, displayType: "core" },
        { course: E1, assignedQ: 1, displayType: "elective" },
      ],
      C: [CORE, E1, A, B],
      periodCount: 4,
      offset: 0,
      targetCategories: [],
      eligOpts: {},
      av: [A, B],
      avFiltered: [A, B],
      lightQNums: [],
      hc: {},
      ecTarget: { min: 0, max: 100 },
      categoryTargets: {},
      removalPlan: { deterministicRemovals: [], scopes: [] },
      overloadedQuarters: [],
      overMaxCategories: [],
      totalOverHardMax: false,
      ...setters,
      ...overrides,
    };
  }
  const lastArg = (fn) => fn.mock.calls[fn.mock.calls.length - 1][0];

  it("accepts resolvable adds, keeping a legal column and the server's provenance and quality", () => {
    const ctx = makeCtx();
    applySuggestions(
      ctx,
      "Because.",
      [
        { code: "A1", reason: "fits", q: 3, provenance: "ai" },
        { code: "B1", reason: "tops up", q: 2, provenance: "auto" },
      ],
      [],
      {},
      { A1: { score: 0.9 } },
      []
    );
    expect(lastArg(ctx.setAiSug)).toEqual([A, B]);
    expect(lastArg(ctx.setAiReasonings)).toEqual({ A1: "fits", B1: "tops up" });
    // B1 does not run in column 2, so its placement is dropped, not trusted.
    expect(lastArg(ctx.setAiTargetQ)).toEqual({ A1: 3 });
    expect(lastArg(ctx.setAiProvenance)).toEqual({ A1: "ai", B1: "auto" });
    expect(lastArg(ctx.setAiQuality)).toEqual({ A1: { score: 0.9 }, B1: null });
    expect(lastArg(ctx.setAiR)).toBe("Because.");
    expect(lastArg(ctx.setAiNotice)).toBe("");
    expect(ctx.setAiError).not.toHaveBeenCalled();
  });

  it("rejects unresolvable codes, compulsory removals and illegal moves, and says so", () => {
    const ctx = makeCtx();
    applySuggestions(
      ctx,
      "Reasoning.",
      [{ code: "NOPE" }, { code: "A1", reason: "ok" }],
      [
        { code: "CORE1", reason: "too much" },
        { code: "E1", reason: "overload" },
        { code: "GHOST", reason: "not in plan" },
      ],
      { droppedCodes: ["X"] },
      null,
      [
        { code: "E1", to: 3, reason: "spread" },
        { code: "E1", to: 2, reason: "not offered" },
        { code: "E1", to: 1, reason: "already there" },
        { code: "GHOST", to: 3 },
      ]
    );
    expect(lastArg(ctx.setAiSug)).toEqual([A]);
    expect(lastArg(ctx.setAiRemoveSug)).toEqual([{ code: "E1", reason: "overload" }]);
    expect(lastArg(ctx.setAiMoveSug)).toEqual([{ code: "E1", from: 1, to: 3, reason: "spread" }]);
    // One client-side unresolved code + one server-dropped code.
    expect(lastArg(ctx.setAiNotice)).toContain("2 suggestion(s) were adjusted or removed");
  });

  // Removals become swaps: the server-verified pairing reaches the card.
  it("carries a removal's swapFor through to the pending removal card", () => {
    const ctx = makeCtx();
    applySuggestions(
      ctx,
      "Swap.",
      [{ code: "A1", reason: "replaces E1" }],
      [{ code: "E1", reason: "Q1 is heavy", swapFor: "A1" }],
      {},
      null,
      []
    );
    expect(lastArg(ctx.setAiRemoveSug)).toEqual([{ code: "E1", reason: "Q1 is heavy", swapFor: "A1" }]);
    expect(lastArg(ctx.setAiSug)).toEqual([A]);
  });

  // 2026-09-25, tum-sandbox: the model paired LRG0100 with MW0258 (a lab
  // course); the verifier refused it, yet the panel showed the model's
  // "MW0258 is a suitable replacement …" with no swap card. The server now
  // reports the dropped swap and the panel says what happened, ahead of the
  // model's reasoning (which may also explain adds that did survive).
  describe("a swap the server did not keep as the model proposed it", () => {
    const MASTERS = { type: "category_low", category: "mastermodule", label: "Master's modules", min: 60 };
    const hc = { categoryHeadroom: [{ category: "mastermodule", label: "Mastermodule", min: 60 }] };
    const MODEL_REASONING = "MW0258 is a suitable replacement for LRG0100, bringing the total EC to 120.";
    const dropped = (extra) => ({
      code: "LRG0100",
      swapFor: "MW0258",
      replacement: null,
      removedAlone: false,
      ...extra,
    });
    const shownFor = (droppedSwaps, ctxOverrides = {}, reasoning = MODEL_REASONING) => {
      const ctx = makeCtx(ctxOverrides);
      applySuggestions(ctx, reasoning, [], [], { droppedSwaps }, null, []);
      return lastArg(ctx.setAiR);
    };

    it("puts the note ahead of the model's reasoning when nothing replaced the swap", () => {
      const ctx = makeCtx({ hc });
      const verification = {
        droppedCodes: ["MW0258", "LRG0100"],
        adjustedRemovals: ["LRG0100"],
        droppedSwaps: [dropped({ broken: MASTERS })],
      };
      applySuggestions(ctx, MODEL_REASONING, [], [], verification, null, []);
      // Label from the live (locale-overlaid) rules, not the server's English copy.
      expect(lastArg(ctx.setAiR)).toBe(
        "The replacement the AI picked (MW0258) would take Mastermodule below 60 EC, so it was not offered. Try again, or ask for a course that counts toward Mastermodule. " +
          MODEL_REASONING
      );
      expect(lastArg(ctx.setAiNotice)).toContain("3 suggestion(s) were adjusted or removed");
      expect(ctx.setAiError).not.toHaveBeenCalled();
    });

    it("names the replacement repair offered instead", () => {
      const ctx = makeCtx({ hc });
      const verification = {
        droppedCodes: ["MW0258"],
        droppedSwaps: [dropped({ code: "E1", replacement: "A1", broken: MASTERS })],
      };
      applySuggestions(ctx, "", [{ code: "A1" }], [{ code: "E1", swapFor: "A1" }], verification, null, []);
      expect(lastArg(ctx.setAiR)).toBe(
        "The replacement the AI picked (MW0258) would take Mastermodule below 60 EC, so it was not offered. A1 keeps the plan valid and is offered instead."
      );
      expect(lastArg(ctx.setAiRemoveSug)).toEqual([{ code: "E1", reason: "", swapFor: "A1" }]);
    });

    // PR #151 review, BLOCKING: FLEX is capped at 15 EC. A ceiling finding
    // arrives as {type} only and must never read as "below … EC".
    it("says 'would break a degree requirement' for a ceiling finding, never 'below'", () => {
      const shown = shownFor([dropped({ swapFor: "FLX", broken: { type: "column_high" } })], { hc }, "");
      expect(shown).toBe(
        "The replacement the AI picked (FLX) would break a degree requirement, so it was not offered. Try again, or ask for a different course."
      );
      expect(shown).not.toContain("below");
    });

    // A stale or foreign shape that still carries min on a ceiling type.
    it("ignores a min on a finding that is not a minimum", () => {
      const shown = shownFor(
        [dropped({ swapFor: "FLX", broken: { type: "column_high", key: "FLEX", label: "Flex", min: 0 } })],
        {},
        ""
      );
      expect(shown).not.toContain("below");
      expect(shown).not.toContain("counts toward");
    });

    // PR #151 review, IMPORTANT 1: the removal card still shows, so "try
    // again" would contradict the screen.
    it("says the course is removed on its own when its removal card survived", () => {
      const shown = shownFor([dropped({ code: "E3", removedAlone: true, broken: { type: "total_ec_high" } })], {}, "");
      expect(shown).toBe(
        "The replacement the AI picked (MW0258) would break a degree requirement, so it was not offered. E3 can still be removed on its own; the plan stays valid without a replacement."
      );
    });

    // PR #151 review, IMPORTANT 2: with nothing broken, never claim it was.
    it("never says 'would break' when the server found nothing broken", () => {
      const shown = shownFor([dropped({ swapFor: "NOPE", broken: null })], {}, "");
      expect(shown).toBe(
        "The replacement the AI picked (NOPE) could not be used, so it was not offered. Try again, or ask for a different course."
      );
    });

    it("has a German translation for every sentence it can say", () => {
      for (const key of [
        "The replacement the AI picked ({code}) would take {label} below {min} EC, so it was not offered.",
        "The replacement the AI picked ({code}) would break a degree requirement, so it was not offered.",
        "The replacement the AI picked ({code}) could not be used, so it was not offered.",
        "{code} keeps the plan valid and is offered instead.",
        "{code} can still be removed on its own; the plan stays valid without a replacement.",
        "Try again, or ask for a course that counts toward {label}.",
        "Try again, or ask for a different course.",
      ]) {
        expect(de[key], key).toBeTruthy();
        for (const token of key.match(/\{\w+\}/g) || []) expect(de[key]).toContain(token);
      }
    });

    it("leaves the reasoning alone when every swap survived", () => {
      const ctx = makeCtx();
      applySuggestions(ctx, "Swap.", [{ code: "A1" }], [{ code: "E1", swapFor: "A1" }], {}, null, []);
      expect(lastArg(ctx.setAiR)).toBe("Swap.");
    });
  });

  it("keeps the panel open with an error when the answer holds nothing usable", () => {
    const ctx = makeCtx();
    applySuggestions(ctx, "", [], [], {}, null, []);
    expect(lastArg(ctx.setAiSug)).toEqual([]);
    expect(lastArg(ctx.setAiError)).toMatch(/couldn't find any suggestions/);
  });

  it("uses the degraded copy when the server says the model produced nothing", () => {
    const ctx = makeCtx();
    applySuggestions(ctx, "", [{ code: "A1", provenance: "auto" }], [], { degraded: true }, null, []);
    expect(lastArg(ctx.setAiR)).toMatch(/Showing default picks instead/);
    expect(lastArg(ctx.setAiNotice)).toContain("Some requirements may still need manual attention.");
  });

  it("feeds _pendingAfterAccept: accepting one card leaves its sibling pending with its metadata", () => {
    const ctx = makeCtx();
    applySuggestions(
      ctx,
      "r",
      [
        { code: "A1", reason: "first", provenance: "ai" },
        { code: "B1", reason: "second", provenance: "auto" },
      ],
      [],
      {},
      null,
      []
    );
    const pending = _pendingAfterAccept(lastArg(ctx.setAiSug), new Set(["CORE1", "E1", "A1"]), {
      aiReasonings: lastArg(ctx.setAiReasonings),
      aiProvenance: lastArg(ctx.setAiProvenance),
      aiQuality: lastArg(ctx.setAiQuality),
    });
    expect(pending).toEqual([{ course: B, reason: "second", provenance: "auto", quality: null }]);
  });
});

describe("_pendingRemovalsAfterAccept", () => {
  const el = (code) => ({ course: { code, type: "elective" }, assignedQ: 1, displayType: "elective" });
  const plan = [el("E1"), el("E2"), { ...el("C1"), displayType: "core" }];
  const pendingA1 = new Set(["A1"]);

  it("drops an unpaired removal once nothing is overloaded", () => {
    expect(_pendingRemovalsAfterAccept([{ code: "E1" }], plan, false, pendingA1)).toEqual([]);
    expect(_pendingRemovalsAfterAccept([{ code: "E1" }], plan, true, pendingA1)).toEqual([{ code: "E1" }]);
  });

  it("keeps a swap while its partner is still pending, overloaded or not", () => {
    const swap = { code: "E2", swapFor: "A1" };
    expect(_pendingRemovalsAfterAccept([swap], plan, false, pendingA1)).toEqual([swap]);
  });

  it("keeps a swap whose partner is already in the plan", () => {
    const swap = { code: "E2", swapFor: "E1" };
    expect(_pendingRemovalsAfterAccept([swap], plan, false, new Set())).toEqual([swap]);
  });

  it("drops a swap whose partner is neither pending nor planned — a dead Remove row", () => {
    expect(_pendingRemovalsAfterAccept([{ code: "E2", swapFor: "A1" }], plan, true, new Set())).toEqual([]);
  });

  it("still drops a swap whose course left the plan or is compulsory", () => {
    expect(_pendingRemovalsAfterAccept([{ code: "GONE", swapFor: "A1" }], plan, true, pendingA1)).toEqual([]);
    expect(_pendingRemovalsAfterAccept([{ code: "C1", swapFor: "A1" }], plan, true, pendingA1)).toEqual([]);
  });
});

// One rule for "is this removal an open swap, and with which course" — used by
// the hook that applies it and both surfaces that render it.
describe("swapPartnerFor / swapPartnerCodes", () => {
  const course = (code) => ({ code, name: code, ec: 5 });
  const el = (code, extra) => ({ course: course(code), assignedQ: 1, displayType: "elective", ...extra });
  const pending = [course("IN")];

  it("returns the pending add a removal is paired with", () => {
    expect(swapPartnerFor({ code: "OUT", swapFor: "IN" }, [el("OUT")], pending)).toEqual(course("IN"));
    expect([...swapPartnerCodes([{ code: "OUT", swapFor: "IN" }], [el("OUT")], pending)]).toEqual(["IN"]);
  });

  it("is null for no swapFor, a self-swap, a partner already planned or no longer pending", () => {
    expect(swapPartnerFor({ code: "OUT" }, [el("OUT")], pending)).toBeNull();
    expect(swapPartnerFor({ code: "OUT", swapFor: "OUT" }, [el("OUT")], [course("OUT")])).toBeNull();
    expect(swapPartnerFor({ code: "OUT", swapFor: "IN" }, [el("OUT"), el("IN")], pending)).toBeNull();
    expect(swapPartnerFor({ code: "OUT", swapFor: "IN" }, [el("OUT")], [])).toBeNull();
  });

  it("is null when the removal's course left the plan or is compulsory", () => {
    expect(swapPartnerFor({ code: "OUT", swapFor: "IN" }, [], pending)).toBeNull();
    expect(swapPartnerFor({ code: "OUT", swapFor: "IN" }, [el("OUT", { compulsory: true })], pending)).toBeNull();
  });
});
