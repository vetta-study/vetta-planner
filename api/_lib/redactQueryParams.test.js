import { describe, expect, it } from "vitest";
import { stripQueryParams } from "./redactQueryParams.js";

describe("stripQueryParams", () => {
  it("keeps the SQL and drops drizzle's bound values", () => {
    const msg = 'Failed query: select * from "plans" where "user_id" = $1\nparams: user_2abc,ics-token-xyz';
    const out = stripQueryParams(msg);
    expect(out).toBe('Failed query: select * from "plans" where "user_id" = $1\nparams: [redacted]');
    expect(out).not.toContain("user_2abc");
    expect(out).not.toContain("ics-token-xyz");
  });

  it("drops multi-line param payloads entirely", () => {
    expect(stripQueryParams('Failed query: x\nparams: {"a":1,\n"b":"secret"}')).not.toContain("secret");
  });

  it("leaves ordinary messages and non-strings alone", () => {
    expect(stripQueryParams("Gemini timeout after 30s")).toBe("Gemini timeout after 30s");
    expect(stripQueryParams(undefined)).toBeUndefined();
  });
});
