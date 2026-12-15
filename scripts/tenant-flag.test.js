import { describe, expect, it } from "vitest";
import { planFlagChange } from "./tenant-flag.mjs";

describe("planFlagChange", () => {
  const flags = { configVersion: 1, hidePlanB: false, demo: true };

  it("lists flags", () => {
    expect(planFlagChange(["tum", "--list"], flags)).toEqual({ mode: "list", flags });
  });

  it("errors on unknown flag key", () => {
    const result = planFlagChange(["tum", "nope", "true"], flags);
    expect(result.mode).toBe("error");
    expect(result.message).toMatch(/not an existing key/);
  });

  it("errors on configVersion as a toggle target", () => {
    const result = planFlagChange(["tum", "configVersion", "true"], flags);
    expect(result.mode).toBe("error");
    expect(result.message).toMatch(/not a toggle/);
  });

  it("errors on non-boolean value string", () => {
    const result = planFlagChange(["tum", "hidePlanB", "yes"], flags);
    expect(result.mode).toBe("error");
    expect(result.message).toMatch(/must be "true" or "false"/);
  });

  it("no-ops when value already matches", () => {
    const result = planFlagChange(["tum", "demo", "true"], flags);
    expect(result).toEqual({ mode: "noop", flagKey: "demo", value: true });
  });

  it("plans a set with dryRun default false", () => {
    const result = planFlagChange(["tum", "hidePlanB", "true"], flags);
    expect(result.mode).toBe("set");
    expect(result.flagKey).toBe("hidePlanB");
    expect(result.flagValue).toBe(true);
    expect(result.before).toBe(false);
    expect(result.nextFlags).toEqual({ configVersion: 1, hidePlanB: true, demo: true });
    expect(result.dryRun).toBe(false);
  });

  it("respects --dry-run", () => {
    const result = planFlagChange(["tum", "hidePlanB", "true", "--dry-run"], flags);
    expect(result.mode).toBe("set");
    expect(result.dryRun).toBe(true);
  });
});
