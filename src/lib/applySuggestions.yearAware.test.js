// IDE pilot spec S3.3 (docs/plans/2026-09-23-ide-tenant.md): under the year
// layout a server-stamped period 6 must survive as the card's target at
// offset 0. Without `ctx.yearAware` the offset-0 path is today's raw slot
// comparison, which drops it.
import { describe, expect, it, vi } from "vitest";
import { applySuggestions } from "./applySuggestions.js";

const mk = (code, extra = {}) => ({ code, name: code, ec: 5, quarters: [2], category: "elective", ...extra });
const A = mk("A1");

function makeCtx(overrides = {}) {
  return {
    basePlan: [],
    C: [A],
    periodCount: 8,
    offset: 0,
    targetCategories: [],
    eligOpts: {},
    av: [A],
    avFiltered: [A],
    lightQNums: [],
    hc: {},
    ecTarget: { min: 0, max: 100 },
    categoryTargets: {},
    removalPlan: { deterministicRemovals: [], scopes: [] },
    overloadedQuarters: [],
    overMaxCategories: [],
    totalOverHardMax: false,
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
    ...overrides,
  };
}
const lastArg = (fn) => fn.mock.calls[fn.mock.calls.length - 1][0];

describe("applySuggestions — ctx.yearAware", () => {
  it("keeps a server-stamped year-2 period as the card's target", () => {
    const ctx = makeCtx({ yearAware: true });
    applySuggestions(ctx, "r", [{ code: "A1", q: 6, provenance: "ai" }], [], {}, null, []);
    expect(lastArg(ctx.setAiTargetQ)).toEqual({ A1: 6 });
  });

  it("still drops a period the course cannot run in", () => {
    const ctx = makeCtx({ yearAware: true });
    applySuggestions(ctx, "r", [{ code: "A1", q: 7, provenance: "ai" }], [], {}, null, []);
    expect(lastArg(ctx.setAiTargetQ)).toEqual({});
  });

  it("zero change: without yearAware, offset 0 keeps the raw slot comparison (period 6 dropped)", () => {
    const ctx = makeCtx();
    applySuggestions(ctx, "r", [{ code: "A1", q: 6, provenance: "ai" }], [], {}, null, []);
    expect(lastArg(ctx.setAiTargetQ)).toEqual({});
    const ctx2 = makeCtx();
    applySuggestions(ctx2, "r", [{ code: "A1", q: 2, provenance: "ai" }], [], {}, null, []);
    expect(lastArg(ctx2.setAiTargetQ)).toEqual({ A1: 2 });
  });
});
