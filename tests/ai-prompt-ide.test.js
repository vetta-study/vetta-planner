// IDE pilot spec S10 (docs/plans/2026-09-23-ide-tenant.md): what changes in
// the prompt for tudelft-ide — the IDEM code prefix on both AI paths, the
// tenant's own EC band, the two-year PLAN STRUCTURE block — built from the
// golden case eval/golden/ide-01-dfi-missing-theme.json. The byte-identity
// of every other tenant's prompt is tests/ai-prompt-zero-change.test.js.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => ({ last: null }));
vi.mock("../api/_lib/agentLoop.js", () => ({
  runAgent: async (args) => {
    captured.last = args;
    return { ok: false, status: 599, data: { stopReason: "stubbed" }, hops: 0 };
  },
}));

const { buildAndRunAgent, MODE_CONFIG } = await import("../api/_lib/agentHandler.js");
const { OUTPUT_INSTRUCTION, OUTPUT_INSTRUCTION_REQUESTED_SWAP } = await import("../api/_lib/agentModeConfig.js");
const { assembleContext, buildSuggestionPrompt, buildFewShotBlock, contextToPromptBlocks, buildStructureRulesBlock } =
  await import("../api/_lib/assembleContext.js");

const kase = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, "../eval/golden/ide-01-dfi-missing-theme.json"), "utf8")
);

async function agentPrompt(mode = "suggest", message = "") {
  await buildAndRunAgent({
    res: null,
    wantsStream: false,
    mode,
    message,
    body: { tenantName: "TU Delft IDE" },
    user: null,
    tenantId: null,
    safePlan: kase.plan,
    safeRulesConfig: kase.rulesConfig,
    safeAllCourses: kase.allCourses,
    rawIntent: kase.intent,
    excludeCodes: [],
    targetCategories: [],
    deadlineMs: Date.now() + 60_000,
    modeConfig: MODE_CONFIG[mode],
    periodCount: 8,
    splitCourseCodes: [],
    offset: 0,
  });
  return captured.last;
}

async function chatPrompt() {
  const ctx = await assembleContext({
    tenantId: null,
    plan: kase.plan,
    rulesConfig: kase.rulesConfig,
    allCourses: kase.allCourses,
    intent: kase.intent,
    periodCount: 8,
    offset: 0,
  });
  return buildSuggestionPrompt(ctx, { tenantName: "TU Delft IDE", trackName: "Design for Interaction" });
}

describe("IDE prompt (S10)", () => {
  it("/api/agent: IDEM few-shot codes and the two-year structure block, for suggest and coach", async () => {
    for (const mode of ["suggest", "coach"]) {
      const { system } = await agentPrompt(mode);
      expect(system).toContain(buildFewShotBlock("IDEM", { toolAware: true }));
      expect(system).not.toContain(buildFewShotBlock("AE", { toolAware: true }));
      expect(system).toContain("PLAN STRUCTURE");
      expect(system).toContain("This plan spans 8 quarters (Q1-Q8) over 2 years: Q1-Q4 are year 1, Q5-Q8 are year 2.");
      expect(system).toContain("Course offerings repeat every 4 quarters.");
      expect(system).not.toContain("semesters (Sem 1-8)");
    }
  });

  it("/api/chat: IDEM in the JSON template and few-shot, the tenant's 10-20 EC band", async () => {
    const { system, message } = await chatPrompt();
    expect(message).toContain('"code":"IDEMXXXX"');
    expect(message).toContain("Target 10-20 EC/Q.");
    expect(message).not.toContain("Target 12-19 EC/Q.");
    expect(system).toContain(buildFewShotBlock("IDEM"));
  });

  it("the structure block stays empty for a 4-period plan or without periodsPerYear", () => {
    expect(buildStructureRulesBlock({ periodCount: 4, rulesConfig: kase.rulesConfig })).toBe("");
    const { periodsPerYear, ...unlabelled } = kase.rulesConfig.planStructure;
    expect(periodsPerYear).toBe(4);
    const noYear = { ...kase.rulesConfig, planStructure: unlabelled };
    expect(buildStructureRulesBlock({ periodCount: 8, rulesConfig: noYear })).toBe("");
  });
});

// PR #150/#151's requested swaps on the IDE tenant: findRequestedSwaps reads
// the IDE plan's removable entries, the REQUESTED SWAP block renders beside the
// PLAN STRUCTURE block, and the swap gate replaces the plain output instruction.
describe("requested swap on tudelft-ide (#150/#151)", () => {
  const sent = (args) => JSON.stringify(args);
  const quoted = (s) => JSON.stringify(s).slice(1, -1);

  it("an elective the student asks to replace gets the REQUESTED SWAP block and gate", async () => {
    const args = await agentPrompt("suggest", "Replace Advanced Visualisation for Design with a user research course");
    expect(args.system).toContain("REQUESTED SWAP");
    expect(args.system).toMatch(/- IDEM202 \(5 EC\): put it in `remove`/);
    expect(args.system).toContain("PLAN STRUCTURE");
    expect(sent(args)).toContain(quoted(OUTPUT_INSTRUCTION_REQUESTED_SWAP));
  });

  it("a compulsory DfI course is refused in the block, and the gate stays closed", async () => {
    const args = await agentPrompt("suggest", "Replace Dare to Design Studio with something else");
    expect(args.system).toContain("- IDEM1100 is compulsory: it cannot be removed or swapped");
    expect(sent(args)).toContain(quoted(OUTPUT_INSTRUCTION));
    expect(sent(args)).not.toContain(quoted(OUTPUT_INSTRUCTION_REQUESTED_SWAP));
  });
});

describe("pitfalls overload figure (S10)", () => {
  const pitfalls = {
    sampleSize: 5,
    prerequisiteConflicts: [],
    missingCompulsory: [],
    overloadedQuarters: [{ quarter: 3, count: 2 }],
  };
  const render = (rulesConfig) => contextToPromptBlocks({ constraints: {}, pitfalls, rulesConfig });

  it("IDE reads its own cap", () => {
    expect(render({ quarterLabel: "Q", quarterOverloadEC: 20 })).toContain("overloaded (>20 EC)");
  });

  it("zero change: TUM keeps 19 despite quarterOverloadEC 35, TU Delft (no key) keeps 19", () => {
    expect(render({ quarterLabel: "Sem", quarterOverloadEC: 35 })).toContain("overloaded (>19 EC)");
    expect(render({ quarterLabel: "Q" })).toContain("overloaded (>19 EC)");
  });
});
