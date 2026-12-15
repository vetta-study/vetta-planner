import { describe, expect, it } from "vitest";
import { fingerprint, normalize } from "./fingerprint.js";

describe("normalize", () => {
  it("strips UUIDs, timestamps, and bare integers", () => {
    expect(normalize("user 123e4567-e89b-12d3-a456-426614174000 not found")).toBe("user <uuid> not found");
    expect(normalize("failed at 2026-07-01T12:34:56.789Z")).toBe("failed at <ts>");
    expect(normalize("retrying after 3 attempts, code 500")).toBe("retrying after <n> attempts, code <n>");
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(normalize("  Timeout ERROR  ")).toBe("timeout error");
  });

  it("handles null/undefined/empty input without throwing", () => {
    expect(normalize(null)).toBe("");
    expect(normalize(undefined)).toBe("");
    expect(normalize("")).toBe("");
  });
});

describe("fingerprint", () => {
  it("collapses same-shape errors with different UUIDs/timestamps/counts to the same fingerprint", () => {
    const a = fingerprint({
      scope: "backend",
      route: "/api/plans",
      message: "user 123e4567-e89b-12d3-a456-426614174000 not found at 2026-07-01T12:34:56Z (attempt 1)",
    });
    const b = fingerprint({
      scope: "backend",
      route: "/api/plans",
      message: "user 9f8e7d6c-1234-4a1b-9c3d-abcdef123456 not found at 2026-07-02T08:00:00Z (attempt 3)",
    });
    expect(a).toBe(b);
  });

  it("isolates by scope even when route/message are identical", () => {
    const a = fingerprint({ scope: "ai", route: "/api/chat", message: "boom" });
    const b = fingerprint({ scope: "backend", route: "/api/chat", message: "boom" });
    expect(a).not.toBe(b);
  });

  it("isolates by route even when scope/message are identical", () => {
    const a = fingerprint({ scope: "backend", route: "/api/plans", message: "boom" });
    const b = fingerprint({ scope: "backend", route: "/api/courses", message: "boom" });
    expect(a).not.toBe(b);
  });

  it("excludes statusCode from the hash — same shape, different status still collapses", () => {
    const a = fingerprint({ scope: "ai", route: "/api/chat", message: "upstream error", statusCode: 500 });
    const b = fingerprint({ scope: "ai", route: "/api/chat", message: "upstream error", statusCode: 503 });
    expect(a).toBe(b);
  });

  it("returns a 16-char lowercase hex string", () => {
    const fp = fingerprint({ scope: "backend", route: "/api/plans", message: "boom" });
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
  });

  it("defaults missing scope/route to a stable placeholder rather than throwing", () => {
    expect(() => fingerprint({ message: "boom" })).not.toThrow();
  });
});
