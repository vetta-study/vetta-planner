import { describe, expect, it } from "vitest";
import { moduleColumn, pillLabel, placementOptions, placementValueOf, withPlacementTags } from "./courseHelpers.js";
import { TUM_MODULE_COLUMNS } from "./tenantFlags.js";

describe("pillLabel — TUM SPO-2024 category labels", () => {
  it("returns the English TUM category label for each known category", () => {
    // mastermodule now resolves through moduleColumn() instead of the plain
    // category label — see the dedicated "Column N · <label>" tests below.
    // An untracked mastermodule course falls into column 7 (Flexibilization).
    expect(pillLabel({ category: "mastermodule" })).toBe("Column 7 · Engineering Flexibilization");
    expect(pillLabel({ category: "ergaenzungen" })).toBe("Supplementary modules");
    expect(pillLabel({ category: "hochschulpraktika" })).toBe("Lab courses");
    expect(pillLabel({ category: "forschungspraxis" })).toBe("Research practice");
    expect(pillLabel({ category: "schluesselkompetenzen" })).toBe("Key skills");
    expect(pillLabel({ category: "thesis" })).toBe("Thesis");
  });

  it("takes priority over the inPlan/compulsory core-vs-profile branch", () => {
    expect(pillLabel({ category: "mastermodule", tracks: ["GESAMT"] }, true, true)).toBe("Column 1 · Overall System");
  });

  it("falls through to elective/profile/core for non-TUM categories", () => {
    expect(pillLabel({ category: "elective" }, false, false)).toBe("elective");
    expect(pillLabel({ category: "elective", type: "core" }, true, true)).toBe("core");
    expect(pillLabel({ category: "elective", type: "track" }, true, true)).toBe("profile");
  });

  it("still resolves ppd/custom/me ahead of the TUM label map", () => {
    expect(pillLabel({ category: "ppd" })).toBe("PPD");
    expect(pillLabel({ category: "custom" })).toBe("CUSTOM");
    expect(pillLabel({ category: "me" })).toBe("ME");
  });

  it("shows 'Column N · <label>' for mastermodule courses, ahead of the plain category label", () => {
    expect(pillLabel({ category: "mastermodule", tracks: ["STRUKTUR"] })).toBe("Column 4 · Structure");
    expect(pillLabel({ category: "mastermodule", tracks: [] })).toBe("Column 7 · Engineering Flexibilization");
  });
});

describe("moduleColumn — SPO Appendix-1 elective master's-module columns", () => {
  it("maps a course's tracks[] to its configured column", () => {
    expect(moduleColumn({ category: "mastermodule", tracks: ["GESAMT"] })).toEqual(TUM_MODULE_COLUMNS[0]);
    expect(moduleColumn({ category: "mastermodule", tracks: ["DYNAMIK"] }).key).toBe("DYNAMIK");
  });

  it("falls back to the track:null column (pillar 7) when no track matches", () => {
    const col = moduleColumn({ category: "mastermodule", tracks: [] });
    expect(col.key).toBe("FLEX");
    expect(col.track).toBeNull();
  });

  it("returns null for non-mastermodule courses", () => {
    expect(moduleColumn({ category: "elective", tracks: ["GESAMT"] })).toBeNull();
    expect(moduleColumn(null)).toBeNull();
  });
});

describe("placementOptions — unified admin planner-pill dropdown", () => {
  const rc = { moduleColumns: TUM_MODULE_COLUMNS };
  const dc = {
    categoryLabels: {
      mastermodule: "Master's modules",
      ergaenzungen: "Supplementary modules",
      hochschulpraktika: "Lab courses",
      forschungspraxis: "Research practice",
      schluesselkompetenzen: "Key skills",
      thesis: "Thesis",
    },
  };

  it("lists the 7 SPO columns (never a bare 'Master's modules' option) plus the other categories", () => {
    const options = placementOptions(rc, dc);
    const labels = options.map((o) => o.label);
    expect(labels).toContain("Column 1 · Overall System");
    expect(labels).toContain("Column 7 · Engineering Flexibilization");
    expect(labels).not.toContain("Master's modules");
    expect(labels).toEqual(
      expect.arrayContaining(["Supplementary modules", "Lab courses", "Research practice", "Key skills", "Thesis"])
    );
  });

  it("falls back to a plain type/category list when moduleColumns is absent (non-TUM tenants)", () => {
    const options = placementOptions({}, { categoryLabels: { ppd: "PPD", custom: "CUSTOM" } });
    const values = options.map((o) => o.value);
    expect(values).toEqual(["type:core", "type:profile", "type:elective", "category:ppd", "category:custom"]);
  });
});

describe("placementValueOf — round-trips an existing course to its dropdown option", () => {
  const rc = { moduleColumns: TUM_MODULE_COLUMNS };

  it("resolves a tracked mastermodule to its column value", () => {
    expect(placementValueOf({ category: "mastermodule", tracks: ["FLUID"] })).toBe("mastermodule:FLUID");
  });

  it("resolves an untracked (FLEX) mastermodule to the FLEX value", () => {
    expect(placementValueOf({ category: "mastermodule", tracks: [] })).toBe("mastermodule:FLEX");
  });

  it("resolves a non-mastermodule category", () => {
    expect(placementValueOf({ category: "thesis" })).toBe("category:thesis");
  });

  it("falls back to type when no category is set", () => {
    expect(placementValueOf({ type: "core" })).toBe("type:core");
  });

  it("round-trips through placementOptions for every column", () => {
    const options = placementOptions(rc, {});
    for (const opt of options.filter((o) => o.category === "mastermodule")) {
      const course = { category: "mastermodule", tracks: opt.tracks };
      expect(placementValueOf(course)).toBe(opt.value);
    }
  });
});

describe("withPlacementTags — managed tag replacement on placement change", () => {
  it("tags a tracked column with its pillar + aerospace, replacing stale managed tags", () => {
    const option = { category: "mastermodule", tracks: ["FLUID"] };
    const tags = withPlacementTags(["core-module", "systems", "aerospace"], option);
    expect(tags.sort()).toEqual(["aerodynamics", "aerospace", "core-module"].sort());
  });

  it("drops mastermodule tags and applies lab-course when moved to Lab courses", () => {
    const option = { category: "hochschulpraktika", tracks: [] };
    const tags = withPlacementTags(["core-module", "aerospace", "my-custom-tag"], option);
    expect(tags.sort()).toEqual(["lab-course", "my-custom-tag"].sort());
  });

  it("preserves unmanaged/admin-added tags untouched", () => {
    const option = { category: "thesis", tracks: [] };
    const tags = withPlacementTags(["capstone-2026"], option);
    expect(tags).toEqual(expect.arrayContaining(["capstone-2026", "thesis", "aerospace"]));
  });
});
