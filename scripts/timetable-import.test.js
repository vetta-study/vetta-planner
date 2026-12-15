import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it, vi } from "vitest";
import { timetableExams } from "../db/schema.js";
import {
  examCourseWrites,
  examRunCounts,
  examWriteQueries,
  importCourseWrites,
  parseExamCsv,
  parseImportArgs,
  parseImportCsv,
  parseImportKind,
  planCourse,
  planExamCourse,
  planExamImport,
  planImport,
  relinkHint,
  runExamImport,
  runSessionImport,
  termLinkStatements,
} from "./timetable-import.mjs";

describe("parseImportCsv", () => {
  it("maps aliases, days, times and weeks", () => {
    const csv =
      "module_code,kind,group,weekday,start,end,weeks,room\nMW1234,VO,,Tue,10:15,11:45,all,MW 0001\nMW1234,UE,A,3,14:00,15:30,1;3,MW 1801\n";
    const r = parseImportCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      {
        code: "MW1234",
        session: {
          kind: "lecture",
          groupLabel: null,
          weekday: 2,
          startMin: 615,
          endMin: 705,
          weeks: null,
          room: "MW 0001",
          note: null,
        },
      },
      {
        code: "MW1234",
        session: {
          kind: "tutorial",
          groupLabel: "A",
          weekday: 3,
          startMin: 840,
          endMin: 930,
          weeks: [1, 3],
          room: "MW 1801",
          note: null,
        },
      },
    ]);
  });
  it("reports bad lines with their line number and keeps the good ones", () => {
    const r = parseImportCsv(
      "module_code,kind,group,weekday,start,end,weeks,room\nX,VO,,Sun,10:00,11:00,all,\nY,VO,,Mon,10:00,11:00,all,\n"
    );
    expect(r.errors[0]).toMatch(/line 2/);
    expect(r.rows.map((x) => x.code)).toEqual(["Y"]);
  });
  it("handles quoted fields with commas", () => {
    const r = parseImportCsv(
      'module_code,kind,group,weekday,start,end,weeks,room\nZ,VO,,Mon,10:00,11:00,all,"Hörsaal 1, Garching"\n'
    );
    expect(r.rows[0].session.room).toBe("Hörsaal 1, Garching");
  });
  it("errors when a required column is missing", () => {
    const r = parseImportCsv("module_code,kind,group,weekday,start,end,weeks\nX,VO,,Mon,10:00,11:00,all\n");
    expect(r.rows).toEqual([]);
    expect(r.errors[0]).toMatch(/missing columns:.*room/);
  });
  it("accepts German weekday abbreviations and the Ü/PR kind aliases", () => {
    const csv =
      "module_code,kind,group,weekday,start,end,weeks,room\nA,PR,,Di,09:00,10:00,all,\nA,Ü,,Mi,09:00,10:00,all,\nA,VO,,Do,09:00,10:00,all,\n";
    const r = parseImportCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => [x.session.kind, x.session.weekday])).toEqual([
      ["lab", 2],
      ["tutorial", 3],
      ["lecture", 4],
    ]);
  });
});

const session = (over = {}) => ({
  kind: "lecture",
  groupLabel: null,
  weekday: 2,
  startMin: 600,
  endMin: 660,
  weeks: null,
  room: "A",
  note: null,
  ...over,
});

describe("planImport", () => {
  it("surfaces unknown module codes and out-of-range weeks as errors, excluding them from the plan", () => {
    const rows = [
      { code: "UNKNOWN", session: session() },
      { code: "KNOWN", session: session({ weeks: [5] }) },
    ];
    const { byCode, errors } = planImport(rows, [], new Set(["KNOWN"]), 3);
    expect(errors.some((e) => /UNKNOWN.*not in the catalogue/.test(e))).toBe(true);
    expect(errors.some((e) => /KNOWN.*weeks beyond 3/.test(e))).toBe(true);
    expect(byCode.size).toBe(0);
  });
  it("carries forward parse errors untouched", () => {
    const { errors } = planImport([], ["line 2: bad row"], new Set(), 10);
    expect(errors).toEqual(["line 2: bad row"]);
  });
  it("drops a course with unbalanced groups and reports why", () => {
    const rows = [
      { code: "X", session: session({ groupLabel: "A" }) },
      { code: "X", session: session({ groupLabel: null, weekday: 3 }) },
    ];
    const { byCode, errors } = planImport(rows, [], new Set(["X"]), 10);
    expect(byCode.has("X")).toBe(false);
    expect(errors.some((e) => e.startsWith("X:"))).toBe(true);
  });
});

describe("planCourse", () => {
  it("identical re-run: matches everything, no writes", () => {
    const existing = [{ id: 1, revision: 2, ...session() }];
    const incoming = [session()];
    const { toInsert, toDelete } = planCourse(existing, incoming);
    expect(toInsert).toEqual([]);
    expect(toDelete).toEqual([]);
  });
  it("one changed field: exactly one delete plus one insert", () => {
    const existing = [{ id: 1, revision: 0, ...session() }];
    const incoming = [session({ startMin: 615, endMin: 675 })];
    const { toInsert, toDelete } = planCourse(existing, incoming);
    expect(toDelete).toEqual([1]);
    expect(toInsert).toEqual([session({ startMin: 615, endMin: 675 })]);
  });
  it("a duplicate CSV row with no existing match collapses to one insert", () => {
    const incoming = [session(), session()];
    const { toInsert, toDelete } = planCourse([], incoming);
    expect(toInsert).toEqual([session()]);
    expect(toDelete).toEqual([]);
  });
  it("matching ignores note: an existing note survives an incoming row with note null", () => {
    const existing = [{ id: 1, revision: 0, ...session({ note: "room change confirmed by email" }) }];
    const incoming = [session({ note: null })];
    const { toInsert, toDelete } = planCourse(existing, incoming);
    expect(toInsert).toEqual([]);
    expect(toDelete).toEqual([]);
  });
});

describe("parseImportArgs", () => {
  const argv = (...rest) => ["node", "scripts/timetable-import.mjs", ...rest];

  it("reads tenant, term, file and --live", () => {
    expect(parseImportArgs(argv("--tenant", "tum", "--term", "12", "--file", "x.csv", "--live"))).toEqual({
      slug: "tum",
      termId: 12,
      file: "x.csv",
      live: true,
    });
  });

  it("exits 2 with the usage line when an argument is missing", () => {
    const r = parseImportArgs(argv("--tenant", "tum", "--file", "x.csv"));
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatch(/^Usage:/);
  });

  // tenant-guard: the slug goes straight into a WHERE clause; reject anything
  // the API's own slug rule would refuse before a query is ever built.
  it.each([
    ["TUM"],
    ["tum; drop table"],
    ["../tum"],
    ["a".repeat(65)],
  ])("exits 1 on an invalid tenant slug %s", (slug) => {
    const r = parseImportArgs(argv("--tenant", slug, "--term", "12", "--file", "x.csv"));
    expect(r.exitCode).toBe(1);
    expect(r.error).toMatch(/invalid --tenant/);
  });
});

// Archive spec §6 A3, writer 3: the sessions import links each course batch to
// its offering when featureFlags.archiveOfferings is on, and writes exactly
// what it wrote before when it is off.
describe("importCourseWrites", () => {
  const S = { id: "s.id", tenantId: "s.tenant_id" };
  const drizzle = { and: (...a) => ({ and: a }), eq: (a, b) => ({ eq: [a, b] }) };
  const makeDb = () => ({
    insert: (table) => ({ values: (v) => ({ op: "insert", table, v }) }),
    delete: (table) => ({ where: (w) => ({ op: "delete", table, w }) }),
    execute: (q) => ({ op: "execute", q }),
  });
  const args = (featureFlags) => ({
    S,
    tenant: { id: 3, featureFlags },
    termId: 12,
    code: "MW1234",
    toInsert: [{ kind: "lecture", weekday: 2 }],
    toDelete: [41],
  });

  it("flag off: the inserts then the deletes, nothing else", () => {
    const out = importCourseWrites(makeDb(), drizzle, args({}));
    expect(out.map((w) => w.op)).toEqual(["insert", "delete"]);
    expect(out[0].v).toEqual({ kind: "lecture", weekday: 2, tenantId: 3, termId: 12, courseCode: "MW1234" });
    expect(out[1].w).toEqual({ and: [{ eq: ["s.id", 41] }, { eq: ["s.tenant_id", 3] }] });
  });

  it("flag on: the same writes, then the six course-level link statements (term-level ones run once per term)", () => {
    const out = importCourseWrites(makeDb(), drizzle, args({ archiveOfferings: true }));
    expect(out.map((w) => w.op)).toEqual(["insert", "delete", ...Array(6).fill("execute")]);
  });

  // Review round 3, item I: the academic-term upsert, stale clear and term link
  // are per term, not per course.
  it("termLinkStatements: the three term-level statements with the flag on, nothing off", () => {
    const on = termLinkStatements(makeDb(), { id: 3, featureFlags: { archiveOfferings: true } }, 12);
    expect(on.map((w) => w.op)).toEqual(["execute", "execute", "execute"]);
    expect(termLinkStatements(makeDb(), { id: 3, featureFlags: {} }, 12)).toEqual([]);
  });
});

// ── --kind exams (timetable-next spec §6.1, §10 T1) ─────────────────────────

const EXAM_HEADER = "module_code,date,start,end,room,label";
const exam = (over = {}) => ({
  date: "2027-02-15",
  startMin: 600,
  endMin: 720,
  room: "MW 0001",
  label: null,
  ...over,
});
const TERM = { id: 3, lectureStart: "2026-10-12", lectureEnd: "2027-02-05", status: "published" };

describe("parseExamCsv", () => {
  it("parses a row, with BOM, CRLF and a quoted room containing a comma", () => {
    const r = parseExamCsv(
      `﻿${EXAM_HEADER}\r\nMW1234,2027-02-15,10:00,12:00,"Hörsaal 1, Garching",Written\r\nMW1234,2027-04-08,08:30,10:00,,\r\n`
    );
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { code: "MW1234", exam: exam({ room: "Hörsaal 1, Garching", label: "Written" }) },
      { code: "MW1234", exam: exam({ date: "2027-04-08", startMin: 510, endMin: 600, room: null }) },
    ]);
  });

  it("errors on a sessions header and says which --kind it looks like", () => {
    const r = parseExamCsv("module_code,kind,group,weekday,start,end,weeks,room\nX,VO,,Mon,10:00,11:00,all,\n");
    expect(r.rows).toEqual([]);
    expect(r.errors).toEqual(["missing columns: date, label (this looks like a sessions CSV: --kind sessions)"]);
  });

  it("errors when a contract column is missing, even an optional-value one", () => {
    const r = parseExamCsv("module_code,date,start,end,room\nX,2027-02-15,10:00,12:00,A\n");
    expect(r.errors).toEqual(["missing columns: label"]);
  });

  it("reports bad rows by line and keeps the good ones", () => {
    const r = parseExamCsv(
      [
        EXAM_HEADER,
        "A,2027-02-30,10:00,12:00,,", // not a real date
        "B,2027-02-15,12:00,10:00,,", // end before start
        "C,2027-02-15,,,,", // date without a time
        "D,2027-02-15,10:75,12:00,,", // not HH:MM
        ",2027-02-15,10:00,12:00,,", // no code
        `E,2027-02-15,10:00,12:00,,${"x".repeat(65)}`, // label too long
        `F,2027-02-15,10:00,12:00,${"r".repeat(129)},`, // room too long
        "G,2027-02-15,10:00,12:00,,",
      ].join("\n")
    );
    expect(r.rows.map((x) => x.code)).toEqual(["G"]);
    expect(r.errors).toEqual([
      "line 2 (A): Exam date must be YYYY-MM-DD",
      "line 3 (B): Exam end time must be after start time",
      "line 4 (C): no start/end time; a date without a time is not importable (list it in *-exams-without-time.txt)",
      "line 5 (D): Exam end time must be after start time",
      "line 6: missing module_code",
      "line 7 (E): label longer than 64 characters",
      "line 8 (F): room longer than 128 characters",
    ]);
  });
});

describe("planExamImport", () => {
  const row = (code, over) => ({ code, exam: exam(over) });

  it("unknown code → error and excluded", () => {
    const { byCode, errors } = planExamImport([row("NOPE")], [], new Set(["MW1"]), TERM);
    expect(errors).toEqual(["NOPE: not in the catalogue, skipped"]);
    expect(byCode.size).toBe(0);
  });

  it("date window is [lecture_start, lecture_end + 120 days]", () => {
    const rows = [
      row("MW1", { date: "2026-10-12" }), // first lecture day: in
      row("MW1", { date: "2027-06-05" }), // lecture_end + 120: in
      row("MW1", { date: "2027-06-06" }), // one day later: out
      row("MW1", { date: "2026-10-11" }), // day before: out
      row("MW1", { date: "2028-02-15" }), // year typo: out
    ];
    const { byCode, errors } = planExamImport(rows, [], new Set(["MW1"]), TERM);
    expect(byCode.get("MW1").map((e) => e.date)).toEqual(["2026-10-12", "2027-06-05"]);
    expect(errors).toEqual([
      "MW1: exam date 2027-06-06 outside 2026-10-12..2027-06-05, skipped row",
      "MW1: exam date 2026-10-11 outside 2026-10-12..2027-06-05, skipped row",
      "MW1: exam date 2028-02-15 outside 2026-10-12..2027-06-05, skipped row",
    ]);
  });

  it("identical rows of one course collapse; the same exam for two modules stays two rows", () => {
    const rows = [row("MW1"), row("MW1"), row("MW2")];
    const { byCode, errors } = planExamImport(rows, ["line 9: bad"], new Set(["MW1", "MW2"]), TERM);
    expect(errors).toEqual(["line 9: bad"]);
    expect(byCode.get("MW1")).toEqual([exam()]);
    expect(byCode.get("MW2")).toEqual([exam()]);
  });
});

describe("planExamCourse", () => {
  const ex = (id, revision, over) => ({ id, revision, ...exam(over) });

  it("identical re-run: untouched, no writes (id and revision survive)", () => {
    const d = planExamCourse([ex(7, 2)], [exam()]);
    expect(d).toEqual({ toInsert: [], toUpdate: [], toDelete: [] });
  });

  it("moved time: one update in place with revision + 1, never delete+insert", () => {
    const moved = exam({ startMin: 780, endMin: 900 });
    const d = planExamCourse([ex(7, 2)], [moved]);
    expect(d).toEqual({ toInsert: [], toUpdate: [{ id: 7, row: moved, revision: 3 }], toDelete: [] });
  });

  it("pairs by label first: a retake moving does not steal the main exam's id", () => {
    const existing = [ex(1, 0, { label: "Written" }), ex(2, 0, { date: "2027-04-08", label: "Retake" })];
    const retakeMoved = exam({ date: "2027-04-09", label: "Retake" });
    const d = planExamCourse(existing, [exam({ label: "Written" }), retakeMoved]);
    expect(d).toEqual({ toInsert: [], toUpdate: [{ id: 2, row: retakeMoved, revision: 1 }], toDelete: [] });
  });

  it("within a label, pairs by date order", () => {
    const existing = [ex(10, 0, { date: "2027-02-20" }), ex(11, 4, { date: "2027-02-10" })];
    const a = exam({ date: "2027-02-11" });
    const b = exam({ date: "2027-02-21" });
    const d = planExamCourse(existing, [b, a]);
    expect(d.toUpdate).toEqual([
      { id: 11, row: a, revision: 5 },
      { id: 10, row: b, revision: 1 },
    ]);
    expect(d.toInsert).toEqual([]);
    expect(d.toDelete).toEqual([]);
  });

  it("leftover incoming → insert; leftover existing → delete; null label pairs only with null", () => {
    const existing = [ex(1, 0, { label: null }), ex(2, 0, { label: "Old" })];
    const retake = exam({ date: "2027-04-08", label: "Retake" });
    const d = planExamCourse(existing, [retake]);
    expect(d).toEqual({ toInsert: [retake], toUpdate: [], toDelete: [1, 2] });
  });

  it("new course: everything inserts", () => {
    expect(planExamCourse([], [exam()])).toEqual({ toInsert: [exam()], toUpdate: [], toDelete: [] });
  });
});

describe("parseImportKind", () => {
  const argv = (...rest) => ["node", "scripts/timetable-import.mjs", "--tenant", "tum", ...rest];
  it("defaults to sessions, so today's command is unchanged", () => {
    expect(parseImportKind(argv("--term", "3"))).toEqual({ kind: "sessions" });
  });
  it.each(["sessions", "exams"])("accepts --kind %s", (kind) => {
    expect(parseImportKind(argv("--kind", kind))).toEqual({ kind });
  });
  it.each([["lectures"], [undefined]])("exits 2 with the usage line on --kind %s", (kind) => {
    const r = parseImportKind(argv("--kind", ...(kind ? [kind] : [])));
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatch(/^Usage:.*--kind sessions\|exams/);
  });
});

describe("examWriteQueries (tenant-guard: every write is tenant-scoped)", () => {
  const db = drizzle(async () => ({ rows: [] }));
  const base = { tenantId: 42, termId: 3, courseCode: "MW1" };
  const now = new Date("2026-10-23T10:00:00Z");

  it("insert carries tenant, term and course in its values; update/delete scope by id + tenant + term + course", () => {
    const plan = {
      toInsert: [exam({ id: 999 })],
      toUpdate: [{ id: 7, row: exam({ startMin: 780, endMin: 900 }), revision: 3 }],
      toDelete: [8],
    };
    const [ins, upd, del] = examWriteQueries(db, timetableExams, base, plan, now).map((q) => q.toSQL());

    expect(ins.sql).toMatch(/^insert into "timetable_exams"/);
    expect(ins.params).toEqual(expect.arrayContaining([42, 3, "MW1", "2027-02-15", 600, 720]));
    expect(ins.params).not.toContain(999); // a row's own id never reaches an insert

    const scoped =
      /where \("timetable_exams"\."id" = \$\d+ and "timetable_exams"\."tenant_id" = \$\d+ and "timetable_exams"\."term_id" = \$\d+ and "timetable_exams"\."course_code" = \$\d+\)$/;
    expect(upd.sql).toMatch(/^update "timetable_exams" set /);
    expect(upd.sql).toMatch(scoped);
    expect(upd.sql).toContain('"revision" = $');
    expect(upd.params.slice(-4)).toEqual([7, 42, 3, "MW1"]);
    expect(upd.params).toContain(3); // revision
    expect(upd.params).toContain(780);

    expect(del.sql).toMatch(/^delete from "timetable_exams"/);
    expect(del.sql).toMatch(scoped);
    expect(del.params).toEqual([8, 42, 3, "MW1"]);
  });
});

// Archive spec §6 A3, writer 4: with featureFlags.archiveOfferings on, each
// exams course batch carries the archive link statements (offering
// find-or-create, timetable_exams.offering_id, demotion of a timetable
// offering left without rows); off, it is exactly examWriteQueries.
describe("examCourseWrites (archiveOfferings)", () => {
  const dialect = new PgDialect();
  const base = { tenantId: 42, termId: 3, courseCode: "MW1" };
  const now = new Date("2026-10-23T10:00:00Z");
  const plan = {
    toInsert: [exam()],
    toUpdate: [{ id: 7, row: exam({ startMin: 780, endMin: 900 }), revision: 3 }],
    toDelete: [8],
  };
  // a drizzle db whose raw execute() is captured instead of run
  const makeDb = () =>
    Object.assign(Object.create(drizzle(async () => ({ rows: [] }))), { execute: (q) => ({ rawSql: q }) });
  const shape = (q) =>
    q.rawSql ? `raw:${dialect.sqlToQuery(q.rawSql).sql.replace(/\s+/g, " ").trim()}` : q.toSQL().sql;

  it("flag off: exactly examWriteQueries, nothing appended", () => {
    const db = makeDb();
    const tenant = { id: 42, featureFlags: { archiveOfferings: false } };
    const out = examCourseWrites(db, tenant, timetableExams, base, plan, now).map(shape);
    expect(out).toEqual(examWriteQueries(db, timetableExams, base, plan, now).map(shape));
    expect(out).toHaveLength(3);
    expect(out.some((s) => s.startsWith("raw:"))).toBe(false);
    // a tenant row without the flag key is off too
    expect(examCourseWrites(db, { id: 42, featureFlags: {} }, timetableExams, base, plan, now)).toHaveLength(3);
  });

  it("flag on: the same three writes first, then the six course-level link statements for this course and term", () => {
    const db = makeDb();
    const tenant = { id: 42, featureFlags: { archiveOfferings: true } };
    const out = examCourseWrites(db, tenant, timetableExams, base, plan, now);
    expect(out).toHaveLength(9);
    expect(out.slice(0, 3).map(shape)).toEqual(examWriteQueries(db, timetableExams, base, plan, now).map(shape));
    const links = out.slice(3).map((q) => dialect.sqlToQuery(q.rawSql));
    expect(links).toHaveLength(6);
    for (const l of links) expect(l.params).toContain(42);
    const text = links.map((l) => l.sql.replace(/\s+/g, " ").trim());
    expect(text.find((t) => t.startsWith("insert into course_offerings"))).toBeDefined();
    const examLink = links.find((l) =>
      / update timetable_exams x set offering_id = target\.offering_id/.test(l.sql.replace(/\s+/g, " "))
    );
    expect(examLink.params).toEqual(expect.arrayContaining([42, "MW1", 3]));
    expect(text.at(-2)).toMatch(/^update course_offerings o set status = 'planned'/);
    expect(text.at(-1)).toMatch(/^delete from course_offerings o/);
    for (const l of links.slice(-3)) expect(l.params).toContain("MW1"); // demotion narrowed to this course
  });
});

describe("runExamImport", () => {
  const csv = (...lines) => [EXAM_HEADER, ...lines].join("\n");
  const makeStore = (existingByCode = {}, { failOn } = {}) => ({
    knownCodes: vi.fn(async () => new Set(["MW1", "MW2"])),
    existing: vi.fn(async (code) => existingByCode[code] ?? []),
    apply: vi.fn(async (code) => {
      if (code === failOn) throw new Error("batch failed");
    }),
    bust: vi.fn(async () => {}),
  });
  const quiet = () => {};

  it("dry run plans everything and writes nothing", async () => {
    const store = makeStore();
    const r = await runExamImport({
      text: csv("MW1,2027-02-15,10:00,12:00,,"),
      term: TERM,
      live: false,
      store,
      log: quiet,
    });
    expect(r).toEqual({
      status: "succeeded",
      totals: { courses: 1, inserted: 1, updated: 0, deleted: 0, errors: 0 },
      errors: [],
      linkError: null,
    });
    expect(store.apply).not.toHaveBeenCalled();
    expect(store.bust).not.toHaveBeenCalled();
  });

  it("live on a published term: applies one batch per course and busts the cache once", async () => {
    const store = makeStore({ MW1: [{ id: 5, revision: 0, ...exam() }] });
    const r = await runExamImport({
      text: csv("MW1,2027-02-15,13:00,15:00,MW 0001,", "MW2,2027-02-16,10:00,12:00,,"),
      term: TERM,
      live: true,
      store,
      log: quiet,
    });
    expect(r.status).toBe("succeeded");
    expect(r.totals).toEqual({ courses: 2, inserted: 1, updated: 1, deleted: 0, errors: 0 });
    expect(store.apply).toHaveBeenCalledTimes(2);
    expect(store.apply.mock.calls[0][1].toUpdate[0]).toMatchObject({ id: 5, revision: 1 });
    expect(store.bust).toHaveBeenCalledTimes(1);
  });

  it("re-run of the same file: zero writes, no bust", async () => {
    const store = makeStore({ MW1: [{ id: 5, revision: 1, ...exam() }] });
    const r = await runExamImport({
      text: csv("MW1,2027-02-15,10:00,12:00,MW 0001,"),
      term: TERM,
      live: true,
      store,
      log: quiet,
    });
    expect(r.totals).toEqual({ courses: 1, inserted: 0, updated: 0, deleted: 0, errors: 0 });
    expect(store.apply).not.toHaveBeenCalled();
    expect(store.bust).not.toHaveBeenCalled();
  });

  it("live with any problem anywhere aborts before the first write", async () => {
    const store = makeStore();
    const r = await runExamImport({
      text: csv("MW1,2027-02-15,10:00,12:00,,", "UNKNOWN,2027-02-15,10:00,12:00,,"),
      term: TERM,
      live: true,
      store,
      log: quiet,
    });
    expect(r.status).toBe("aborted");
    expect(r.errors).toEqual(["UNKNOWN: not in the catalogue, skipped"]);
    expect(store.existing).not.toHaveBeenCalled();
    expect(store.apply).not.toHaveBeenCalled();
  });

  it("dry run with a problem still shows the plan and reports aborted", async () => {
    const store = makeStore();
    const r = await runExamImport({
      text: csv("MW1,2027-02-15,10:00,12:00,,", "MW2,2029-01-01,10:00,12:00,,"),
      term: TERM,
      live: false,
      store,
      log: quiet,
    });
    expect(r.status).toBe("aborted");
    expect(r.totals).toEqual({ courses: 1, inserted: 1, updated: 0, deleted: 0, errors: 1 });
    expect(store.apply).not.toHaveBeenCalled();
  });

  it("a throwing batch returns failed with the error, after busting for the course that committed", async () => {
    const store = makeStore({}, { failOn: "MW2" });
    const r = await runExamImport({
      text: csv("MW1,2027-02-15,10:00,12:00,,", "MW2,2027-02-16,10:00,12:00,,"),
      term: TERM,
      live: true,
      store,
      log: quiet,
    });
    expect(r.status).toBe("failed");
    expect(r.error.message).toBe("batch failed");
    expect(store.bust).toHaveBeenCalledTimes(1);
    // Only MW1 committed, so only MW1 is counted.
    expect(r.totals).toEqual({ courses: 1, inserted: 1, updated: 0, deleted: 0, errors: 0 });
  });

  it("a failing cache bust never escapes, so the run can still be recorded", async () => {
    const store = makeStore();
    store.bust.mockRejectedValue(new Error("redis down"));
    const log = vi.fn();
    const r = await runExamImport({
      text: csv("MW1,2027-02-15,10:00,12:00,,"),
      term: TERM,
      live: true,
      store,
      log,
    });
    expect(r.status).toBe("succeeded");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("cache bust failed: redis down"));
  });
});

// Review round 4, item 4: the trailing term-level archive link run happens
// after any committed write even when a later course batch throws, never
// replaces the import's own error, and never runs on aborted/no-write runs.
describe("trailing archive term links (round 4)", () => {
  const CODES = ["C1", "C2", "C3", "C4", "C5", "C6", "C7"];
  const failingStore = ({ failOn = "C6", finishFails = false } = {}) => {
    const calls = [];
    return {
      calls,
      knownCodes: vi.fn(async () => new Set(CODES)),
      existing: vi.fn(async () => []),
      apply: vi.fn(async (code) => {
        if (code === failOn) throw new Error("batch 6 failed");
        calls.push(`apply:${code}`);
      }),
      finishLinks: vi.fn(async () => {
        calls.push("finishLinks");
        if (finishFails) throw new Error("links failed");
      }),
      bust: vi.fn(async () => {
        calls.push("bust");
      }),
    };
  };
  const sessionRows = new Map(
    CODES.map((c) => [
      c,
      [{ kind: "lecture", groupLabel: "", weekday: 1, startMin: 600, endMin: 690, weeks: null, room: "R", note: null }],
    ])
  );
  const examCsv = [EXAM_HEADER, ...CODES.map((c) => `${c},2027-02-15,10:00,12:00,,`)].join("\n");
  const logs = [];
  const log = (m) => logs.push(m);

  it("sessions: a throwing 6th batch still gets the trailing links (after the 5 commits), and its own error wins", async () => {
    const store = failingStore();
    await expect(runSessionImport({ byCode: sessionRows, live: true, store, log })).rejects.toThrow("batch 6 failed");
    expect(store.calls).toEqual(["apply:C1", "apply:C2", "apply:C3", "apply:C4", "apply:C5", "finishLinks", "bust"]);
  });

  it("sessions: a failing link run is logged, never replaces the import's error", async () => {
    logs.length = 0;
    const store = failingStore({ finishFails: true });
    await expect(runSessionImport({ byCode: sessionRows, live: true, store, log })).rejects.toThrow("batch 6 failed");
    expect(logs.some((l) => /archive term links failed: links failed/.test(l))).toBe(true);
    expect(store.bust).toHaveBeenCalledTimes(1);
  });

  it("sessions: no write (dry run, or the first batch throws) = no link run", async () => {
    const dry = failingStore();
    await runSessionImport({ byCode: sessionRows, live: false, store: dry, log });
    const first = failingStore({ failOn: "C1" });
    await expect(runSessionImport({ byCode: sessionRows, live: true, store: first, log })).rejects.toThrow();
    for (const s of [dry, first]) expect(s.finishLinks).not.toHaveBeenCalled();
  });

  it("exams: a throwing 6th batch still gets the trailing links, and the result keeps the batch's error", async () => {
    const store = failingStore();
    const r = await runExamImport({ text: examCsv, term: TERM, live: true, store, log });
    expect(r.status).toBe("failed");
    expect(r.error.message).toBe("batch 6 failed");
    expect(store.calls).toEqual(["apply:C1", "apply:C2", "apply:C3", "apply:C4", "apply:C5", "finishLinks", "bust"]);
  });

  it("exams: a failing link run is logged; aborted and dry runs never run it", async () => {
    logs.length = 0;
    const store = failingStore({ finishFails: true });
    const r = await runExamImport({ text: examCsv, term: TERM, live: true, store, log });
    expect(r.error.message).toBe("batch 6 failed");
    expect(logs.some((l) => /archive term links failed: links failed/.test(l))).toBe(true);
    const aborted = failingStore();
    const a = await runExamImport({
      text: `${examCsv}\nNOPE1,2027-02-15,10:00,12:00,,`,
      term: TERM,
      live: true,
      store: aborted,
      log,
    });
    expect(a.status).toBe("aborted");
    const dry = failingStore();
    await runExamImport({ text: examCsv, term: TERM, live: false, store: dry, log });
    for (const s of [aborted, dry]) expect(s.finishLinks).not.toHaveBeenCalled();
  });
});

// Review round 5, items 3-4: the sessions cache bust is guarded like the exams
// one, and an unfinished trailing link run is reported (never thrown over the
// import's own error).
describe("round 5: guarded bust, visible link failure", () => {
  const CODES = ["C1", "C2"];
  const store = ({ finishFails = false, bustFails = false, failOn = null } = {}) => ({
    knownCodes: vi.fn(async () => new Set(CODES)),
    existing: vi.fn(async () => []),
    apply: vi.fn(async (code) => {
      if (code === failOn) throw new Error("batch failed");
    }),
    finishLinks: vi.fn(async () => {
      if (finishFails) throw new Error("links failed");
    }),
    bust: vi.fn(async () => {
      if (bustFails) throw new Error("redis down");
    }),
  });
  const rows = new Map(
    CODES.map((c) => [
      c,
      [{ kind: "lecture", groupLabel: "", weekday: 1, startMin: 600, endMin: 690, weeks: null, room: "R", note: null }],
    ])
  );
  const examCsv = [EXAM_HEADER, ...CODES.map((c) => `${c},2027-02-15,10:00,12:00,,`)].join("\n");

  it("sessions: a failing cache bust is logged, never replaces the batch error, never fails a good run", async () => {
    const logs = [];
    const log = (m) => logs.push(m);
    await expect(
      runSessionImport({ byCode: rows, live: true, store: store({ bustFails: true, failOn: "C2" }), log })
    ).rejects.toThrow("batch failed");
    const ok = await runSessionImport({ byCode: rows, live: true, store: store({ bustFails: true }), log });
    expect(ok.totals).toEqual({ courses: 2, inserted: 2, deleted: 0 });
    expect(logs.filter((l) => /cache bust failed: redis down/.test(l))).toHaveLength(2);
  });

  it("sessions: an unfinished link run comes back as linkError (main exits non-zero with the relink hint)", async () => {
    const r = await runSessionImport({ byCode: rows, live: true, store: store({ finishFails: true }), log: () => {} });
    expect(r.linkError).toBe("links failed");
    const fine = await runSessionImport({ byCode: rows, live: true, store: store(), log: () => {} });
    expect(fine.linkError).toBeNull();
    expect(relinkHint("tum", "links failed")).toBe(
      "[timetable-import] archive term links not finished (links failed) — run node scripts/migrations/0062-timetable-archive-links.js --relink --tenant tum"
    );
  });

  it("exams: writes succeeded + link run failed = status succeeded with linkError, recorded as counts.linkError", async () => {
    const r = await runExamImport({
      text: examCsv,
      term: TERM,
      live: true,
      store: store({ finishFails: true }),
      log: () => {},
    });
    expect(r.status).toBe("succeeded");
    expect(r.linkError).toBe("links failed");
    const counts = examRunCounts({ termId: 3, manifest: null, actor: "a", totals: r.totals, linkError: r.linkError });
    expect(counts.linkError).toBe("links failed");
    expect(counts).not.toHaveProperty("error");
    const ok = await runExamImport({ text: examCsv, term: TERM, live: true, store: store(), log: () => {} });
    expect(ok.linkError).toBeNull();
    expect(
      examRunCounts({ termId: 3, manifest: null, actor: "a", totals: ok.totals, linkError: null })
    ).not.toHaveProperty("linkError");
  });
});

describe("examRunCounts", () => {
  it("puts params, fetch provenance, import totals, actor and the first error in counts", () => {
    const totals = { courses: 1, inserted: 1, updated: 0, deleted: 0, errors: 1 };
    expect(
      examRunCounts({
        termId: 3,
        manifest: { preset: "wise-2026-27", counts: { listed: 738 } },
        actor: "cli:Founder",
        totals,
        error: "X: not in the catalogue, skipped",
      })
    ).toEqual({
      params: { timetableTermId: 3, kind: "exams", preset: "wise-2026-27" },
      fetch: { listed: 738 },
      import: totals,
      actor: "cli:Founder",
      error: "X: not in the catalogue, skipped",
    });
  });
  it("without a manifest: preset and fetch are null, and no error key on success", () => {
    expect(examRunCounts({ termId: 3, manifest: null, actor: "cli:unknown", totals: null })).toEqual({
      params: { timetableTermId: 3, kind: "exams", preset: null },
      fetch: null,
      import: null,
      actor: "cli:unknown",
    });
  });
});
