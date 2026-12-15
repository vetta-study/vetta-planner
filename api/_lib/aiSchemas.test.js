import { afterEach, describe, expect, it, vi } from "vitest";

// SUGGESTION_RESPONSE_FORMAT is env-gated at module-load time (P2.2 —
// improvement plan): it must default to the already-proven `json_object`
// mode and only switch to strict `json_schema` mode when
// AI_STRUCTURED_OUTPUT="1" is set BEFORE the module is imported. Since the
// value is computed once at the top of aiSchemas.js, exercising both branches
// needs a fresh module instance per case — vi.resetModules() + dynamic import,
// matching src/lib/i18n.test.js's pattern for its own module-load-time flag
// (?lang=xx pseudo-locale).

const ORIGINAL_ENV = process.env.AI_STRUCTURED_OUTPUT;

afterEach(() => {
  if (ORIGINAL_ENV === undefined) delete process.env.AI_STRUCTURED_OUTPUT;
  else process.env.AI_STRUCTURED_OUTPUT = ORIGINAL_ENV;
  vi.resetModules();
});

describe("SUGGESTION_OUTPUT_SCHEMA", () => {
  it("requires both courses and remove arrays at the top level", async () => {
    vi.resetModules();
    const { SUGGESTION_OUTPUT_SCHEMA } = await import("./aiSchemas.js");
    expect(SUGGESTION_OUTPUT_SCHEMA.required).toEqual(expect.arrayContaining(["courses", "remove"]));
  });

  it("requires item.code on both courses[] and remove[] entries", async () => {
    vi.resetModules();
    const { SUGGESTION_OUTPUT_SCHEMA } = await import("./aiSchemas.js");
    expect(SUGGESTION_OUTPUT_SCHEMA.properties.courses.items.required).toEqual(["code"]);
    expect(SUGGESTION_OUTPUT_SCHEMA.properties.remove.items.required).toEqual(["code"]);
  });

  it("declares courses/remove as arrays of objects, not plain strings", async () => {
    vi.resetModules();
    const { SUGGESTION_OUTPUT_SCHEMA } = await import("./aiSchemas.js");
    expect(SUGGESTION_OUTPUT_SCHEMA.properties.courses.type).toBe("array");
    expect(SUGGESTION_OUTPUT_SCHEMA.properties.courses.items.type).toBe("object");
    expect(SUGGESTION_OUTPUT_SCHEMA.properties.remove.type).toBe("array");
    expect(SUGGESTION_OUTPUT_SCHEMA.properties.remove.items.type).toBe("object");
  });
});

describe("validateSuggestionOutput", () => {
  it("normalizes valid output", async () => {
    const { validateSuggestionOutput } = await import("./aiSchemas.js");
    expect(
      validateSuggestionOutput({
        reasoning: "  Fits the plan  ",
        courses: [{ code: " AE1 ", reason: "  Relevant  " }],
        remove: [],
      })
    ).toEqual({
      reasoning: "Fits the plan",
      courses: [{ code: "AE1", reason: "Relevant" }],
      remove: [],
      move: [],
    });
  });

  // Rejecting a whole answer costs a corrective retry and, failing that, a
  // deterministic fallback the student never asked for. Cosmetic deviations
  // the models routinely emit are normalized away instead; only an answer with
  // nothing trustworthy left in it returns null.
  it("strips unknown fields instead of discarding the whole answer", async () => {
    const { validateSuggestionOutput } = await import("./aiSchemas.js");
    expect(validateSuggestionOutput({ courses: [], remove: [], confidence: 1 })).toEqual({
      reasoning: "",
      courses: [],
      remove: [],
      move: [],
    });
    expect(validateSuggestionOutput({ courses: [{ code: "AE1", invented: true }], remove: [] })).toEqual({
      reasoning: "",
      courses: [{ code: "AE1", reason: "" }],
      remove: [],
      move: [],
    });
  });

  // Removals become swaps: a removal may name the add it is paired with.
  it("keeps swapFor on a removal, and only there", async () => {
    const { validateSuggestionOutput, SUGGESTION_OUTPUT_SCHEMA } = await import("./aiSchemas.js");
    expect(
      validateSuggestionOutput({
        courses: [{ code: "AE2", swapFor: "X" }],
        remove: [
          { code: "AE1", reason: "overloaded", swapFor: " AE2 " },
          { code: "AE3", swapFor: 7 },
        ],
      })
    ).toEqual({
      reasoning: "",
      courses: [{ code: "AE2", reason: "" }],
      remove: [
        { code: "AE1", reason: "overloaded", swapFor: "AE2" },
        { code: "AE3", reason: "" },
      ],
      move: [],
    });
    expect(SUGGESTION_OUTPUT_SCHEMA.properties.remove.items.properties.swapFor).toEqual({ type: "string" });
  });

  it("accepts a bare code string as an item", async () => {
    const { validateSuggestionOutput } = await import("./aiSchemas.js");
    expect(validateSuggestionOutput({ courses: ["AE1"], remove: [] })).toEqual({
      reasoning: "",
      courses: [{ code: "AE1", reason: "" }],
      remove: [],
      move: [],
    });
  });

  it("skips items with no usable code, keeping the rest", async () => {
    const { validateSuggestionOutput } = await import("./aiSchemas.js");
    expect(validateSuggestionOutput({ courses: [{ code: "" }, { code: "AE1" }, null], remove: [] })).toEqual({
      reasoning: "",
      courses: [{ code: "AE1", reason: "" }],
      remove: [],
      move: [],
    });
  });

  it("dedupes a repeated code and never lets one code be both an add and a removal", async () => {
    const { validateSuggestionOutput } = await import("./aiSchemas.js");
    expect(validateSuggestionOutput({ courses: [{ code: "AE1" }, { code: "AE1" }], remove: [] })).toEqual({
      reasoning: "",
      courses: [{ code: "AE1", reason: "" }],
      remove: [],
      move: [],
    });
    // The add wins — it is the model's positive intent, and the rules engine
    // still decides whether it is safe.
    expect(validateSuggestionOutput({ courses: [{ code: "AE1" }], remove: [{ code: "AE1" }] })).toEqual({
      reasoning: "",
      courses: [{ code: "AE1", reason: "" }],
      remove: [],
      move: [],
    });
  });

  it("still returns null when there is nothing trustworthy to salvage", async () => {
    const { validateSuggestionOutput } = await import("./aiSchemas.js");
    expect(validateSuggestionOutput({ courses: [], remove: "AE1" })).toBeNull();
    expect(validateSuggestionOutput({ remove: [] })).toBeNull();
    expect(validateSuggestionOutput("nope")).toBeNull();
    expect(validateSuggestionOutput(null)).toBeNull();
  });
});

describe("SUGGESTION_RESPONSE_FORMAT", () => {
  it("defaults to {type:'json_object'} when AI_STRUCTURED_OUTPUT is unset", async () => {
    delete process.env.AI_STRUCTURED_OUTPUT;
    vi.resetModules();
    const { SUGGESTION_RESPONSE_FORMAT } = await import("./aiSchemas.js");
    expect(SUGGESTION_RESPONSE_FORMAT).toEqual({ type: "json_object" });
  });

  it("defaults to {type:'json_object'} for any non-'1' value", async () => {
    process.env.AI_STRUCTURED_OUTPUT = "true";
    vi.resetModules();
    const { SUGGESTION_RESPONSE_FORMAT } = await import("./aiSchemas.js");
    expect(SUGGESTION_RESPONSE_FORMAT).toEqual({ type: "json_object" });
  });

  it("switches to strict json_schema mode (course_suggestion) when AI_STRUCTURED_OUTPUT='1'", async () => {
    process.env.AI_STRUCTURED_OUTPUT = "1";
    vi.resetModules();
    const { SUGGESTION_RESPONSE_FORMAT, SUGGESTION_OUTPUT_SCHEMA } = await import("./aiSchemas.js");
    expect(SUGGESTION_RESPONSE_FORMAT.type).toBe("json_schema");
    expect(SUGGESTION_RESPONSE_FORMAT.json_schema.name).toBe("course_suggestion");
    expect(SUGGESTION_RESPONSE_FORMAT.json_schema.strict).toBe(true);
    expect(SUGGESTION_RESPONSE_FORMAT.json_schema.schema).toBe(SUGGESTION_OUTPUT_SCHEMA);
  });
});

describe("buildSuggestionResponseFormat", () => {
  it("stays on json_object when AI_STRUCTURED_OUTPUT is unset, cap or no cap", async () => {
    delete process.env.AI_STRUCTURED_OUTPUT;
    vi.resetModules();
    const { buildSuggestionResponseFormat } = await import("./aiSchemas.js");
    expect(buildSuggestionResponseFormat({ maxCourses: 1 })).toEqual({ type: "json_object" });
  });

  it("caps `courses` at maxItems under strict mode", async () => {
    process.env.AI_STRUCTURED_OUTPUT = "1";
    vi.resetModules();
    const { buildSuggestionResponseFormat } = await import("./aiSchemas.js");
    const format = buildSuggestionResponseFormat({ maxCourses: 1 });
    expect(format.json_schema.schema.properties.courses.maxItems).toBe(1);
  });

  it("leaves the shared schema object unmutated when it adds a cap", async () => {
    process.env.AI_STRUCTURED_OUTPUT = "1";
    vi.resetModules();
    const { buildSuggestionResponseFormat, SUGGESTION_OUTPUT_SCHEMA } = await import("./aiSchemas.js");
    buildSuggestionResponseFormat({ maxCourses: 2 });
    expect(SUGGESTION_OUTPUT_SCHEMA.properties.courses.maxItems).toBeUndefined();
  });

  it("falls back to the uncapped format for a missing, zero, or non-integer cap", async () => {
    process.env.AI_STRUCTURED_OUTPUT = "1";
    vi.resetModules();
    const { buildSuggestionResponseFormat, SUGGESTION_RESPONSE_FORMAT } = await import("./aiSchemas.js");
    expect(buildSuggestionResponseFormat()).toBe(SUGGESTION_RESPONSE_FORMAT);
    expect(buildSuggestionResponseFormat({ maxCourses: 0 })).toBe(SUGGESTION_RESPONSE_FORMAT);
    expect(buildSuggestionResponseFormat({ maxCourses: null })).toBe(SUGGESTION_RESPONSE_FORMAT);
    expect(buildSuggestionResponseFormat({ maxCourses: 1.5 })).toBe(SUGGESTION_RESPONSE_FORMAT);
  });
});
