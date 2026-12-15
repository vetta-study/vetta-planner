// course_changes diff shape and the change-log statements (archive spec §5.3,
// §6 A3). SQL is rendered with drizzle's real Postgres dialect, never run.

import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it, vi } from "vitest";
import * as schema from "../../../db/schema.js";

vi.mock("../courseRows.js", () => ({ bustCatalogue: vi.fn() }));
vi.mock("../timetableData.js", () => ({ bustTimetableCache: vi.fn() }));
vi.mock("../../../db/client.js", async () => ({ schema: await import("../../../db/schema.js") }));

const { COURSE_LOG_FIELDS, DETAIL_LOG_FIELDS, boundLongText, courseChangeDiff, courseSnapshotDiffSql } = await import(
  "./courseChangeDiff.js"
);
const { courseChangeStatement, courseImportLogStatement, courseRemovalLogStatement } = await import(
  "../admin/courseWrites.js"
);

const dialect = new PgDialect();
const render = (q) => dialect.sqlToQuery(q);
const flat = (s) => s.replace(/\s+/g, " ").trim();

describe("field lists", () => {
  it("logs every COURSE_COLUMNS key except id, with the declared SQL column names", () => {
    const keys = COURSE_LOG_FIELDS.map((f) => f.key);
    expect(keys).not.toContain("id");
    expect(keys).toContain("tracksCodes");
    expect(COURSE_LOG_FIELDS.find((f) => f.key === "tracksCodes").column).toBe("tracks_codes");
    expect(COURSE_LOG_FIELDS.find((f) => f.key === "expectedKnowledge").column).toBe("expected_knowledge");
  });

  it("details fields name real course_details columns", () => {
    const declared = new Set(Object.values(schema.courseDetails).map((c) => c?.name));
    for (const { column } of DETAIL_LOG_FIELDS) expect(declared.has(column)).toBe(true);
  });
});

describe("courseChangeDiff", () => {
  it("returns changed fields only, camelCase, with before/after", () => {
    const before = { id: 1, code: "AE1", name: "A", ec: 5, quarters: [1, 3], meta: { a: 1, b: 2 } };
    const after = { ...before, name: "B", quarters: [1, 3], meta: { b: 2, a: 1 } };
    expect(courseChangeDiff({ beforeCourse: before, afterCourse: after })).toEqual({
      name: { before: "A", after: "B" },
    });
  });

  it("a new course: every written field has before null", () => {
    expect(courseChangeDiff({ beforeCourse: null, afterCourse: { code: "X1", ec: 3, category: null } })).toEqual({
      code: { before: null, after: "X1" },
      ec: { before: null, after: 3 },
    });
  });

  it("a removal: every field has after null", () => {
    expect(courseChangeDiff({ beforeCourse: { code: "X1", tags: ["a"] }, afterCourse: null })).toEqual({
      code: { before: "X1", after: null },
      tags: { before: ["a"], after: null },
    });
  });

  it("details: a missing row counts as empty, so creating it with defaults logs nothing", () => {
    const created = { languages: [], assessmentTypes: [], lecturers: [], objectives: null };
    expect(courseChangeDiff({ beforeDetails: null, afterDetails: created })).toEqual({});
    expect(
      courseChangeDiff({ beforeDetails: null, afterDetails: { ...created, languages: ["en"], literature: "L" } })
    ).toEqual({
      "details.languages": { before: [], after: ["en"] },
      "details.literature": { before: null, after: "L" },
    });
  });

  it("ignores fields outside the logged list (derived blocks, ids)", () => {
    expect(
      courseChangeDiff({
        beforeCourse: { id: 1 },
        afterCourse: { id: 2 },
        beforeDetails: { blocks: {} },
        afterDetails: { blocks: { x: [] } },
      })
    ).toEqual({});
  });
});

describe("courseChangeDiff never logs a lone surrogate (round 4, item 3)", () => {
  it("before/after strings, also inside arrays and objects, are well-formed", () => {
    const diff = courseChangeDiff({
      beforeCourse: { name: "old", tags: [] },
      afterCourse: { name: "new \ud83d", tags: ["t\udc00"] },
      beforeDetails: null,
      afterDetails: { lecturers: [{ name: "L\ud83d" }] },
    });
    expect(diff.name.after).toBe("new \ufffd");
    expect(diff.tags.after).toEqual(["t\ufffd"]);
    expect(diff["details.lecturers"].after).toEqual([{ name: "L\ufffd" }]);
    expect(JSON.stringify(diff)).not.toMatch(/\\ud[89a-f]/i);
  });
});

describe("boundLongText (review finding 4: bulk change logs stay small)", () => {
  it("replaces a string longer than the limit by { length, sha256, head }, leaves the rest as is", async () => {
    const { createHash } = await import("node:crypto");
    const long = `${"a".repeat(299)}\u00e9`;
    const diff = {
      desc: { before: long, after: "short" },
      name: { before: "A", after: "B" },
      tags: { before: ["x".repeat(400)], after: [] },
      ec: { before: 5, after: null },
    };
    const out = boundLongText(diff);
    expect(out.desc.before).toEqual({
      length: 300,
      sha256: createHash("sha256").update(long, "utf8").digest("hex"),
      head: "a".repeat(120),
    });
    expect(out.desc.after).toBe("short");
    expect(out.name).toEqual({ before: "A", after: "B" });
    // only top-level string values are digested; arrays/objects/numbers pass through
    expect(out.tags).toEqual(diff.tags);
    expect(out.ec).toEqual({ before: 5, after: null });
    // the input is not mutated
    expect(diff.desc.before).toBe(long);
  });

  // Review round 3, item A: a head cut inside a surrogate pair is a lone
  // surrogate, which Postgres jsonb refuses — the whole import batch would fail.
  it("never cuts the head inside a surrogate pair (astral character at 119-120)", () => {
    const text = `${"a".repeat(119)}\u{1F600}${"b".repeat(300)}`;
    const { head } = boundLongText({ desc: { before: text, after: null } }).desc.before;
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    expect(lone.test(head)).toBe(false);
    expect(head).toBe(`${"a".repeat(119)}\u{1F600}`);
    expect(JSON.stringify(head)).not.toMatch(/\\ud[89ab]/i);
  });

  it("a lone surrogate already in the text never reaches the head", () => {
    const text = `\ud83d${"c".repeat(300)}`;
    const { head } = boundLongText({ desc: { before: null, after: text } }).desc.after;
    expect(head.startsWith("\ufffd")).toBe(true);
    expect(head).toHaveLength(120);
  });

  it("a string at the limit stays verbatim", () => {
    const atLimit = "b".repeat(256);
    expect(boundLongText({ desc: { before: null, after: atLimit } })).toEqual({
      desc: { before: null, after: atLimit },
    });
  });
});

describe("courseSnapshotDiffSql", () => {
  it("after side (baseline): before null, after the column value; details only when the row exists", () => {
    const { sql, params } = render(courseSnapshotDiffSql({ side: "after" }));
    const text = flat(sql);
    expect(text).toContain("jsonb_build_object('before', null, 'after', f.value)");
    expect(text).toContain("::text, to_jsonb(c.tracks_codes)");
    expect(text).toContain("case when d.id is null then '{}'::jsonb else jsonb_build_object(");
    expect(text).toContain("to_jsonb(d.teaching_method)");
    expect(params).toContain("tracksCodes");
    expect(params).toContain("details.teachingMethod");
    expect(params).not.toContain("id");
  });

  it("before side (removal): before the value, after null", () => {
    const text = flat(render(courseSnapshotDiffSql({ side: "before" })).sql);
    expect(text).toContain("jsonb_build_object('before', f.value, 'after', null)");
    expect(text).toContain("::text, to_jsonb(c.code)");
  });

  it("refuses an unknown side", () => {
    expect(() => courseSnapshotDiffSql({ side: "x" })).toThrow(/bad side/);
  });

  // Review finding 5 (PR #215): changed fields only, like courseChangeDiff —
  // a field NULL on both sides (and a details field at its empty value) is not
  // a change and must not appear in a baseline or removal row.
  it("omits fields that are NULL on both sides, and details fields at their empty value", () => {
    for (const side of ["after", "before"]) {
      const { sql, params } = render(courseSnapshotDiffSql({ side }));
      const text = flat(sql);
      expect(text).toMatch(
        /from jsonb_each\(.*\) f where f\.value <> 'null'::jsonb and f\.value is distinct from \(\$\d+::jsonb -> f\.key\)\)$/
      );
      const empties = JSON.parse(params.find((p) => typeof p === "string" && p.startsWith("{")));
      expect(empties).toEqual({ "details.languages": [], "details.assessmentTypes": [], "details.lecturers": [] });
    }
  });

  it("keeps the { before, after } shape per field, on the requested side", () => {
    expect(flat(render(courseSnapshotDiffSql({ side: "after" })).sql)).toContain(
      "jsonb_object_agg(f.key, jsonb_build_object('before', null, 'after', f.value))"
    );
    expect(flat(render(courseSnapshotDiffSql({ side: "before" })).sql)).toContain(
      "jsonb_object_agg(f.key, jsonb_build_object('before', f.value, 'after', null))"
    );
  });
});

describe("change-log statements (courseWrites.js)", () => {
  const capture = { execute: (q) => q };

  it("courseChangeStatement inserts one row with the given fields", () => {
    const db = drizzle(async () => ({ rows: [] }), { schema });
    const q = courseChangeStatement(db, {
      tenantId: 3,
      courseId: 9,
      courseCode: "AE1",
      actor: "user-uuid",
      source: "admin",
      diff: { name: { before: "a", after: "b" } },
    }).toSQL();
    expect(q.sql).toMatch(/^insert into "course_changes"/);
    expect(q.params).toEqual(expect.arrayContaining([3, 9, "AE1", "user-uuid", "admin"]));
  });

  it("courseRemovalLogStatement reads the live row, tenant-scoped", () => {
    const { sql, params } = render(courseRemovalLogStatement(capture, { tenantId: 3, courseId: 9, actor: "u" }));
    const text = flat(sql);
    expect(text).toMatch(/^insert into course_changes \(tenant_id, course_id, course_code, actor, source, diff\)/);
    expect(text).toContain("left join course_details d on d.course_id = c.id and d.tenant_id = c.tenant_id");
    expect(text).toMatch(/where c\.id = \$\d+ and c\.tenant_id = \$\d+$/);
    expect(params.slice(-2)).toEqual([9, 3]);
  });

  it("courseImportLogStatement resolves ids by (tenant, code) and keeps unresolvable codes", () => {
    const entries = [{ code: "A1", diff: { ec: { before: 5, after: 6 } } }];
    const { sql, params } = render(courseImportLogStatement(capture, { tenantId: 3, actor: "u", entries }));
    const text = flat(sql);
    expect(text).toContain("from jsonb_to_recordset(");
    expect(text).toMatch(/left join courses c on c\.tenant_id = \$\d+ and c\.code = r\.code/);
    expect(params).toContain(JSON.stringify(entries));
    expect(params.filter((p) => p === 3)).toHaveLength(2);
  });

  it("truncates an over-long actor to the column width", () => {
    const { params } = render(courseRemovalLogStatement(capture, { tenantId: 1, courseId: 1, actor: "x".repeat(80) }));
    expect(params).toContain("x".repeat(64));
  });
});
