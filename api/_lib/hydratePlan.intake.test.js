// The §3.3 constraint from
// docs/superpowers/specs/2026-09-08-intake-autumn-spring-design.md, asserted
// rather than assumed: the server-side offset is a pure function of
// (tenant rules, plan OWNER's intake) and is never cached in module scope.
//
// Run with: npx vitest run api/_lib/hydratePlan.intake.test.js

import { describe, expect, it } from "vitest";
import { intakeOffset } from "../../src/lib/planStructure.js";

describe("server-side intake offset resolution", () => {
  const rules = { intake: { springOffset: 2 } };

  it("holds no state between two requests with different intakes", () => {
    // The offset must be a pure function of (tenant rules, owner intake).
    // If this ever fails, something is caching it in module scope — which in a
    // warm serverless instance leaks one student's calendar to the next.
    expect(intakeOffset(rules, "spring")).toBe(2);
    expect(intakeOffset(rules, "autumn")).toBe(0);
    expect(intakeOffset(rules, "spring")).toBe(2);
  });

  it("is 0 when the tenant has intakeChoice off", () => {
    // The caller must not even ask for an offset when the flag is off; this
    // asserts the fallback is still safe if it does.
    expect(intakeOffset({}, "spring")).toBe(0);
  });
});
