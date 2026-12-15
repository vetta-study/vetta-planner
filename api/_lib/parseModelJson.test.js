import { describe, expect, it } from "vitest";
import { parseModelJson } from "./aiProvider.js";

describe("parseModelJson", () => {
  it("parses JSON wrapped in ```json code fences", () => {
    const raw = '```json\n{"summary": "did stuff", "count": 3}\n```';
    expect(parseModelJson(raw)).toEqual({ summary: "did stuff", count: 3 });
  });

  it("parses JSON wrapped in bare ``` fences", () => {
    const raw = '```\n{"a": 1}\n```';
    expect(parseModelJson(raw)).toEqual({ a: 1 });
  });

  it("parses unfenced, already-clean JSON", () => {
    expect(parseModelJson('{"a": 1, "b": [1,2,3]}')).toEqual({ a: 1, b: [1, 2, 3] });
  });

  it("parses JSON with prose prefixed before the first brace", () => {
    const raw = 'Sure, here is the summary:\n{"summary": "ok"}';
    expect(parseModelJson(raw)).toEqual({ summary: "ok" });
  });

  it("returns null (not a fallback object) for unparseable input", () => {
    expect(parseModelJson("not json at all")).toBeNull();
    expect(parseModelJson("")).toBeNull();
    expect(parseModelJson("{ unterminated")).toBeNull();
  });

  it("stops at the balanced closing brace, ignoring trailing prose", () => {
    const raw = '{"summary": "ok", "count": 2}\n\nHope that helps! Let me know if you need more.';
    expect(parseModelJson(raw)).toEqual({ summary: "ok", count: 2 });
  });

  it("does not treat braces inside string values as structural", () => {
    const raw = '{"note": "use the {placeholder} token", "n": 1}';
    expect(parseModelJson(raw)).toEqual({ note: "use the {placeholder} token", n: 1 });
  });

  it("handles a closing brace inside a string value", () => {
    const raw = '{"expr": "if (x) { y }", "ok": true}';
    expect(parseModelJson(raw)).toEqual({ expr: "if (x) { y }", ok: true });
  });

  it("handles escaped quotes inside string values", () => {
    const raw = '{"quote": "she said \\"hi\\"", "done": true}';
    expect(parseModelJson(raw)).toEqual({ quote: 'she said "hi"', done: true });
  });

  it("parses nested objects and returns at the outermost balanced brace", () => {
    const raw = 'Result:\n{"a": {"b": {"c": 1}}, "d": [1,2]}\nthanks';
    expect(parseModelJson(raw)).toEqual({ a: { b: { c: 1 } }, d: [1, 2] });
  });

  it("returns null for non-string input", () => {
    expect(parseModelJson(null)).toBeNull();
    expect(parseModelJson(undefined)).toBeNull();
    expect(parseModelJson(42)).toBeNull();
  });
});
