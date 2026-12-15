// Unit tests for parseCsvRow (RFC 4180-style CSV parser in sync-osiris.js).
// Run with: npx vitest run scripts/__tests__/sync-osiris.test.js

import { describe, expect, it } from "vitest";
import { parseCsvRow } from "../sync-osiris.js";

describe("parseCsvRow — comma-separated", () => {
  it("splits a simple row into fields", () => {
    expect(parseCsvRow("a,b,c", ",")).toEqual(["a", "b", "c"]);
  });

  it("handles a single field with no delimiter", () => {
    expect(parseCsvRow("hello", ",")).toEqual(["hello"]);
  });

  it("returns [''] for an empty string", () => {
    expect(parseCsvRow("", ",")).toEqual([""]);
  });

  it("preserves an empty field at index 0 (column-0 bug regression)", () => {
    expect(parseCsvRow(",b,c", ",")).toEqual(["", "b", "c"]);
  });

  it("preserves an empty field in the middle", () => {
    expect(parseCsvRow("a,,c", ",")).toEqual(["a", "", "c"]);
  });

  it("preserves an empty trailing field", () => {
    expect(parseCsvRow("a,b,", ",")).toEqual(["a", "b", ""]);
  });

  it("handles a quoted field containing a comma", () => {
    expect(parseCsvRow('"hello, world",b', ",")).toEqual(["hello, world", "b"]);
  });

  it("handles an escaped double-quote inside a quoted field", () => {
    expect(parseCsvRow('"say ""hi""",b', ",")).toEqual(['say "hi"', "b"]);
  });

  it("handles a quoted field at index 0 (column-0 + quoting)", () => {
    expect(parseCsvRow('"AE4206","Structural Mechanics",5', ",")).toEqual(["AE4206", "Structural Mechanics", "5"]);
  });

  it("handles an empty quoted field", () => {
    expect(parseCsvRow('"",b', ",")).toEqual(["", "b"]);
  });
});

describe("parseCsvRow — tab-separated (Osiris default)", () => {
  it("splits a tab-delimited row", () => {
    expect(parseCsvRow("AE4206\tStructural Mechanics\t5", "\t")).toEqual(["AE4206", "Structural Mechanics", "5"]);
  });

  it("handles a quoted field containing a tab", () => {
    expect(parseCsvRow('"col\twith tab"\tb', "\t")).toEqual(["col\twith tab", "b"]);
  });

  it("preserves an empty field at index 0 with tab separator", () => {
    expect(parseCsvRow("\tb\tc", "\t")).toEqual(["", "b", "c"]);
  });
});
