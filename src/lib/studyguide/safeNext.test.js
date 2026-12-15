// Every AC-17 input (06-spec §4.4 safeNext, §9 AC-17).
import { describe, expect, it } from "vitest";
import { safeNext } from "./safeNext.js";

const SLUG = "tudelft-ide";

describe("safeNext", () => {
  it.each([
    "https://evil.example",
    "//evil",
    "/%2F%2Fevil",
    "/tum/guide",
    "/tudelft-ide/",
    "/tudelft-ide/join",
    "javascript:alert(1)",
    "/tudelft-ide/guide//evil",
    "/tudelft-ide/guide/%2Fevil",
    "/tudelft-ide/guide/..%5Cevil",
    "/tudelft-ide/guide\\evil",
    "/tudelft-ide/guidebook",
    `/tudelft-ide/guide/${"a".repeat(520)}`,
  ])("rejects %s", (raw) => {
    expect(safeNext(raw, SLUG)).toBeNull();
  });

  it.each([
    "/tudelft-ide/guide",
    "/tudelft-ide/guide/",
    "/tudelft-ide/guide/course/IDEM305",
    "/tudelft-ide/guide/track/SPD24",
    "/tudelft-ide/guide/courses?q=design&period=1,3",
    "/tudelft-ide/guide/courses?q=a%2Fb",
  ])("accepts %s", (raw) => {
    expect(safeNext(raw, SLUG)).toBe(raw);
  });

  it("rejects non-strings and a bad slug", () => {
    expect(safeNext(null, SLUG)).toBeNull();
    expect(safeNext(undefined, SLUG)).toBeNull();
    expect(safeNext("/x/guide", "X Y")).toBeNull();
    expect(safeNext("/.*/guide", ".*")).toBeNull();
  });
});
