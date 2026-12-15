// Declined-suggestion memory ledger. Moved from src/hooks/usePlanAI.test.js
// with the code (src/lib/aiExclusions.js).
import { describe, expect, it } from "vitest";
import { _decaySoftExclusions, _softExcludeCodes } from "./aiExclusions.js";

// ── Declined-suggestion memory ───────────────────────────────────────────────
// docs/plans/2026-09-18-ai-declined-memory.md. The soft half of "stop
// suggesting what I don't take": codes an earlier round SHOWED and the student
// neither added nor dismissed. Decays over N=3 further requests, because the
// student may change their mind — only ✕ means never.
describe("_decaySoftExclusions", () => {
  it("remembers the codes a round showed and the student did not take", () => {
    expect(_decaySoftExclusions({}, ["AE1", "AE2"], [])).toEqual({ AE1: 3, AE2: 3 });
  });

  it("does not remember a code the student actually added to the plan", () => {
    expect(_decaySoftExclusions({}, ["AE1", "AE2"], ["AE2"])).toEqual({ AE1: 3 });
  });

  it("expires an ignored code after exactly 3 further requests", () => {
    let ledger = _decaySoftExclusions({}, ["AE1"], []);
    expect(_softExcludeCodes(ledger)).toEqual(["AE1"]);
    ledger = _decaySoftExclusions(ledger, [], []);
    ledger = _decaySoftExclusions(ledger, [], []);
    // Still excluded on the 3rd subsequent request…
    expect(_softExcludeCodes(ledger)).toEqual(["AE1"]);
    ledger = _decaySoftExclusions(ledger, [], []);
    // …and eligible again on the 4th.
    expect(_softExcludeCodes(ledger)).toEqual([]);
  });

  it("re-arms a code to the full N when a later round shows it again", () => {
    let ledger = _decaySoftExclusions({}, ["AE1"], []);
    ledger = _decaySoftExclusions(ledger, [], []);
    expect(ledger.AE1).toBe(2);
    ledger = _decaySoftExclusions(ledger, ["AE1"], []);
    expect(ledger.AE1).toBe(3);
  });

  // The founder's actual complaint: shown three, added one, asked again, got
  // the other two back. A "reset the ledger when the plan changes" rule would
  // reintroduce exactly this, which is why there isn't one.
  it("keeps the two un-taken codes excluded after the student accepts the third", () => {
    const ledger = _decaySoftExclusions({}, ["AE1", "AE2", "AE3"], ["AE2"]);
    expect(_softExcludeCodes(ledger).sort()).toEqual(["AE1", "AE3"]);
  });

  it("drops a remembered code once it enters the plan", () => {
    let ledger = _decaySoftExclusions({}, ["AE1", "AE2"], []);
    ledger = _decaySoftExclusions(ledger, [], ["AE1"]);
    expect(_softExcludeCodes(ledger)).toEqual(["AE2"]);
  });

  it("ignores malformed entries rather than sending them to the server", () => {
    expect(_decaySoftExclusions({}, ["AE1", null, "", 7, undefined], [])).toEqual({ AE1: 3 });
  });

  it("bounds the ledger, dropping the codes closest to expiry first", () => {
    const old = {};
    // rounds: 3 so they survive the decay and the cap is what actually bites.
    for (let i = 0; i < 30; i++) old[`OLD${i}`] = 3;
    const ledger = _decaySoftExclusions(old, ["NEW1", "NEW2"], [], { rounds: 3, max: 5 });
    expect(Object.keys(ledger)).toHaveLength(5);
    // The two just shown are never the ones dropped.
    expect(ledger.NEW1).toBe(3);
    expect(ledger.NEW2).toBe(3);
  });

  it("tolerates a missing/corrupt ledger", () => {
    expect(_decaySoftExclusions(null, ["AE1"], null)).toEqual({ AE1: 3 });
    expect(_decaySoftExclusions(undefined, null, null)).toEqual({});
  });
});

describe("_softExcludeCodes", () => {
  // The server (api/_lib/agentHandler.js sanitizeCodeList) keeps the TAIL when
  // it has to truncate, so the tail must be the most recently shown codes.
  it("orders closest-to-expiry first, so a server truncation keeps the newest", () => {
    expect(_softExcludeCodes({ FRESH: 3, STALE: 1, MID: 2 })).toEqual(["STALE", "MID", "FRESH"]);
  });

  it("is deterministic for codes with the same remaining rounds", () => {
    expect(_softExcludeCodes({ B: 2, A: 2 })).toEqual(["A", "B"]);
  });

  it("returns [] for an empty or missing ledger", () => {
    expect(_softExcludeCodes({})).toEqual([]);
    expect(_softExcludeCodes(null)).toEqual([]);
  });
});
