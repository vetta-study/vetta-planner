// Lives next to the migrations on purpose: it is the canary for vitest.config.js
// discovering scripts/migrations/**. Before 2026-10-05 the include list only had
// scripts/*.test.js, so a test placed here was silently skipped.
//
// The checks are the two AGENTS.md rules a reviewer can confirm without a
// database: every migration prints current_database() before mutating, and every
// one has a down path (Vercel rollback reverts code, never schema).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = dirname(fileURLToPath(import.meta.url));
const migrations = readdirSync(DIR).filter((f) => /^\d{4}-.*\.js$/.test(f));

describe("scripts/migrations", () => {
  it("finds the numbered migration files", () => {
    expect(migrations.length).toBeGreaterThan(40);
  });

  it.each(migrations)("%s prints current_database()", (file) => {
    expect(readFileSync(join(DIR, file), "utf8")).toMatch(/current_database\(\)/);
  });

  it.each(migrations)("%s has a down path", (file) => {
    expect(readFileSync(join(DIR, file), "utf8")).toMatch(/--down|function down\b|\bdown\s*\(/);
  });
});
