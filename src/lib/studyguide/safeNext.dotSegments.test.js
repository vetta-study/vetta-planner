import { describe, expect, it } from "vitest";
import { safeNext } from "./safeNext.js";

// tenant-guard finding: the browser normalises "." and ".." segments, so a
// path that starts inside the guide could land outside it (or on another
// tenant's guide) once pushed.
describe("safeNext dot segments", () => {
  it.each([
    "/tum/guide/../../owner",
    "/tum/guide/%2e%2e/%2e%2e/owner",
    "/tum/guide/%2E%2E/tudelft/guide",
    "/tum/guide/./x",
    "/tum/guide/.%2e/x",
    "/tum/guide/..",
  ])("rejects %s", (raw) => {
    expect(safeNext(raw, "tum")).toBeNull();
  });

  // Regression: the guard's `.` was unescaped, so it matched ANY 1-2 char segment.
  it.each([
    "/tudelft/guide/track/CO",
    "/tudelft/guide/track/SP",
    "/tum/guide/course/x1",
    "/tum/guide/a",
  ])("accepts the short segment in %s", (raw) => {
    expect(safeNext(raw, raw.split("/")[1])).toBe(raw);
  });

  it.each([
    "/tum/guide/track/.",
    "/tum/guide/track/..",
    "/tum/guide/track/%2e%2e",
    "/tum/guide/track/.%2e",
  ])("still rejects the dot segment in %s", (raw) => {
    expect(safeNext(raw, "tum")).toBeNull();
  });

  it("still accepts dotted names that are not dot segments", () => {
    expect(safeNext("/tum/guide/course/IN2064.v2", "tum")).toBe("/tum/guide/course/IN2064.v2");
    expect(safeNext("/tum/guide?q=a..b", "tum")).toBe("/tum/guide?q=a..b");
  });
});
