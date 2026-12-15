import { describe, expect, it } from "vitest";
import { parseStatusArgs } from "./studyguide-status.mjs";

// Covers the argument gate of scripts/studyguide-status.mjs: bad arguments
// exit 2 before any env or database is touched. The status itself is covered
// by api/_lib/studyguide/status.test.js.

describe("parseStatusArgs", () => {
  it("accepts exactly one valid slug", () => {
    expect(parseStatusArgs(["tudelft-ide"])).toEqual({ slug: "tudelft-ide" });
  });

  it.each([
    ["no slug", []],
    ["two slugs", ["tum", "tudelft"]],
    ["a flag", ["--live"]],
    ["an uppercase slug", ["TUM"]],
    ["a slug with SQL in it", ["tum' or '1'='1"]],
  ])("exits 2 on %s", (_label, argv) => {
    expect(parseStatusArgs(argv)).toEqual({ error: expect.any(String), exitCode: 2 });
  });
});
