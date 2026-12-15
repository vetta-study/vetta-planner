// applySuggestions.js (client) and suggestionVerifier.js (server) both decide "may
// this course sit in this column". If they ever disagree, the student sees
// "couldn't be added at that quarter" on a move the AI was told was fine.
// Both call allowedPeriods with the same four arguments, so parity reduces to
// (a) the shared predicate behaving consistently across the whole matrix, and
// (b) neither site dropping the offset argument on its way there.
//
// Run with: npx vitest run api/_lib/applyGuardParity.test.js

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { allowedPeriods } from "../../src/lib/planStructure.js";

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("apply-guard parity", () => {
  it("the shared predicate is total over every offering pattern, column, plan length and offset", () => {
    const patterns = [[1], [2], [3], [4], [1, 3], [2, 4], [1, 2, 3, 4], []];
    for (const quarters of patterns) {
      for (const n of [4, 6, 8]) {
        for (const offset of [0, 1, 2, 3]) {
          const legal = allowedPeriods({ quarters }, n, undefined, offset);
          // Every legal period is inside the plan, and legality is decided
          // purely by the calendar slot the offset maps that column onto.
          for (const p of legal) {
            expect(p).toBeGreaterThanOrEqual(1);
            expect(p).toBeLessThanOrEqual(n);
            expect(quarters.includes(((p - 1 + offset) % 4) + 1)).toBe(true);
          }
          // ...and nothing legal was left out.
          for (let p = 1; p <= n; p++) {
            if (quarters.includes(((p - 1 + offset) % 4) + 1)) expect(legal).toContain(p);
          }
        }
      }
    }
  });

  // The drift this pair actually suffers is one side forgetting the offset
  // argument, which no behavioural test can see because both sides then agree
  // at offset 0 — which is every test fixture. Assert the call shape itself.
  it("neither apply-guard call site drops the offset argument", () => {
    const client = read("../../src/lib/applySuggestions.js");
    const server = read("./suggestionVerifier.js");
    const guardCalls = (src) => src.match(/allowedPeriods\(\s*entry\.course[^)]*\)/g) || [];
    const clientCalls = guardCalls(client);
    const serverCalls = guardCalls(server);
    expect(clientCalls.length).toBeGreaterThan(0);
    expect(serverCalls.length).toBeGreaterThan(0);
    for (const call of [...clientCalls, ...serverCalls]) {
      expect(call).toContain("offset");
    }
  });

  // The MOVE guard was made offset-aware; the sibling ADD guard a few lines
  // below it was not, and kept comparing the model's column against raw
  // catalogue slots. The model is prompted in the student's own column
  // numbering, so at a non-zero offset that comparison rejected essentially
  // every column it proposed and silently fell back to a default placement —
  // no error, no event, just a worse plan for every spring student.
  it("the add-path guard reads legal columns, not raw catalogue slots", () => {
    const client = read("../../src/lib/applySuggestions.js");
    const start = client.indexOf("var legalQs");
    const end = client.indexOf(";", client.indexOf("var validQ", start));
    expect(start, "the add-path placement guard moved or was rewritten — re-check it").toBeGreaterThan(-1);
    const addGuard = client.slice(start, end + 1);
    expect(addGuard).toContain("allowedPeriods");
    expect(addGuard).toContain("offset");
    expect(addGuard).toContain("periodCount");
    // The raw-slot comparison must survive ONLY as the explicit offset-0
    // branch, never as the sole path.
    expect(addGuard).toContain("course.quarters");
    expect(addGuard.indexOf("offset")).toBeLessThan(addGuard.indexOf("course.quarters"));
  });
});
