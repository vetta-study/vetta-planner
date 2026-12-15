// IDE pilot spec S10 zero-change proof (docs/plans/2026-09-23-ide-tenant.md):
// the prompts the model sees for tum, tum-sandbox and tudelft stay
// byte-identical. For every existing golden case in eval/golden/ (tud-*,
// tum-*) this renders
//   - the /api/agent prompt (buildAndRunAgent, with runAgent stubbed so no
//     model is called): system prompt + user turn, and
//   - the /api/chat one-shot prompt (assembleContext + buildSuggestionPrompt):
//     system + message,
// and compares their SHA-256 against tests/fixtures/ai-prompt-hashes.json.
//
// That fixture was recorded from the branch base BEFORE the IDE prompt change
// (RECORD_PROMPT_HASHES=1 npx vitest run tests/ai-prompt-zero-change.test.js
// in a checkout of the base commit). Never re-record it to make this pass: a
// mismatch means an existing tenant's prompt changed. Re-recorded once, from
// the new branch base origin/feat/ide-two-year-layout ad1dc9f, after main's
// #148 (removals become swaps) changed every tenant's prompt; the merged
// branch matched that base on all 31 cases. Extended (not re-recorded) from
// base 62edb44 (main v0.28.3.0) when main's #150 added the golden case
// tum-16-requested-swap-valid-plan: the base recording left all 31 existing
// hashes unchanged and added only tum-16.
// tum-16 alone re-recorded (SUGGEST_CACHE_VERSION v35): it is the only golden
// case whose rulesConfig carries moduleColumns, and its prompt now tags each
// elective with its column and names the courses that close a short column —
// the intended fix for plans filled to 120 EC with an empty Propulsion column.
// All cases re-recorded (SUGGEST_CACHE_VERSION v36, PROMPT_VERSION p4): every
// suggest/coach prompt now carries REASONING_VOICE_INSTRUCTION and rewritten
// few-shot examples (second person, courses named, no over-claiming) — the
// intended fix for the third-person, code-listing summary in the 2026-10-04
// TUM QA (docs/qa/2026-10-04-tum-student-flow.md).
// All cases re-recorded again (SUGGEST_CACHE_VERSION v37, PROMPT_VERSION p5):
// every prompt now carries the tenant period-vocabulary line and the
// own-category / "you only suggest" rules, TUM few-shot examples say "Sem 1",
// and electives on tenants with labelled categories carry `categoryLabel` —
// the intended fix for the live check after #186 ("in quarter 2" on TUM, a Lab
// course explained as Supplementary modules, German "Ich habe … hinzugefügt").
import { createHash } from "node:crypto";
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
const { assembleContext, buildSuggestionPrompt } = await import("../api/_lib/assembleContext.js");

const GOLDEN_DIR = path.resolve(import.meta.dirname, "../eval/golden");
const FIXTURE = path.resolve(import.meta.dirname, "fixtures/ai-prompt-hashes.json");
const RECORD = process.env.RECORD_PROMPT_HASHES === "1";

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const caseFiles = fs
  .readdirSync(GOLDEN_DIR)
  .filter((f) => /^(tud|tum)-.*\.json$/.test(f))
  .sort();

async function agentPromptHash(kase) {
  const mode = kase.mode || "suggest";
  captured.last = null;
  await buildAndRunAgent({
    res: null,
    wantsStream: false,
    mode,
    message: kase.request || kase.promptOpts?.request || "",
    body: { tenantName: kase.tenantName || kase.promptOpts?.tenantName || "MSc Study Planner" },
    user: null,
    tenantId: null,
    safePlan: kase.plan || [],
    safeRulesConfig: kase.rulesConfig || {},
    safeAllCourses: kase.allCourses || [],
    rawIntent: kase.intent || {},
    ecTargetMin: kase.promptOpts?.ecTargetMin,
    excludeCodes: kase.promptOpts?.excludeCodes || [],
    targetCategories: kase.promptOpts?.targetCategories || [],
    locale: kase.locale || kase.promptOpts?.locale,
    deadlineMs: Date.now() + 60_000,
    modeConfig: MODE_CONFIG[mode],
    periodCount: kase.periodCount ?? 4,
    splitCourseCodes: kase.splitCourseCodes || [],
    offset: kase.offset ?? 0,
  });
  const { system, messages } = captured.last;
  return sha(`${system}\n--USER--\n${messages[0].content}`);
}

async function chatPromptHash(kase) {
  const ctx = await assembleContext({
    tenantId: null,
    plan: kase.plan || [],
    rulesConfig: kase.rulesConfig || {},
    allCourses: kase.allCourses || [],
    intent: kase.intent || {},
    userId: null,
    periodCount: kase.periodCount ?? 4,
    offset: kase.offset ?? 0,
  });
  const built = buildSuggestionPrompt(ctx, {
    tenantName: kase.tenantName || kase.promptOpts?.tenantName || "MSc Study Planner",
    trackName: kase.intent?.trackName,
    profileName: kase.intent?.profileName,
    request: kase.request || kase.promptOpts?.request || "",
    excludeCodes: kase.promptOpts?.excludeCodes || [],
    targetCategories: kase.promptOpts?.targetCategories || [],
    locale: kase.locale || kase.promptOpts?.locale,
  });
  return sha(`${built.system}\n--USER--\n${built.message}`);
}

describe("AI prompts for existing tenants are byte-identical (IDE S10 zero change)", () => {
  const recorded = {};
  const expected = RECORD ? {} : JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

  it("covers every tud-/tum- golden case", () => {
    expect(caseFiles.length).toBeGreaterThanOrEqual(30);
    if (!RECORD) expect(Object.keys(expected).sort()).toEqual(caseFiles.map((f) => f.replace(/\.json$/, "")));
  });

  it.each(caseFiles)("%s", async (file) => {
    const kase = JSON.parse(fs.readFileSync(path.join(GOLDEN_DIR, file), "utf8"));
    const id = file.replace(/\.json$/, "");
    const hashes = { agent: await agentPromptHash(kase), chat: await chatPromptHash(kase) };
    if (RECORD) {
      recorded[id] = hashes;
      fs.writeFileSync(FIXTURE, `${JSON.stringify({ ...readExisting(), ...recorded }, null, 2)}\n`);
      return;
    }
    expect(hashes).toEqual(expected[id]);
  });
});

function readExisting() {
  try {
    return JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  } catch {
    return {};
  }
}
