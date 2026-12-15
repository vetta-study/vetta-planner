// Tests for hashClientIp() — the IP pseudonymiser used for rate-limit keys.
// Run with: npx vitest run api/_lib/anonId.test.js

import { describe, expect, it } from "vitest";
import { hashClientIp } from "./anonId.js";

describe("hashClientIp", () => {
  it("returns 32 hex chars", () => {
    expect(hashClientIp("203.0.113.7")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("is stable for the same IP and differs between IPs", () => {
    expect(hashClientIp("203.0.113.7")).toBe(hashClientIp("203.0.113.7"));
    expect(hashClientIp("203.0.113.7")).not.toBe(hashClientIp("203.0.113.8"));
  });

  it("never returns the IP itself", () => {
    expect(hashClientIp("203.0.113.7")).not.toContain("203.0.113.7");
  });

  it("hashes a missing IP instead of throwing", () => {
    expect(hashClientIp(undefined)).toMatch(/^[0-9a-f]{32}$/);
  });
});
