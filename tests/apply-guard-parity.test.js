import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The client/server apply-guard parity trap, as a source-level ratchet.
 *
 * src/hooks/usePlanEdits.js (aiApplyBlocked, moved out of src/App.jsx on
 * 2026-09-24) and api/_lib/suggestionVerifier.js call the
 * SAME guard, findAddBlockingFindings / findNewValidationFindings. If one side
 * passes the student's intake offset and the other does not, the verifier
 * approves a suggestion the client then refuses -- the student sees a card
 * appear and bounce, with no explanation available to them. Both sides dropped
 * the offset until 2026-09-08; they were fixed together in one commit for
 * exactly this reason.
 *
 * This is deliberately a SOURCE check, not a behavioural one, and it is worth
 * saying why rather than leaving a reader to assume the weaker thing was the
 * lazy thing. A behavioural test at the verifySuggestions level cannot isolate
 * the difference: assignPlacementQuarters chooses an add's period using the
 * same offset, so the add lands legally whichever offset you pass and no
 * placement finding arises on either side. The behavioural coverage lives one
 * layer down, on the guard itself, in src/lib/validation.test.js ("the apply
 * guard runs in the student's own intake columns"). What is left uncovered
 * there -- and only here -- is a caller silently dropping the argument.
 *
 * Scanned by GLOB rather than a hardcoded file list: the invariant is
 * repo-wide, and a two-file list cannot see the third caller nobody has
 * written yet. That was this file's own weakness on the day it was added.
 */

// Every call to one of the three guard entry points. The trailing "(" is what
// keeps an import statement, which names all three, from matching.
const GUARD_CALL = /\b(findNewValidationFindings|findAddBlockingFindings|pairedRemovalsForAdd)\s*\(/g;

// src/lib/validation.js DECLARES all three. Its own definitions and internal
// delegation are not call sites in the sense meant here.
const DECLARING_FILE = "src/lib/validation.js";

function sourceFiles(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules") sourceFiles(f, out);
    } else if (/\.(js|jsx)$/.test(e.name) && !/\.test\./.test(e.name)) {
      out.push(f.split(sep).join("/"));
    }
  }
  return out;
}

function callSites(src) {
  const out = [];
  for (const m of src.matchAll(GUARD_CALL)) {
    // Walk to the matching close paren so nested calls do not truncate us.
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === "(") depth++;
      else if (src[i] === ")") depth--;
    }
    out.push({ fn: m[1], args: src.slice(m.index + m[0].length, i - 1) });
  }
  return out;
}

// Line comments removed first: several of these call sites carry a long
// explanatory comment as their last line, and matching on that would let a
// call whose real last argument is periodCount pass.
const lastArgOf = (args) => args.replace(/\/\/[^\n]*/g, "").split(",").pop().trim();

describe("every caller of the AI apply guard passes the intake offset", () => {
  const sources = {};
  for (const f of [...sourceFiles("src"), ...sourceFiles("api")]) {
    if (f === DECLARING_FILE) continue;
    const src = readFileSync(f, "utf8");
    if (callSites(src).length > 0) sources[f] = src;
  }

  it("still finds the callers at all", () => {
    // If a rename or a refactor makes this list empty, every assertion below
    // would vacuously pass and the ratchet would be silently dead.
    const found = Object.keys(sources);
    expect(found).toContain("src/hooks/usePlanEdits.js");
    expect(found).toContain("api/_lib/suggestionVerifier.js");
  });

  for (const [file, src] of Object.entries(sources)) {
    it(`${file} passes an offset to every apply-guard call`, () => {
      for (const site of callSites(src)) {
        // The offset is the last positional argument of all three functions.
        const last = lastArgOf(site.args);
        expect(
          /offset/i.test(last),
          `${file}: ${site.fn}(...) ends on "${last}", not an offset argument. ` +
            "If you are removing the offset, remove it from EVERY caller in the same commit."
        ).toBe(true);
      }
    });
  }
});
