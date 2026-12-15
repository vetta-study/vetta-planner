import { beforeEach, describe, expect, it, vi } from "vitest";

// Records every statement the rename builds, in order, as plain descriptors,
// so the test can assert on WHAT is written and WHERE, not drizzle internals.
vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  ne: (a, b) => ({ ne: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
  sql: Object.assign((strings, ...values) => ({ sql: strings.join("?"), values }), { raw: (s) => ({ raw: s }) }),
}));

vi.mock("../../../db/client.js", () => ({
  schema: {
    courses: { id: "courses.id", tenantId: "courses.tenant_id", code: "courses.code" },
    courseCodeAliases: { tenantId: "a.tenant_id", oldCode: "a.old_code", newCode: "a.new_code" },
    courseDetails: { courseId: "cd.course_id", tenantId: "cd.tenant_id" },
    timetableSessions: { tenantId: "ts.tenant_id", courseCode: "ts.course_code" },
    timetableExams: { tenantId: "te.tenant_id", courseCode: "te.course_code" },
    externalIds: { tenantId: "ei.tenant_id", localCode: "ei.local_code", localTable: "ei.local_table" },
  },
}));

const calls = [];
const mockBustCatalogue = vi.fn(async () => calls.push("bustCatalogue"));
const mockBustTimetable = vi.fn(async () => calls.push("bustTimetable"));
vi.mock("../courseRows.js", () => ({ bustCatalogue: (...a) => mockBustCatalogue(...a) }));
vi.mock("../timetableData.js", () => ({ bustTimetableCache: (...a) => mockBustTimetable(...a) }));

import {
  courseDetailsUpsert,
  dropUnchangedText,
  mergeCourseDetails,
  parseCourseTextFields,
  renameCourseBatch,
  renameCourseStatements,
} from "./courseWrites.js";

function makeDb({ failBatch = false } = {}) {
  // Recorded data lives under $-keys so it never collides with the builder
  // method of the same name.
  const chain = (desc) => ({
    ...desc,
    set: ($set) => chain({ ...desc, $set }),
    values: ($values) => chain({ ...desc, $values }),
    where: ($where) => chain({ ...desc, $where }),
    onConflictDoUpdate: ($onConflict) => chain({ ...desc, $onConflict }),
  });
  return {
    update: (table) => chain({ op: "update", table }),
    insert: (table) => chain({ op: "insert", table }),
    delete: (table) => chain({ op: "delete", table }),
    execute: (q) => ({ op: "execute", ...q }),
    batch: vi.fn(async (statements) => {
      calls.push(`batch:${statements.length}`);
      if (failBatch) throw new Error("batch failed");
      return statements;
    }),
  };
}

// Flattens a where descriptor into the [column, value] pairs it compares.
function eqPairs(where) {
  if (!where) return [];
  if (where.eq) return [where.eq];
  if (where.and) return where.and.flatMap(eqPairs);
  return [];
}

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
});

describe("renameCourseStatements", () => {
  const stmts = renameCourseStatements(makeDb(), 7, 42, "OLD1", "NEW1");

  it("builds the rename in the specified order", () => {
    expect(stmts.map((s) => `${s.op}:${s.table?.tenantId ?? "sql"}`)).toEqual([
      "update:courses.tenant_id",
      "update:a.tenant_id",
      "insert:a.tenant_id",
      "delete:a.tenant_id",
      "update:ts.tenant_id",
      "update:te.tenant_id",
      "execute:sql",
      "execute:sql",
      "update:ei.tenant_id",
    ]);
  });

  it("scopes every statement to the tenant", () => {
    for (const s of stmts) {
      if (s.op === "execute") {
        expect(s.sql).toMatch(/where tenant_id = \?/);
        expect(s.values).toContain(7);
      } else if (s.op === "insert") {
        expect(s.$values.tenantId).toBe(7);
      } else {
        expect(eqPairs(s.$where).some(([col, val]) => col.endsWith("tenant_id") && val === 7)).toBe(true);
      }
    }
  });

  it("renames the course, repoints chains, records old → new and drops an alias from the live code", () => {
    const [course, repoint, alias, dropLive, sessions, exams] = stmts;
    expect(course.$set).toEqual({ code: "NEW1" });
    expect(eqPairs(course.$where)).toContainEqual(["courses.id", 42]);
    expect(repoint.$set).toEqual({ newCode: "NEW1" });
    expect(eqPairs(repoint.$where)).toContainEqual(["a.new_code", "OLD1"]);
    expect(alias.$values).toEqual({ tenantId: 7, oldCode: "OLD1", newCode: "NEW1" });
    expect(alias.$onConflict.target).toEqual(["a.tenant_id", "a.old_code"]);
    expect(eqPairs(dropLive.$where)).toContainEqual(["a.old_code", "NEW1"]);
    expect(sessions.$set).toEqual({ courseCode: "NEW1" });
    expect(eqPairs(sessions.$where)).toContainEqual(["ts.course_code", "OLD1"]);
    expect(exams.$set).toEqual({ courseCode: "NEW1" });
  });

  it("repoints integration links stored by the old code (integrations 02 §1.6)", () => {
    const links = stmts[8];
    expect(links.$set).toEqual({ localCode: "NEW1" });
    expect(eqPairs(links.$where)).toContainEqual(["ei.local_code", "OLD1"]);
    expect(links.$where.and).toContainEqual({
      inArray: ["ei.local_table", ["courses", "timetable_sessions", "timetable_exams"]],
    });
  });

  it("rewrites the code inside other courses' prereqs and replaces", () => {
    const [prereqs, replaces] = stmts.slice(6, 8);
    for (const [s, col] of [
      [prereqs, "prereqs"],
      [replaces, "replaces"],
    ]) {
      expect(s.values.some((v) => v?.raw === col)).toBe(true);
      expect(s.values).toContain("OLD1");
      expect(JSON.stringify(s.values)).toContain('"NEW1"');
    }
  });
});

// Review finding 3 (PR #215): the rename rewrites OTHER courses' prereqs and
// replaces, so those courses changed too and the change log must say so.
describe("renameCourseStatements — change log for the courses whose references it rewrites", () => {
  const flatSql = (q) => (typeof q === "string" ? q : `${q.sql ?? q.raw ?? ""}`);
  // Flattens the mocked sql`` tree into text with nested fragments inlined.
  const textOf = (q) =>
    q.sql
      .split("?")
      .map((part, i) => {
        const v = q.values[i];
        if (i >= q.values.length) return part;
        if (v && typeof v === "object" && ("sql" in v || "raw" in v)) return part + (v.sql ? textOf(v) : v.raw);
        return `${part}?`;
      })
      .join("");
  const valuesOf = (q) =>
    q.values.flatMap((v) => (v && typeof v === "object" && "sql" in v ? valuesOf(v) : v?.raw !== undefined ? [] : [v]));

  it("with an actor: one log statement, BEFORE the array rewrites (it reads the old arrays)", () => {
    const stmts = renameCourseStatements(makeDb(), 7, 42, "OLD1", "NEW1", { actor: "u1" });
    expect(stmts).toHaveLength(10);
    const log = stmts[6];
    expect(log.op).toBe("execute");
    const text = textOf(log).replace(/\s+/g, " ");
    expect(text).toMatch(
      /^ ?insert into course_changes \(tenant_id, course_id, course_code, actor, source, diff\) select c\.tenant_id, c\.id, c\.code/
    );
    expect(text).toContain(
      "jsonb_build_object('prereqs', jsonb_build_object('before', c.prereqs, 'after', ( select coalesce(jsonb_agg("
    );
    expect(text).toContain("jsonb_build_object('replaces', jsonb_build_object('before', c.replaces, 'after',");
    expect(text).toMatch(
      /where c\.tenant_id = \? and c\.id <> \? and \(c\.prereqs @> jsonb_build_array\(\?::text\) or c\.replaces @> jsonb_build_array\(\?::text\)\)/
    );
    const values = valuesOf(log);
    expect(values).toEqual(expect.arrayContaining([7, 42, "u1", "admin", "OLD1", "NEW1"]));
    // the rewrites themselves are unchanged and follow it; the external_ids
    // relink (integrations I1) closes the batch
    expect(stmts.slice(7, 9).map((s) => s.values.find((v) => v?.raw)?.raw)).toEqual(["prereqs", "replaces"]);
    expect(flatSql(stmts[7])).toMatch(/^\s*update courses/);
  });

  it("without an actor the statements are exactly the nine of before", () => {
    expect(renameCourseStatements(makeDb(), 7, 42, "OLD1", "NEW1")).toHaveLength(9);
  });
});

describe("renameCourseBatch", () => {
  it("runs one batch, then busts the catalogue and the timetable", async () => {
    await renameCourseBatch(makeDb(), 7, 42, "OLD1", "NEW1");
    expect(calls).toEqual(["batch:9", "bustCatalogue", "bustTimetable"]);
    expect(mockBustCatalogue).toHaveBeenCalledWith(7);
    expect(mockBustTimetable).toHaveBeenCalledWith(7);
  });

  it("busts nothing when the batch fails", async () => {
    await expect(renameCourseBatch(makeDb({ failBatch: true }), 7, 42, "OLD1", "NEW1")).rejects.toThrow();
    expect(mockBustCatalogue).not.toHaveBeenCalled();
    expect(mockBustTimetable).not.toHaveBeenCalled();
  });
});

describe("parseCourseTextFields — the 5000-unit cap never splits a pair (rounds 4-5, item 3/1)", () => {
  it("a cut inside a surrogate pair drops its high half, never stores half a pair", () => {
    const desc = `${"a".repeat(4999)}\u{1F600}${"b".repeat(10)}`;
    const r = parseCourseTextFields({ desc });
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(r.courseUpdates.desc)).toBe(false);
    expect(r.courseUpdates.desc).toBe("a".repeat(4999));
  });
  it("an existing long text with emoji is cut exactly as on main (5000 UTF-16 units)", () => {
    const desc = `${"\u{1F600}".repeat(100)}${"a".repeat(5000)}`;
    expect(parseCourseTextFields({ desc }).courseUpdates.desc).toBe(desc.slice(0, 5000));
  });
  it("lecturer names are well-formed before the jsonb write (round 5, item 2)", () => {
    const r = parseCourseTextFields({ lecturers: [{ name: "Dr \ud83d", role: null }] });
    expect(r.detailUpdates.lecturers).toEqual([{ name: "Dr \ufffd", role: null }]);
  });
});

describe("parseCourseTextFields", () => {
  it("parses only the keys present, redacting emails into plain text + blocks", () => {
    const r = parseCourseTextFields({ desc: "About AI. Contact a@b.nl\n\n- one\n- two", objectives: null });
    expect(r.fields).toEqual(["desc", "objectives"]);
    expect(r.courseUpdates.desc).toBe("About AI. Contact\n\n- one\n- two");
    expect(r.blockUpdates.description[1]).toEqual({
      type: "ul",
      items: [[{ t: "text", v: "one" }], [{ t: "text", v: "two" }]],
    });
    expect(r.sourceUpdates.description).toEqual({ kind: "manual", emailsRemoved: 1 });
    expect(r.detailUpdates).toEqual({ objectives: null });
    expect(r.blockUpdates.objectives).toBeNull();
    expect(r.courseUpdates).not.toHaveProperty("assessment");
  });

  it("maps expectedKnowledge to the priorKnowledge block and teachingMethod to teaching", () => {
    const r = parseCourseTextFields({ expectedKnowledge: "Calculus", teachingMethod: "Lectures" });
    expect(r.courseUpdates.expectedKnowledge).toBe("Calculus");
    expect(r.blockUpdates.priorKnowledge).toBeTruthy();
    expect(r.detailUpdates.teachingMethod).toBe("Lectures");
    expect(r.blockUpdates.teaching).toBeTruthy();
  });

  it("caps text at 5000 characters before parsing", () => {
    const r = parseCourseTextFields({ literature: "x".repeat(6000) });
    expect(r.detailUpdates.literature).toHaveLength(5000);
  });

  it.each([
    [{ desc: 5 }, "desc must be a string"],
    [{ languages: ["english"] }, "invalid_languages"],
    [{ languages: ["en", "nl", "de", "fr", "it", "es"] }, "invalid_languages"],
    [{ assessmentTypes: ["exam"] }, "invalid_assessment_types"],
    [{ lecturers: [{ name: "a@b.nl", role: null }] }, "invalid_lecturers"],
    [{ lecturers: [{ name: "Dr. X", role: "dean" }] }, "invalid_lecturers"],
    [{ lecturers: [{ name: "" }] }, "invalid_lecturers"],
    [{ lecturers: Array.from({ length: 13 }, (_, k) => ({ name: `L${k}` })) }, "invalid_lecturers"],
    [{ lecturers: [{ name: "x".repeat(121) }] }, "invalid_lecturers"],
  ])("refuses %j with %s", (body, error) => {
    expect(parseCourseTextFields(body)).toEqual({ error });
  });

  it("accepts languages, enum assessment types (in enum order) and name-only lecturers", () => {
    const r = parseCourseTextFields({
      languages: ["en", "nl", "en"],
      assessmentTypes: ["project", "oral"],
      lecturers: [{ name: " Dr. S. Colombo ", role: "responsible" }, { name: "Dr. R. Bendor" }],
    });
    expect(r.detailUpdates).toEqual({
      languages: ["en", "nl"],
      assessmentTypes: ["oral", "project"],
      lecturers: [
        { name: "Dr. S. Colombo", role: "responsible" },
        { name: "Dr. R. Bendor", role: null },
      ],
    });
  });
});

describe("mergeCourseDetails", () => {
  it("keeps untouched fields and blocks, replaces touched ones, deletes cleared ones", () => {
    const existing = {
      objectives: "Old",
      literature: "Book",
      languages: ["en"],
      blocks: { objectives: [{ type: "p", c: [] }], literature: [{ type: "p", c: [] }] },
      fieldSources: { literature: { kind: "official" } },
      i18n: { nl: {} },
    };
    const parsed = parseCourseTextFields({ objectives: "New", literature: null });
    const merged = mergeCourseDetails(existing, parsed);
    expect(merged.objectives).toBe("New");
    expect(merged.literature).toBeNull();
    expect(merged.languages).toEqual(["en"]);
    expect(Object.keys(merged.blocks)).toEqual(["objectives"]);
    expect(merged.fieldSources).toEqual({ objectives: { kind: "manual" } });
    expect(merged.i18n).toEqual({ nl: {} });
  });

  it("starts from empty arrays when there is no row yet", () => {
    const merged = mergeCourseDetails(null, parseCourseTextFields({}));
    expect(merged).toMatchObject({ languages: [], assessmentTypes: [], lecturers: [], blocks: {}, fieldSources: {} });
  });
});

// tenant-guard findings on PR 2.
describe("rename back (A → B, then B → A)", () => {
  it("never repoints the alias FROM the new code onto itself (course_code_aliases_distinct)", () => {
    const [, repoint, , dropLive] = renameCourseStatements(makeDb(), 7, 42, "B", "A");
    const where = repoint.$where.and;
    expect(where).toContainEqual({ ne: ["a.old_code", "A"] });
    // …the alias A → B is deleted by step 4 instead.
    expect(eqPairs(dropLive.$where)).toContainEqual(["a.old_code", "A"]);
  });
});

describe("courseDetailsUpsert", () => {
  it("guards the conflict path with the tenant id", () => {
    const stmt = courseDetailsUpsert(makeDb(), 7, 42, { blocks: {}, i18n: null }, "h");
    expect(stmt.$values).toMatchObject({ tenantId: 7, courseId: 42, contentHash: "h" });
    expect(stmt.$onConflict.setWhere).toEqual({ eq: ["cd.tenant_id", 7] });
    expect(stmt.$onConflict.set).not.toHaveProperty("i18n");
  });
});

describe("dropUnchangedText", () => {
  it("drops fields equal to the stored value (course column or details column) and keeps changed ones", () => {
    const out = dropUnchangedText(
      { courseId: 5, desc: " Same ", assessment: "New", objectives: "Kept", literature: null, ec: 6 },
      { desc: "Same", assessment: "Old" },
      { objectives: "Kept", literature: null }
    );
    expect(out).toEqual({ courseId: 5, assessment: "New", ec: 6 });
  });
});

describe("lecturer names", () => {
  it("refuses a fullwidth at sign too", () => {
    expect(parseCourseTextFields({ lecturers: [{ name: "a\uFF20b.nl" }] })).toEqual({ error: "invalid_lecturers" });
  });
});
