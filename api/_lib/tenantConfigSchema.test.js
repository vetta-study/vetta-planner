import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateTenantConfig } from "./tenantConfigSchema.js";

describe("validateTenantConfig — rulesConfig.moduleColumns / moduleColumnMinTotal", () => {
  const validColumns = [
    { key: "GESAMT", n: 1, track: "GESAMT", label: "Overall System", min: 5, max: null },
    { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization", min: 0, max: 15 },
  ];

  it("accepts a well-formed moduleColumns array + moduleColumnMinTotal", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, moduleColumns: validColumns, moduleColumnMinTotal: 60 },
      "rulesConfig"
    );
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("rejects a moduleColumns entry missing required fields", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, moduleColumns: [{ key: "GESAMT", n: 1, track: "GESAMT", label: "Overall System" }] },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("moduleColumns[0].min"))).toBe(true);
  });

  it("rejects moduleColumns when not an array", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, moduleColumns: "nope" }, "rulesConfig");
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("moduleColumns must be an array"))).toBe(true);
  });

  it("rejects a non-numeric moduleColumnMinTotal", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, moduleColumnMinTotal: "60" }, "rulesConfig");
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("moduleColumnMinTotal must be a number"))).toBe(true);
  });

  it("allows track:null (pillar 7 / no track tag)", () => {
    const { valid } = validateTenantConfig(
      { configVersion: 1, moduleColumns: [{ key: "FLEX", n: 7, track: null, label: "Flex", min: 0, max: 15 }] },
      "rulesConfig"
    );
    expect(valid).toBe(true);
  });

  it("empty rulesConfig object is still valid (no override configured)", () => {
    const { valid, errors } = validateTenantConfig({}, "rulesConfig");
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });
});

describe("validateTenantConfig — rulesConfig.aiHeuristics", () => {
  it("accepts a well-formed aiHeuristics block (TUM shape)", () => {
    const { valid, errors } = validateTenantConfig(
      {
        configVersion: 1,
        aiHeuristics: { targetPeriod: 3, targetPeriodFloorEc: 30, defaultPeriodEc: 12, ecBandBufferEc: 8 },
      },
      "rulesConfig"
    );
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("accepts null targetPeriod/targetPeriodFloorEc (no preferred period)", () => {
    const { valid, errors } = validateTenantConfig(
      {
        configVersion: 1,
        aiHeuristics: { targetPeriod: null, targetPeriodFloorEc: null, defaultPeriodEc: 12, ecBandBufferEc: 8 },
      },
      "rulesConfig"
    );
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("is backward-compatible: a rulesConfig missing aiHeuristics entirely is still valid", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, minTotalEC: 60, maxTotalEC: 65 }, "rulesConfig");
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("rejects aiHeuristics when not an object", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, aiHeuristics: "nope" }, "rulesConfig");
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("aiHeuristics must be an object"))).toBe(true);
  });

  it("rejects a non-numeric, non-null targetPeriod", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, aiHeuristics: { targetPeriod: "3" } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("aiHeuristics.targetPeriod must be a number or null"))).toBe(true);
  });

  it("rejects a non-numeric defaultPeriodEc/ecBandBufferEc", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, aiHeuristics: { defaultPeriodEc: "12", ecBandBufferEc: "8" } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("aiHeuristics.defaultPeriodEc must be a number"))).toBe(true);
    expect(errors.some((e) => e.includes("aiHeuristics.ecBandBufferEc must be a number"))).toBe(true);
  });
});

// docs/archive/multi-semester-structure-plan.md §1
describe("validateTenantConfig — rulesConfig.planStructure", () => {
  it("accepts a well-formed planStructure block", () => {
    const { valid, errors } = validateTenantConfig(
      {
        configVersion: 1,
        planStructure: {
          baseCount: 4,
          partTimeCount: 8,
          customMin: 4,
          customMax: 12,
          modes: ["fullTime", "partTime", "custom"],
          splittableCourseCodes: ["AE5061"],
        },
      },
      "rulesConfig"
    );
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("is backward-compatible: a rulesConfig missing planStructure entirely is still valid", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, minTotalEC: 60 }, "rulesConfig");
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("rejects planStructure when not an object", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, planStructure: "nope" }, "rulesConfig");
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("planStructure must be an object"))).toBe(true);
  });

  it("rejects non-integer count fields", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, planStructure: { baseCount: 4.5, customMax: "12" } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("planStructure.baseCount must be an integer"))).toBe(true);
    expect(errors.some((e) => e.includes("planStructure.customMax must be an integer"))).toBe(true);
  });

  it("rejects customMin < 4", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, planStructure: { customMin: 2 } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("customMin must be >= 4"))).toBe(true);
  });

  it("rejects customMax > 12", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, planStructure: { customMax: 16 } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("customMax must be <= 12"))).toBe(true);
  });

  it("rejects customMin > customMax", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, planStructure: { customMin: 10, customMax: 6 } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("customMin must be <= customMax"))).toBe(true);
  });

  it("rejects baseCount > partTimeCount", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, planStructure: { baseCount: 8, partTimeCount: 4 } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("baseCount must be <= partTimeCount"))).toBe(true);
  });

  it("rejects a modes entry outside {fullTime, partTime, custom}", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, planStructure: { modes: ["fullTime", "weekend"] } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("modes entries must be a subset"))).toBe(true);
  });

  it("rejects a non-array modes / non-string splittableCourseCodes entry", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, planStructure: { modes: "fullTime", splittableCourseCodes: [123] } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("planStructure.modes must be an array"))).toBe(true);
    expect(errors.some((e) => e.includes("splittableCourseCodes entries must be strings"))).toBe(true);
  });
});

describe("validateTenantConfig — displayConfig.feedbackUrl", () => {
  it("accepts a well-formed feedbackUrl string", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, feedbackUrl: "https://docs.google.com/forms/d/e/abc/viewform" },
      "displayConfig"
    );
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("is backward-compatible: a displayConfig missing feedbackUrl entirely is still valid", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1 }, "displayConfig");
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("rejects a non-string feedbackUrl", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, feedbackUrl: 123 }, "displayConfig");
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("feedbackUrl must be a string"))).toBe(true);
  });
});

describe("validateTenantConfig — featureFlags.multiSemester", () => {
  it("accepts multiSemester: true alongside other boolean flags", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, hidePlanB: false, multiSemester: true },
      "featureFlags"
    );
    expect(valid).toBe(true);
    expect(errors).toEqual([]);
  });

  it("rejects a non-boolean multiSemester like every other feature flag", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, multiSemester: "yes" }, "featureFlags");
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("featureFlags.multiSemester must be a boolean"))).toBe(true);
  });
});

// IDE pilot spec S3.1 (docs/plans/2026-09-23-ide-tenant.md): periods per
// academic year, which switches a non-TUM multi-semester tenant onto the
// two-year layout. Optional; an integer 2-6.
describe("validateTenantConfig — rulesConfig.planStructure.periodsPerYear", () => {
  it("accepts the IDE-shaped block (8 periods, 4 per year)", () => {
    const { valid, errors } = validateTenantConfig(
      {
        configVersion: 1,
        planStructure: { modes: ["fullTime"], baseCount: 8, customMin: 8, customMax: 8, periodsPerYear: 4 },
      },
      "rulesConfig"
    );
    expect(errors).toEqual([]);
    expect(valid).toBe(true);
  });

  it("rejects a non-integer periodsPerYear", () => {
    const { valid, errors } = validateTenantConfig(
      { configVersion: 1, planStructure: { periodsPerYear: "4" } },
      "rulesConfig"
    );
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("planStructure.periodsPerYear must be an integer"))).toBe(true);
  });

  it("rejects a periodsPerYear outside 2-6", () => {
    for (const bad of [1, 7]) {
      const { valid, errors } = validateTenantConfig(
        { configVersion: 1, planStructure: { periodsPerYear: bad } },
        "rulesConfig"
      );
      expect(valid).toBe(false);
      expect(errors.some((e) => e.includes("periodsPerYear must be between 2 and 6"))).toBe(true);
    }
  });
});

// IDE pilot spec S16 (docs/plans/2026-09-23-ide-tenant.md): the PR-B2 keys.
// Each is optional; the existing tenant configs set none of them.
describe("validateTenantConfig — IDE rules keys (S4, S10)", () => {
  it("accepts track-scoped categoryMinimums, checkCompulsoryCodes and codePrefix", () => {
    const { valid, errors } = validateTenantConfig(
      {
        configVersion: 1,
        checkCompulsoryCodes: true,
        aiHeuristics: { defaultPeriodEc: 10, codePrefix: "IDEM" },
        categoryMinimums: [
          { category: "theme_spd", min: 10, tracks: ["SPD"] },
          { category: "thesis", min: 30, max: 30 },
          { category: "x", min: 0, tracks: [] },
        ],
      },
      "rulesConfig"
    );
    expect(errors).toEqual([]);
    expect(valid).toBe(true);
  });

  it("rejects a non-array or non-string tracks list", () => {
    for (const bad of ["SPD", [1], [""]]) {
      const { valid, errors } = validateTenantConfig(
        { configVersion: 1, categoryMinimums: [{ category: "c", min: 5, tracks: bad }] },
        "rulesConfig"
      );
      expect(valid).toBe(false);
      expect(errors.some((e) => e.includes("categoryMinimums[0].tracks"))).toBe(true);
    }
  });

  it("rejects a non-boolean checkCompulsoryCodes", () => {
    const { valid, errors } = validateTenantConfig({ configVersion: 1, checkCompulsoryCodes: "yes" }, "rulesConfig");
    expect(valid).toBe(false);
    expect(errors.some((e) => e.includes("checkCompulsoryCodes must be a boolean"))).toBe(true);
  });

  it("rejects a malformed codePrefix", () => {
    for (const bad of ["", "idem", 7, "TOOLONGPREFIX"]) {
      const { valid, errors } = validateTenantConfig(
        { configVersion: 1, aiHeuristics: { codePrefix: bad } },
        "rulesConfig"
      );
      expect(valid).toBe(false);
      expect(errors.some((e) => e.includes("aiHeuristics.codePrefix"))).toBe(true);
    }
  });
});

describe("validateTenantConfig — IDE display keys (S8, S9)", () => {
  it("accepts pageTitle, copy, rulesNotes and professionSet", () => {
    const { valid, errors } = validateTenantConfig(
      {
        configVersion: 1,
        pageTitle: "Study Planner — TU Delft IDE",
        copy: { "Select your Track": "Select your programme" },
        rulesNotes: ["A note."],
        professionSet: "ide",
      },
      "displayConfig"
    );
    expect(errors).toEqual([]);
    expect(valid).toBe(true);
  });

  it("rejects each key with the wrong shape", () => {
    const cases = [
      [{ pageTitle: "" }, "pageTitle"],
      [{ pageTitle: 3 }, "pageTitle"],
      [{ copy: ["a"] }, "copy"],
      [{ copy: { a: 1 } }, "copy"],
      [{ rulesNotes: "a" }, "rulesNotes"],
      [{ rulesNotes: [""] }, "rulesNotes"],
      [{ professionSet: "medicine" }, "professionSet"],
    ];
    for (const [block, key] of cases) {
      const { valid, errors } = validateTenantConfig({ configVersion: 1, ...block }, "displayConfig");
      expect(valid).toBe(false);
      expect(errors.some((e) => e.includes(`displayConfig.${key}`))).toBe(true);
    }
  });
});

// Zero change: the stricter checks above must still accept every live tenant
// config exactly as committed.
describe("validateTenantConfig — rulesConfig.personalCalendar (I3)", () => {
  const check = (personalCalendar) => validateTenantConfig({ personalCalendar }, "rulesConfig");

  it("accepts a host allowlist and an event cap", () => {
    expect(check({ hosts: ["campus.tum.de"], maxEvents: 3000 })).toEqual({ valid: true, errors: [] });
    expect(check({ hosts: [] }).valid).toBe(true);
  });

  it.each([
    [null],
    [{ hosts: "campus.tum.de" }],
    [{ hosts: ["https://campus.tum.de"] }],
    [{ hosts: ["Campus.TUM.de"] }],
    [{ hosts: ["campus.tum.de:443"] }],
    [{ hosts: ["10.0.0.1"] }],
    [{ hosts: ["localhost"] }],
    [{ hosts: ["campus.tum.de"], maxEvents: 0 }],
    [{ hosts: ["campus.tum.de"], maxEvents: 2.5 }],
  ])("rejects %j", (pc) => {
    expect(check(pc).valid).toBe(false);
  });
});

describe("validateTenantConfig — every committed tenant config still validates", () => {
  const dir = path.resolve(import.meta.dirname, "../../scripts/catalogues");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".config.json"));
  it.each(files)("%s", (file) => {
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    for (const block of ["rulesConfig", "featureFlags", "displayConfig"]) {
      if (cfg[block] === undefined) continue;
      expect(validateTenantConfig(cfg[block], block)).toEqual({ valid: true, errors: [] });
    }
  });
});

describe("displayConfig study guide keys", () => {
  const base = { configVersion: 1 };
  const url = "https://studyguide.tudelft.nl/courses/study-guide/educations/{externalId}";

  it("accepts an https officialCourseUrl template and a short academic year", () => {
    const block = { ...base, officialCourseUrl: url, studyguide: { academicYear: "2026-27" } };
    expect(validateTenantConfig(block, "displayConfig")).toEqual({ valid: true, errors: [] });
  });

  it.each([
    ["no placeholder", "https://example.org/courses/"],
    ["not https", "http://example.org/{externalId}"],
    ["not a string", 42],
  ])("rejects officialCourseUrl with %s", (_label, value) => {
    const r = validateTenantConfig({ ...base, officialCourseUrl: value }, "displayConfig");
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/officialCourseUrl/);
  });

  it("rejects a malformed academic year and a non-object studyguide block", () => {
    expect(validateTenantConfig({ ...base, studyguide: { academicYear: "2026-2027" } }, "displayConfig").valid).toBe(
      false
    );
    expect(validateTenantConfig({ ...base, studyguide: "2026-27" }, "displayConfig").valid).toBe(false);
  });

  it("accepts legacyTrackRedirects to programme and regulation paths (studyguide-next §5.2)", () => {
    const studyguide = {
      legacyTrackRedirects: {
        DFI: "programme/dfi",
        SPD24: "programme/spd/regulation/TER-2026-27-SPD2024",
        X: "programme/x/regulation/v1.2",
      },
    };
    expect(validateTenantConfig({ ...base, studyguide }, "displayConfig")).toEqual({ valid: true, errors: [] });
  });

  it.each([
    ["not an object", ["programme/dfi"]],
    ["a non-string path", { DFI: 1 }],
    ["an absolute path", { DFI: "/programme/dfi" }],
    ["another site", { DFI: "https://evil.example/programme/dfi" }],
    ["a path outside programme/", { DFI: "course/IDEM305" }],
    ["a traversal", { DFI: "programme/../admin" }],
    ["a '..' regulation segment", { DFI: "programme/dfi/regulation/.." }],
    ["a '.' regulation segment", { DFI: "programme/dfi/regulation/." }],
    ["an upper-case slug", { DFI: "programme/DFI" }],
    ["a malformed track code", { "D FI": "programme/dfi" }],
  ])("rejects legacyTrackRedirects with %s", (_label, legacyTrackRedirects) => {
    const r = validateTenantConfig({ ...base, studyguide: { legacyTrackRedirects } }, "displayConfig");
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/legacyTrackRedirects/);
  });
});
