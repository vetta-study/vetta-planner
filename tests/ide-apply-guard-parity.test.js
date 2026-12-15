// IDE pilot spec S8.5 + /ai-pipeline-change step 4: the client Accept button
// (usePlanEdits via App.jsx getRulesConfig) and the server card gate
// (suggestionVerifier via getServerRulesConfig) reach the SAME verdict on the
// same IDE add, now that not_open_to_track can block an AI add. The client
// rules are built exactly as App.jsx getRulesConfig builds them; the server
// rules by the real getServerRulesConfig.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { getServerRulesConfig } from "../api/_lib/rulesConfig.js";
import { scopeRulesToTrack, trackEquivalentCodes } from "../src/lib/scopeRules.js";
import { AI_ADD_TOLERATED_FINDINGS, findAddBlockingFindings, isCompulsory } from "../src/lib/validation.js";

const kase = JSON.parse(fs.readFileSync("eval/golden/ide-01-dfi-missing-theme.json", "utf8"));
const cfg = JSON.parse(fs.readFileSync("scripts/catalogues/tudelft-ide.config.json", "utf8"));
const C = kase.allCourses;
const byCode = new Map(C.map((c) => [c.code, c]));

// Mirror of src/App.jsx getRulesConfig for a scoped tenant.
function clientRules(track) {
  let rc = cfg.rulesConfig;
  const scoped = scopeRulesToTrack(rc, track);
  if (scoped !== rc) rc = { ...scoped, borrowedElectives: false, trackEquivalentCodes: trackEquivalentCodes(C, track) };
  return { ...rc, expectedCompulsoryCodes: C.filter((c) => isCompulsory(c, track, "")).map((c) => c.code) };
}

async function serverRules(track) {
  return getServerRulesConfig({
    tenant: { slug: "tudelft-ide", rulesConfig: cfg.rulesConfig, featureFlags: cfg.featureFlags },
    trackCode: track,
    allCourses: C,
  });
}

function verdict(rules, code, q) {
  const before = kase.plan;
  const after = [...before, { course: byCode.get(code), assignedQ: q, displayType: "elective" }];
  return findAddBlockingFindings(before, after, [code], rules, [], new Set(), AI_ADD_TOLERATED_FINDINGS, 8, 0)
    .map((f) => f.type)
    .sort();
}

describe("IDE apply-guard parity (client getRulesConfig vs server getServerRulesConfig)", () => {
  it.each([
    ["IDEM1231", 3, []],
    ["IDEM2100-25", 5, ["not_open_to_track"]],
  ])("adding %s at period %i", async (code, q, expected) => {
    const server = await serverRules("DFI");
    const client = clientRules("DFI");
    expect(verdict(client, code, q)).toEqual(expected);
    expect(verdict(server, code, q)).toEqual(expected);
  });

  it("both sides carry the same scoped minimums, trackCode, equivalents and compulsory codes", async () => {
    const server = await serverRules("SPD24");
    const client = clientRules("SPD24");
    for (const key of ["trackCode", "categoryMinimums", "trackEquivalentCodes", "expectedCompulsoryCodes", "borrowedElectives"]) {
      expect(client[key]).toEqual(server[key]);
    }
  });
});
