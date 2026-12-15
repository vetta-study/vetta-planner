// scripts/seed-tenant.js course row builders (docs/plans/2026-09-23-ide-tenant.md S11).
// Proved here without a database: the seed script itself is never run by an agent.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { courseInsertValues, courseUpdateSet } from "./lib/seed-course-row.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const coursesOf = (file) => JSON.parse(readFileSync(join(ROOT, "scripts/catalogues", file), "utf8")).courses;

// The builders exactly as seed-tenant.js had them inline before S11 — the
// reference that proves a re-seed of an existing catalogue writes the same row.
function legacyValues(c, tenantId) {
  return {
    tenantId,
    code: c.code,
    name: c.name,
    ec: Number(c.ec) || 0,
    quarters: c.quarters || [1],
    span: c.span || 1,
    type: c.type || "elective",
    category: c.category || null,
    tracksCodes: c.tracks || [],
    profileCodes: c.profiles || [],
    tags: c.tags || [],
    prereqs: c.prereqs || [],
    externalId: c.id || null,
    desc: c.desc || null,
    assessment: c.assessment || null,
    expectedKnowledge: c.expectedKnowledge || null,
    regRequired: !!c.regRequired,
    meta: c.meta || {},
    ...(c.i18n !== undefined ? { i18n: c.i18n } : {}),
  };
}
function legacySet(c) {
  return {
    name: c.name,
    ec: Number(c.ec) || 0,
    quarters: c.quarters || [1],
    span: c.span || 1,
    type: c.type || "elective",
    category: c.category || null,
    tracksCodes: c.tracks || [],
    profileCodes: c.profiles || [],
    tags: c.tags || [],
    prereqs: c.prereqs || [],
    desc: c.desc || null,
    assessment: c.assessment || null,
    expectedKnowledge: c.expectedKnowledge || null,
    ...(c.i18n !== undefined ? { i18n: c.i18n } : {}),
  };
}

const NEW_FIELDS = ["id", "regRequired", "meta", "discontinued", "replaces"];

describe.each(["tum.json", "tum-sandbox.json"])("%s re-seed is unchanged", (file) => {
  const courses = coursesOf(file);

  it("carries none of the five fields S11 adds", () => {
    const carrying = courses.filter((c) => NEW_FIELDS.some((f) => c[f] !== undefined)).map((c) => c.code);
    expect(carrying).toEqual([]);
  });

  it("builds byte-identical insert values and update sets", () => {
    for (const c of courses) {
      expect(courseInsertValues(c, 7)).toStrictEqual(legacyValues(c, 7));
      expect(courseUpdateSet(c)).toStrictEqual(legacySet(c));
    }
  });
});

describe("course row builders", () => {
  const base = { code: "X1", name: "X", ec: 5, quarters: [2], type: "elective" };

  it("writes discontinued/replaces on both insert and update when the catalogue sets them", () => {
    const c = { ...base, discontinued: true, replaces: ["X0"] };
    for (const row of [courseInsertValues(c, 1), courseUpdateSet(c)]) {
      expect(row.discontinued).toBe(true);
      expect(row.replaces).toEqual(["X0"]);
    }
  });

  it("omits discontinued/replaces on both paths when the catalogue lacks them, keeping migration-written values", () => {
    for (const row of [courseInsertValues(base, 1), courseUpdateSet(base)]) {
      expect(row).not.toHaveProperty("discontinued");
      expect(row).not.toHaveProperty("replaces");
    }
  });

  it("updates externalId/regRequired/meta only when the catalogue sets them", () => {
    expect(courseUpdateSet(base)).not.toHaveProperty("externalId");
    expect(courseUpdateSet(base)).not.toHaveProperty("regRequired");
    expect(courseUpdateSet(base)).not.toHaveProperty("meta");
    const set = courseUpdateSet({ ...base, id: 12345, regRequired: true, meta: { earliestPeriod: 7 } });
    expect(set.externalId).toBe(12345);
    expect(set.regRequired).toBe(true);
    expect(set.meta).toEqual({ earliestPeriod: 7 });
  });

  it("still inserts externalId/regRequired/meta defaults for a new row", () => {
    const values = courseInsertValues(base, 1);
    expect(values.externalId).toBeNull();
    expect(values.regRequired).toBe(false);
    expect(values.meta).toEqual({});
  });

  it("carries tudelft-ide's graduation meta and successor replaces through both paths", () => {
    const ide = new Map(coursesOf("tudelft-ide.json").map((c) => [c.code, c]));
    const grad = ide.get("IDEM1001");
    expect(courseInsertValues(grad, 1).meta).toEqual({ earliestPeriod: 7 });
    expect(courseUpdateSet(grad).meta).toEqual({ earliestPeriod: 7 });
    expect(courseUpdateSet(ide.get("IDEM3104")).replaces).toEqual(["IDEM3202"]);
    expect(courseUpdateSet(ide.get("IDEM3101"))).not.toHaveProperty("replaces");
  });
});
