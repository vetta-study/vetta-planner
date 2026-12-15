import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    environmentMatchGlobs: [["src/**/*.dom.test.{js,jsx}", "jsdom"]],
    // scripts/*.test.js (top-level only) — not all of scripts/, since
    // scripts/__tests__/ has a pre-existing test (sync-osiris) that was never
    // wired into `npm test` and errors when run; fixing it is out of scope here.
    // loadtest/*.test.js covers loadtest/guard.js — the check that refuses to
    // point a 300-VU run at production. It is the one file in loadtest/ that is
    // plain JS with no k6 runtime globals, so it is testable here, and it is
    // also the only one where a regression is expensive rather than annoying.
    include: [
      "src/**/*.test.{js,jsx}",
      "api/**/*.test.js",
      "scripts/*.test.js",
      // Tests next to a migration (e.g. pure helpers of a data migration).
      // Without this glob they were silently skipped.
      "scripts/migrations/**/*.test.js",
      "tests/**/*.test.js",
      "loadtest/*.test.js",
    ],
    exclude: ["node_modules", "dist"],
    // Vitest's 5s default is too tight for the *.dom.test.jsx files: each one
    // mounts the whole planner under jsdom, which costs seconds on its own.
    // They pass comfortably in isolation and time out only when the suite runs
    // parallel against a loaded machine — this checkout is routinely shared by
    // several agent sessions at once. Observed as an intermittent red on
    // App.aiMove.dom.test.jsx, on a different test of that file each time,
    // always "Test timed out in 5000ms" and never a failed assertion.
    // 15s still bounds a genuine hang; it just stops load from reading as a bug.
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["api/_lib/**", "src/lib/**"],
    },
  },
});
