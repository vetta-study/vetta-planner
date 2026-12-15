import { describe, expect, it } from "vitest";
import { computeDrift, EXIT_CLEAN, EXIT_DEGRADED, EXIT_DRIFT, interpretSchemaDriftExit } from "./schema-drift.mjs";

describe("computeDrift", () => {
  it("reports no drift when every declared table/column exists live", () => {
    const declared = [{ name: "tenants", columns: [{ name: "id" }, { name: "slug" }] }];
    const live = new Map([["tenants", new Set(["id", "slug"])]]);
    const result = computeDrift(declared, live);
    expect(result.drift).toBe(0);
    expect(result.missingTables).toEqual([]);
    expect(result.missingColumns).toEqual([]);
  });

  it("reports a table declared in code but absent from the DB (the growth-tables incident)", () => {
    const declared = [
      { name: "tenants", columns: [{ name: "id" }] },
      { name: "leads", columns: [{ name: "id" }, { name: "stage" }] },
    ];
    const live = new Map([["tenants", new Set(["id"])]]);
    const result = computeDrift(declared, live);
    expect(result.missingTables).toEqual(["leads"]);
    expect(result.drift).toBeGreaterThan(0);
  });

  it("reports a missing column on a table that otherwise exists", () => {
    const declared = [{ name: "tenants", columns: [{ name: "id" }, { name: "feature_flags" }] }];
    const live = new Map([["tenants", new Set(["id"])]]);
    const result = computeDrift(declared, live);
    expect(result.missingColumns).toEqual(["tenants.feature_flags"]);
  });

  it("lists DB-only tables informationally, excluding drizzle_/pg_ internals", () => {
    const declared = [{ name: "tenants", columns: [{ name: "id" }] }];
    const live = new Map([
      ["tenants", new Set(["id"])],
      ["legacy_table", new Set(["id"])],
      ["drizzle_migrations", new Set(["id"])],
    ]);
    const result = computeDrift(declared, live);
    expect(result.extraTables).toEqual(["legacy_table"]);
    expect(result.drift).toBe(0);
  });
});

describe("interpretSchemaDriftExit", () => {
  it("passes only on a clean exit", () => {
    const result = interpretSchemaDriftExit(EXIT_CLEAN);
    expect(result.ok).toBe(true);
    expect(result.label).toBe("CLEAN");
  });

  it("blocks on drift and tells the caller to migrate before shipping the code", () => {
    const result = interpretSchemaDriftExit(EXIT_DRIFT);
    expect(result.ok).toBe(false);
    expect(result.label).toBe("DRIFT");
    expect(result.advice).toMatch(/migration/i);
  });

  // The whole point of the three-way split: a run that never compared anything
  // must not read as a pass. Every one of the three drift outages shipped
  // because the check was not run, not because it ran and said "fine".
  it("blocks on DEGRADED rather than treating an unrun check as clean", () => {
    const result = interpretSchemaDriftExit(EXIT_DEGRADED);
    expect(result.ok).toBe(false);
    expect(result.label).toBe("DEGRADED");
    expect(result.advice).toMatch(/--skip-schema-drift/);
  });

  it("treats an unknown or signalled exit as DEGRADED, never as clean", () => {
    for (const code of [3, 127, null, undefined]) {
      const result = interpretSchemaDriftExit(code);
      expect(result.ok).toBe(false);
      expect(result.label).toBe("DEGRADED");
    }
  });
});
