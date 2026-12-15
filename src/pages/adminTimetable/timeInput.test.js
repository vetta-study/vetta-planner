import { describe, expect, it } from "vitest";
import { formatHm, parseHm } from "./timeInput.js";

describe("parseHm", () => {
  it("parses and rejects", () => {
    expect(parseHm("9:30")).toBe(570);
    expect(parseHm("24:00")).toBe(1440);
    expect(parseHm("24:30")).toBeNull();
    expect(parseHm("9.30")).toBeNull();
  });
  it("round-trips with formatHm", () => {
    expect(formatHm(parseHm("08:15"))).toBe("08:15");
  });
});
