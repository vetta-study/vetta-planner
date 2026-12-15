import { beforeEach, describe, expect, it, vi } from "vitest";

const mockBust = vi.fn();
vi.mock("../timetableData.js", async () => {
  const actual = await vi.importActual("../timetableData.js");
  return { ...actual, bustTimetableCache: (...a) => mockBust(...a) };
});
vi.mock("../cache.js", () => ({ cacheGet: vi.fn(), cacheSet: vi.fn(), cacheDel: vi.fn() }));
vi.mock("../../../db/client.js", () => ({
  schema: {
    timetableTerms: { id: "t.id", tenantId: "t.tenantId", status: "t.status" },
    timetableSessions: {
      id: "s.id",
      tenantId: "s.tenantId",
      termId: "s.termId",
      courseCode: "s.courseCode",
      weeks: "s.weeks",
      revision: "s.revision",
    },
    timetableExams: {
      id: "e.id",
      tenantId: "e.tenantId",
      termId: "e.termId",
      courseCode: "e.courseCode",
      revision: "e.revision",
    },
    courses: { code: "c.code", tenantId: "c.tenantId" },
  },
}));
vi.mock("drizzle-orm", () => ({
  and: (...a) => ({ and: a }),
  eq: (a, b) => ({ eq: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
  sql: Object.assign((s, ...v) => ({ sql: s, v }), { raw: (s) => ({ raw: s }) }),
}));

import { schema as SCHEMA } from "../../../db/client.js";
import {
  buildCourseWrites,
  handleTimetableCourseSave,
  handleTimetableTermDelete,
  handleTimetableTermSave,
  handleTimetableTermStatus,
  handleTimetableTerms,
  saveCourseTimetable,
} from "./timetableEditor.js";

let selectQueue;
let updateQueue;
let batchCalls;
let setCalls;
let whereCalls;
let batchQueries;
function chain(value) {
  const c = {
    from: () => c,
    where: (w) => {
      whereCalls.push(w);
      return c;
    },
    limit: () => c,
    groupBy: () => c,
    set: (v) => {
      setCalls.push(v);
      return c;
    },
    values: () => c,
    returning: () => c,
    // biome-ignore lint/suspicious/noThenProperty: thenable query mock
    then: (res, rej) => Promise.resolve(value).then(res, rej),
  };
  return c;
}
const db = {
  select: vi.fn(() => chain(selectQueue.shift())),
  insert: vi.fn(() => chain([])),
  update: vi.fn(() => chain(updateQueue.length ? updateQueue.shift() : [])),
  delete: vi.fn(() => chain([])),
  // db.execute(sql`…`): the raw lock/assert statements and the archive link
  // statements (featureFlags.archiveOfferings). Tagged so a test can find them in a batch.
  execute: vi.fn((q) => Object.assign(chain([]), { rawSql: q })),
  batch: vi.fn(async (qs) => {
    batchCalls.push(qs.length);
    batchQueries.push(qs);
    return Promise.all(qs);
  }),
};
// The text of a mocked sql`` fragment, parameters shown as ?, whitespace squeezed.
const sqlText = (frag) => frag.sql.join("?").replace(/\s+/g, " ").trim();
function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = vi.fn((c) => {
    res.statusCode = c;
    return res;
  });
  res.json = vi.fn((b) => {
    res.body = b;
    return res;
  });
  return res;
}
const TENANT = { id: 3, slug: "tum", rulesConfig: { timetable: { slotsPerYear: 2 } }, featureFlags: {} };
const CTX = { tenant: TENANT, db, user: { id: "u1" } };
const TERM = {
  id: 7,
  tenantId: 3,
  lectureStart: "2026-10-12",
  lectureEnd: "2027-02-05",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "draft",
};
const ROW = {
  id: 1,
  tenantId: 3,
  termId: 7,
  courseCode: "IN2346",
  kind: "lecture",
  groupLabel: null,
  weekday: 1,
  startMin: 600,
  endMin: 720,
  weeks: null,
  room: "A",
  note: null,
  revision: 4,
};
// The catalogue lookup handleTimetableCourseSave makes before touching any row.
const COURSE = [{ code: "IN2346" }];

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  updateQueue = [];
  batchCalls = [];
  batchQueries = [];
  setCalls = [];
  whereCalls = [];
});

describe("timetable-course-save", () => {
  const body = (sessions) => ({ termId: 7, courseCode: "IN2346", sessions, exams: [] });

  it("refuses too many rows with 400 before looking up the term (main's order)", async () => {
    selectQueue = [[]]; // the term would not be found either
    const res = makeRes();
    const many = Array.from({ length: 61 }, () => ({ ...ROW, id: undefined }));
    await handleTimetableCourseSave({ method: "POST", body: body(many) }, res, CTX);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Too many rows" });
    expect(db.select).not.toHaveBeenCalled();
  });

  it("404s a term that is not this tenant's", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handleTimetableCourseSave({ method: "POST", body: body([]) }, res, CTX);
    expect(res.statusCode).toBe(404);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("an unchanged resend writes nothing and keeps id and revision", async () => {
    const { tenantId, termId, courseCode, revision, ...sent } = ROW;
    selectQueue = [[TERM], COURSE, [ROW], [], [ROW], []];
    const res = makeRes();
    await handleTimetableCourseSave({ method: "POST", body: body([sent]) }, res, CTX);
    expect(res.statusCode).toBe(200);
    expect(db.batch).not.toHaveBeenCalled();
    expect(res.body.changed).toEqual({ inserted: 0, updated: 0, deleted: 0 });
    expect(res.body.sessions[0]).toMatchObject({ id: 1, revision: 4 });
    expect(mockBust).not.toHaveBeenCalled();
  });

  it("400s an id that belongs to another course", async () => {
    selectQueue = [[TERM], COURSE, [ROW], []];
    const res = makeRes();
    await handleTimetableCourseSave({ method: "POST", body: body([{ ...ROW, id: 99 }]) }, res, CTX);
    expect(res.statusCode).toBe(400);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("writes a change in one batch and busts the cache", async () => {
    selectQueue = [[TERM], COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    const res = makeRes();
    await handleTimetableCourseSave({ method: "POST", body: body([{ ...ROW, room: "B" }]) }, res, CTX);
    expect(res.statusCode).toBe(200);
    // lock + term-dates assertion + the one update
    expect(batchCalls).toEqual([3]);
    expect(res.body.changed).toEqual({ inserted: 0, updated: 1, deleted: 0 });
    expect(mockBust).toHaveBeenCalledWith(3);
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0]).toMatchObject({ revision: 5 });
    expect(setCalls[0]).not.toHaveProperty("id");
  });

  // tenant-guard: a code outside this tenant's catalogue would otherwise land
  // as orphan timetable rows no student plan can ever reference.
  it("400s a course code that is not in this tenant's catalogue", async () => {
    selectQueue = [[TERM], []];
    const res = makeRes();
    const { id: _id, ...fresh } = ROW;
    await handleTimetableCourseSave({ method: "POST", body: body([fresh]) }, res, CTX);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "unknown course" });
    expect(db.batch).not.toHaveBeenCalled();
    expect(mockBust).not.toHaveBeenCalled();
    const lookup = JSON.stringify(whereCalls[1]);
    expect(lookup).toContain(JSON.stringify({ eq: ["c.tenantId", 3] }));
    expect(lookup).toContain(JSON.stringify({ eq: ["c.code", "IN2346"] }));
  });

  // A course dropped from the catalogue must still be clearable: an empty save
  // skips the catalogue lookup and deletes whatever rows are left.
  it("lets an empty save clear a course that left the catalogue", async () => {
    selectQueue = [[TERM], [ROW], [], [], []];
    const res = makeRes();
    await handleTimetableCourseSave({ method: "POST", body: body([]) }, res, CTX);
    expect(res.statusCode).toBe(200);
    expect(res.body.changed).toEqual({ inserted: 0, updated: 0, deleted: 1 });
  });

  it("400s a kind that mixes grouped and ungrouped sessions", async () => {
    selectQueue = [[TERM], [], []];
    const res = makeRes();
    const mk = (g) => ({ kind: "tutorial", groupLabel: g, weekday: 2, startMin: 600, endMin: 660, weeks: null });
    await handleTimetableCourseSave({ method: "POST", body: body([mk("A"), mk(null)]) }, res, CTX);
    expect(res.statusCode).toBe(400);
  });
});

describe("buildCourseWrites", () => {
  const NOW = new Date("2026-09-27T10:00:00Z");
  const BASE = { tenantId: 3, termId: 7, courseCode: "IN2346" };
  const EMPTY = { toInsert: [], toUpdate: [], toDelete: [] };

  it("returns nothing for two empty diffs", () => {
    expect(buildCourseWrites(EMPTY, EMPTY, BASE, NOW)).toEqual([]);
  });

  it("orders session writes before exam writes: inserts, updates, deletes", () => {
    const sDiff = {
      toInsert: [{ kind: "lecture", weekday: 1 }],
      toUpdate: [{ id: 5, row: { id: 5, kind: "lab", weekday: 2 }, revision: 3 }],
      toDelete: [6],
    };
    const eDiff = {
      toInsert: [{ date: "2027-02-10" }],
      toUpdate: [{ id: 8, row: { id: 8, date: "2027-02-11" }, revision: 1 }],
      toDelete: [9],
    };
    expect(buildCourseWrites(sDiff, eDiff, BASE, NOW)).toEqual([
      { table: "sessions", op: "insert", values: { ...BASE, kind: "lecture", weekday: 1 } },
      { table: "sessions", op: "update", id: 5, set: { kind: "lab", weekday: 2, revision: 3, updatedAt: NOW } },
      { table: "sessions", op: "delete", id: 6 },
      { table: "exams", op: "insert", values: { ...BASE, date: "2027-02-10" } },
      { table: "exams", op: "update", id: 8, set: { date: "2027-02-11", revision: 1, updatedAt: NOW } },
      { table: "exams", op: "delete", id: 9 },
    ]);
  });

  it("never lets a row's own id reach an insert's values or an update's set", () => {
    const sDiff = { toInsert: [{ id: 42, kind: "lecture" }], toUpdate: [], toDelete: [] };
    const eDiff = {
      toInsert: [],
      toUpdate: [{ id: 8, row: { id: 99, date: "2027-02-11" }, revision: 2 }],
      toDelete: [],
    };
    const [ins, upd] = buildCourseWrites(sDiff, eDiff, BASE, NOW);
    expect(ins.values).not.toHaveProperty("id");
    expect(upd.set).not.toHaveProperty("id");
    expect(upd.id).toBe(8);
  });
});

describe("timetable-term-save", () => {
  const VALID_BODY = {
    label: "X",
    academicYear: 2026,
    catalogueSlot: 1,
    lectureStart: "2026-10-12",
    lectureEnd: "2027-02-05",
    holidays: [],
    timezone: "Europe/Berlin",
  };
  const dupError = () => Object.assign(new Error("Failed query"), { cause: { code: "23505" } });

  it("400s a slot outside the tenant's slotsPerYear", async () => {
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: { ...VALID_BODY, catalogueSlot: 3 } }, res, CTX);
    expect(res.statusCode).toBe(400);
  });

  // drizzle-orm 0.45's neon-http driver wraps the real Postgres error in a
  // DrizzleQueryError with no `.code` of its own — the constraint violation
  // lives on `.cause.code`/`.cause.message`. Checking `err.code`/`err.message`
  // directly (the un-wrapped `pg`-driver shape) never matched this, so the
  // 409 branch was dead code until this fix.
  it("409s an insert that collides on (year, slot) via the wrapped driver error", async () => {
    db.insert.mockImplementationOnce(() => chain(Promise.reject(dupError())));
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: VALID_BODY }, res, CTX);
    expect(res.statusCode).toBe(409);
  });

  it("409s an update that collides on (year, slot) via the wrapped driver error", async () => {
    selectQueue = [[TERM]];
    db.update.mockImplementationOnce(() => chain(Promise.reject(dupError())));
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: { ...VALID_BODY, id: 7 } }, res, CTX);
    expect(res.statusCode).toBe(409);
  });

  const SAVED = { ...TERM, label: "X", academicYear: 2026, catalogueSlot: 1 };

  it("400s a date change that would strand weeks, naming the courses", async () => {
    // 2026-10-12 .. 2026-10-25 is two lecture weeks.
    selectQueue = [
      [SAVED],
      [
        { courseCode: "MW1234", weeks: [1, 5] },
        { courseCode: "IN2346", weeks: [3] },
        { courseCode: "IN2346", weeks: [4] },
        { courseCode: "ALLWK", weeks: null },
        { courseCode: "EARLY", weeks: [1, 2] },
      ],
    ];
    const res = makeRes();
    await handleTimetableTermSave(
      { method: "POST", body: { ...VALID_BODY, id: 7, lectureEnd: "2026-10-25" } },
      res,
      CTX
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe("Shortening the term strands weeks on: IN2346, MW1234 — edit those courses first");
    expect(db.update).not.toHaveBeenCalled();
  });

  it("a published term's date change bumps every session and exam revision in the same batch", async () => {
    const published = { ...SAVED, status: "published" };
    selectQueue = [[published], [{ courseCode: "IN2346", weeks: [1, 2] }]];
    updateQueue = [[{ ...published, lectureEnd: "2027-02-12" }], [], []];
    const res = makeRes();
    await handleTimetableTermSave(
      { method: "POST", body: { ...VALID_BODY, id: 7, lectureEnd: "2027-02-12" } },
      res,
      CTX
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.term.lectureEnd).toBe("2027-02-12");
    expect(batchCalls).toEqual([4]);
    const bumps = setCalls.filter((s) => "revision" in s);
    expect(bumps).toHaveLength(2);
    for (const b of bumps) expect(b.updatedAt).toBeInstanceOf(Date);
    // Both bumps are scoped to this tenant and this term.
    expect(whereCalls).toContainEqual({ and: [{ eq: ["s.tenantId", 3] }, { eq: ["s.termId", 7] }] });
    expect(whereCalls).toContainEqual({ and: [{ eq: ["e.tenantId", 3] }, { eq: ["e.termId", 7] }] });
    expect(mockBust).toHaveBeenCalledWith(3);
  });

  it("a published term's holiday change bumps revisions too", async () => {
    const published = { ...SAVED, status: "published" };
    selectQueue = [[published]];
    updateQueue = [[published], [], []];
    const holidays = [{ from: "2026-12-21", to: "2027-01-06" }];
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: { ...VALID_BODY, id: 7, holidays } }, res, CTX);
    expect(res.statusCode).toBe(200);
    expect(batchCalls).toEqual([4]);
  });

  it("a draft term's date change does not bump revisions", async () => {
    selectQueue = [[SAVED], []];
    updateQueue = [[{ ...SAVED, lectureEnd: "2027-02-12" }]];
    const res = makeRes();
    await handleTimetableTermSave(
      { method: "POST", body: { ...VALID_BODY, id: 7, lectureEnd: "2027-02-12" } },
      res,
      CTX
    );
    expect(res.statusCode).toBe(200);
    // Lock + guarded update only: no revision bumps for a draft.
    expect(batchCalls).toEqual([2]);
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(setCalls.filter((s) => "revision" in s)).toEqual([]);
  });

  it("a published term saved with unchanged dates and holidays does not bump", async () => {
    const published = { ...SAVED, status: "published" };
    selectQueue = [[published]];
    updateQueue = [[published]];
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: { ...VALID_BODY, id: 7, label: "Renamed" } }, res, CTX);
    expect(res.statusCode).toBe(200);
    expect(db.batch).not.toHaveBeenCalled();
  });
});

// T0b: the stranded-weeks check used to be a read followed by a write, so a
// course save landing between them stranded weeks on a term that had just been
// shortened. Both writers now take the term's row lock first, and the shortening
// UPDATE re-checks inside the same transaction.
describe("stranded-weeks race (T0b)", () => {
  const LOCK_TEXT = "SELECT id FROM timetable_terms WHERE id = ? AND tenant_id = ? FOR UPDATE";
  const TERM_BODY = {
    label: "X",
    academicYear: 2026,
    catalogueSlot: 1,
    lectureStart: "2026-10-12",
    lectureEnd: "2026-10-25",
    holidays: [],
    timezone: "Europe/Berlin",
  };
  const SAVED = { ...TERM, label: "X", academicYear: 2026, catalogueSlot: 1 };
  const shorten = () => ({ method: "POST", body: { ...TERM_BODY, id: 7 } });
  // Two lecture weeks from the body above: the guard's week count is 2.
  const guardFragment = () => {
    const w = whereCalls.find((x) => x.and?.some((c) => c.sql));
    return w?.and.find((c) => c.sql);
  };

  it("the term writer's batch starts with SELECT … FOR UPDATE on this tenant's term", async () => {
    selectQueue = [[SAVED], []];
    updateQueue = [[{ ...SAVED, lectureEnd: "2026-10-25" }]];
    const res = makeRes();
    await handleTimetableTermSave(shorten(), res, CTX);
    expect(res.statusCode).toBe(200);
    const [first, second] = batchQueries[0];
    expect(sqlText(first.rawSql)).toBe(LOCK_TEXT);
    expect(first.rawSql.v).toEqual([7, 3]);
    expect(second).not.toBe(first);
  });

  it("the shortening UPDATE carries NOT EXISTS (… weeks > new count), scoped to tenant and term", async () => {
    selectQueue = [[SAVED], []];
    updateQueue = [[{ ...SAVED, lectureEnd: "2026-10-25" }]];
    await handleTimetableTermSave(shorten(), makeRes(), CTX);
    const guard = guardFragment();
    expect(sqlText(guard)).toMatch(/^NOT EXISTS \(SELECT 1 FROM timetable_sessions .*unnest\(.*weeks\).* > \?/);
    expect(sqlText(guard)).toContain("tenant_id = ?");
    expect(sqlText(guard)).toContain("term_id = ?");
    expect(guard.v).toEqual(expect.arrayContaining([3, 7, 2]));
    // The same WHERE still pins the term's own id and tenant.
    const where = whereCalls.find((x) => x.and?.includes(guard));
    expect(where.and).toContainEqual({ eq: ["t.id", 7] });
    expect(where.and).toContainEqual({ eq: ["t.tenantId", 3] });
  });

  it("a published term's batch is lock, update, then both revision bumps", async () => {
    const published = { ...SAVED, status: "published" };
    selectQueue = [[published], []];
    updateQueue = [[{ ...published, lectureEnd: "2026-10-25" }], [], []];
    await handleTimetableTermSave(shorten(), makeRes(), CTX);
    const qs = batchQueries[0];
    expect(qs).toHaveLength(4);
    expect(qs[0].rawSql).toBeDefined();
    expect(qs.slice(1).every((q) => q.rawSql === undefined)).toBe(true);
  });

  it("0 rows from the guarded UPDATE: 409 naming the re-read stranded courses, nothing cached as saved", async () => {
    // pre-check (reads) sees no stranded week; a course save then commits weeks=[3];
    // the UPDATE matches nothing; the term is re-read, then the stranded list.
    selectQueue = [[SAVED], [], [SAVED], [{ courseCode: "IN2346", weeks: [3] }]];
    updateQueue = [[]];
    const res = makeRes();
    await handleTimetableTermSave(shorten(), res, CTX);
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toBe("Shortening the term strands weeks on: IN2346 — edit those courses first");
    expect(mockBust).not.toHaveBeenCalled();
  });

  it("0 rows because the term vanished: 404, not a stranded-weeks message", async () => {
    selectQueue = [[SAVED], [], []];
    updateQueue = [[]];
    const res = makeRes();
    await handleTimetableTermSave(shorten(), res, CTX);
    expect(res.statusCode).toBe(404);
  });

  it("0 rows with nothing stranded: a generic 409 asking to reload", async () => {
    selectQueue = [[SAVED], [], [SAVED], []];
    updateQueue = [[]];
    const res = makeRes();
    await handleTimetableTermSave(shorten(), res, CTX);
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/changed/i);
  });

  it("a label-only save stays a single unguarded UPDATE", async () => {
    selectQueue = [[SAVED]];
    updateQueue = [[SAVED]];
    const res = makeRes();
    await handleTimetableTermSave(
      { method: "POST", body: { ...TERM_BODY, id: 7, lectureEnd: "2027-02-05", label: "Renamed" } },
      res,
      CTX
    );
    expect(res.statusCode).toBe(200);
    expect(db.batch).not.toHaveBeenCalled();
    expect(guardFragment()).toBeUndefined();
  });

  it("the course writer's batch starts with the same lock, before its writes", async () => {
    selectQueue = [[TERM], COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    const res = makeRes();
    await handleTimetableCourseSave(
      {
        method: "POST",
        body: { termId: 7, courseCode: "IN2346", sessions: [{ ...ROW, room: "B" }], exams: [] },
      },
      res,
      CTX
    );
    expect(res.statusCode).toBe(200);
    const qs = batchQueries[0];
    expect(sqlText(qs[0].rawSql)).toBe(LOCK_TEXT);
    expect(qs[0].rawSql.v).toEqual([7, 3]);
    // Then the dates it validated against, re-read under the lock.
    expect(sqlText(qs[1].rawSql)).toBe(
      "SELECT 1 / count(*)::int AS term_unchanged FROM timetable_terms WHERE id = ? AND tenant_id = ? AND lecture_start = ?::date AND lecture_end = ?::date"
    );
    expect(qs[1].rawSql.v).toEqual([7, 3, TERM.lectureStart, TERM.lectureEnd]);
    expect(qs).toHaveLength(3);
  });

  it("a term shortened between the course save's read and its batch: 409, nothing busted", async () => {
    selectQueue = [[TERM], COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    db.batch.mockImplementationOnce(async () => {
      throw Object.assign(new Error("division by zero"), { code: "22012" });
    });
    const res = makeRes();
    await handleTimetableCourseSave(
      { method: "POST", body: { termId: 7, courseCode: "IN2346", sessions: [{ ...ROW, room: "B" }], exams: [] } },
      res,
      CTX
    );
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/changed/i);
    expect(mockBust).not.toHaveBeenCalled();
  });

  it("any other batch failure still throws", async () => {
    selectQueue = [[TERM], COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    db.batch.mockImplementationOnce(async () => {
      throw new Error("connection reset");
    });
    await expect(
      handleTimetableCourseSave(
        { method: "POST", body: { termId: 7, courseCode: "IN2346", sessions: [{ ...ROW, room: "B" }], exams: [] } },
        makeRes(),
        CTX
      )
    ).rejects.toThrow("connection reset");
  });

  it("a course save with nothing to write takes no lock and opens no batch", async () => {
    const { tenantId, termId, courseCode, revision, ...sent } = ROW;
    selectQueue = [[TERM], COURSE, [ROW], [], [ROW], []];
    await handleTimetableCourseSave(
      {
        method: "POST",
        body: { termId: 7, courseCode: "IN2346", sessions: [sent], exams: [] },
      },
      makeRes(),
      CTX
    );
    expect(db.execute).not.toHaveBeenCalled();
    expect(db.batch).not.toHaveBeenCalled();
  });
});

describe("timetable-term-status", () => {
  it("publishes a term and busts the cache", async () => {
    selectQueue = [[TERM]];
    updateQueue = [[{ ...TERM, status: "published" }]];
    const res = makeRes();
    await handleTimetableTermStatus({ method: "POST", body: { id: 7, status: "published" } }, res, CTX);
    expect(res.statusCode).toBe(200);
    expect(mockBust).toHaveBeenCalledWith(3);
  });

  it("404s a term that is not this tenant's", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handleTimetableTermStatus({ method: "POST", body: { id: 999, status: "published" } }, res, CTX);
    expect(res.statusCode).toBe(404);
    expect(mockBust).not.toHaveBeenCalled();
  });
});

describe("timetable-term-delete", () => {
  it("409s a published term and does not delete it", async () => {
    selectQueue = [[{ ...TERM, status: "published" }]];
    const res = makeRes();
    await handleTimetableTermDelete({ method: "POST", body: { id: 7 } }, res, CTX);
    expect(res.statusCode).toBe(409);
    expect(db.delete).not.toHaveBeenCalled();
    expect(mockBust).not.toHaveBeenCalled();
  });

  it("deletes a draft term and busts the cache", async () => {
    selectQueue = [[TERM]];
    const res = makeRes();
    await handleTimetableTermDelete({ method: "POST", body: { id: 7 } }, res, CTX);
    expect(res.statusCode).toBe(200);
    expect(db.delete).toHaveBeenCalled();
    expect(mockBust).toHaveBeenCalledWith(3);
  });
});

// The writer the admin editor and the integrations apply share (integrations
// I1, amendment 1): same validation, same lock + term-date check, same bust.
describe("saveCourseTimetable", () => {
  it("returns the editor's refusals as { status, error } instead of answering", async () => {
    expect(await saveCourseTimetable(db, 3, TERM, "IN2346", [{ ...ROW, weekday: 9 }], [])).toEqual({
      status: 400,
      error: "Row 1: Day must be Monday to Saturday",
    });
    selectQueue = [[]]; // catalogue lookup: no such course
    expect(await saveCourseTimetable(db, 3, TERM, "XX0000", [{ ...ROW, id: undefined }], [])).toEqual({
      status: 400,
      error: "unknown course",
    });
    expect(db.batch).not.toHaveBeenCalled();
  });

  // The per-course cap lives in the shared writer, so a connector apply is
  // refused exactly like the admin editor (and records an item error).
  it("refuses more than 60 sessions or exams per course before any read", async () => {
    const many = Array.from({ length: 61 }, (_, i) => ({ ...ROW, id: undefined, startMin: 480 + i, endMin: 900 }));
    expect(await saveCourseTimetable(db, 3, TERM, "IN2346", many, [])).toEqual({
      status: 400,
      error: "Too many rows",
    });
    expect(db.select).not.toHaveBeenCalled();
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("writes under the term lock and the date re-check, then busts the cache", async () => {
    selectQueue = [COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    const out = await saveCourseTimetable(db, 3, TERM, "IN2346", [{ ...ROW, room: "B" }], []);
    expect(out.changed).toEqual({ inserted: 0, updated: 1, deleted: 0 });
    expect(out.sessions[0].room).toBe("B");
    const [lock, check] = batchQueries[0];
    expect(sqlText(lock.rawSql)).toMatch(/FOR UPDATE$/);
    expect(sqlText(check.rawSql)).toMatch(/^SELECT 1 \/ count\(\*\)::int/);
    expect(mockBust).toHaveBeenCalledWith(3);
  });
});

// ── Archive links (docs/plans/2026-10-04-course-archive-spec.md §6 A3) ───────
// With featureFlags.archiveOfferings off the writes are exactly today's; on,
// the link statements ride in the same batch, after the row writes.
describe("archive timetable links (archiveOfferings)", () => {
  const ON = { ...CTX, tenant: { ...TENANT, featureFlags: { archiveOfferings: true } } };
  const OFF = { ...CTX, tenant: { ...TENANT, featureFlags: { archiveOfferings: false } } };
  const VALID_BODY = {
    label: "WiSe 2026/27",
    academicYear: 2026,
    catalogueSlot: 1,
    lectureStart: "2026-10-12",
    lectureEnd: "2027-02-05",
    holidays: [],
    timezone: "Europe/Berlin",
  };
  // Flattens a mocked sql`` object (and nested fragments) into text + values.
  function flatten(q, out = { text: "", values: [] }) {
    if (q && Array.isArray(q.sql)) {
      q.sql.forEach((part, i) => {
        out.text += part;
        if (i < q.v.length) {
          const v = q.v[i];
          if (v && (Array.isArray(v.sql) || v.raw !== undefined)) flatten(v, out);
          else {
            out.text += "?";
            out.values.push(v);
          }
        }
      });
    } else if (q && q.raw !== undefined) out.text += q.raw;
    return out;
  }
  // The archive link statements only: the term lock and the course writer's
  // term-dates assertion (also raw db.execute) are filtered out.
  const linkSql = () =>
    db.execute.mock.calls.map(([q]) => flatten(q)).filter((s) => !/FOR UPDATE|term_unchanged/.test(s.text));

  const created = () => db.insert.mockImplementationOnce(() => chain([{ ...TERM, ...VALID_BODY }]));

  it("term create, flag off: the plain insert, no batch, no link statement", async () => {
    created();
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: VALID_BODY }, res, OFF);
    expect(res.statusCode).toBe(200);
    expect(db.batch).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("term create, flag on: insert + 9 link statements in one batch, the term found by (year, slot)", async () => {
    created();
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: VALID_BODY }, res, ON);
    expect(res.statusCode).toBe(200);
    expect(batchCalls).toEqual([10]);
    const [academic, , termLink, offerings, sessions, exams] = linkSql();
    expect(academic.text).toMatch(/insert into academic_terms/);
    expect(academic.text).toMatch(/tt\.academic_year = \? and tt\.catalogue_slot = \?/);
    expect(academic.values).toEqual(expect.arrayContaining([3, 2026, 1]));
    expect(termLink.text).toMatch(/update timetable_terms tt set academic_term_id = at\.id/);
    expect(offerings.text).toMatch(/insert into course_offerings/);
    expect(sessions.text).toMatch(/update timetable_sessions x set offering_id = target\.offering_id/);
    expect(exams.text).toMatch(/update timetable_exams x set offering_id = target\.offering_id/);
  });

  it("term update, flag on: the lock, the update and the link statements share one batch, by term id", async () => {
    selectQueue = [[{ ...TERM, label: "X", academicYear: 2026, catalogueSlot: 1 }]];
    updateQueue = [[{ ...TERM, label: "WiSe 2026/27", academicYear: 2026, catalogueSlot: 1 }]];
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: { ...VALID_BODY, id: 7 } }, res, ON);
    expect(res.statusCode).toBe(200);
    expect(res.body.term.label).toBe("WiSe 2026/27");
    expect(batchCalls).toEqual([11]);
    expect(linkSql()[0].text).toMatch(/tt\.id = \?/);
    expect(linkSql()[0].values).toEqual(expect.arrayContaining([3, 7]));
  });

  it("term update, flag off: a draft save stays a single update (no batch)", async () => {
    selectQueue = [[{ ...TERM, label: "X", academicYear: 2026, catalogueSlot: 1 }]];
    updateQueue = [[{ ...TERM, label: "WiSe 2026/27" }]];
    const res = makeRes();
    await handleTimetableTermSave({ method: "POST", body: { ...VALID_BODY, id: 7 } }, res, OFF);
    expect(res.statusCode).toBe(200);
    expect(db.batch).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("course save, flag on: lock, date check, the row writes, then the links for this course only", async () => {
    selectQueue = [[TERM], COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    const res = makeRes();
    await handleTimetableCourseSave(
      { method: "POST", body: { termId: 7, courseCode: "IN2346", sessions: [{ ...ROW, room: "B" }], exams: [] } },
      res,
      ON
    );
    expect(res.statusCode).toBe(200);
    expect(batchCalls).toEqual([12]);
    const links = linkSql();
    expect(links).toHaveLength(9);
    // Lock and date check open the batch; the link statements close it.
    expect(sqlText(batchQueries[0][0].rawSql)).toMatch(/FOR UPDATE/);
    expect(batchQueries[0].slice(3).every((q) => q.rawSql !== undefined)).toBe(true);
    for (const l of links.slice(3)) expect(l.values).toEqual(expect.arrayContaining([3, "IN2346"]));
    expect(links[3].values).toContain(7);
  });

  // Merge of #255 with #215: the shared writer the integrations apply/accept
  // use appends the same link statements when given the tenant row.
  it("saveCourseTimetable with opts.tenant (flag on) appends the links; without it, the row writes only", async () => {
    selectQueue = [COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    await saveCourseTimetable(db, 3, TERM, "IN2346", [{ ...ROW, room: "B" }], [], { tenant: ON.tenant });
    expect(batchCalls).toEqual([12]);
    expect(linkSql()).toHaveLength(9);
  });

  it("saveCourseTimetable without opts.tenant: the batch is the lock, the date check and the row writes", async () => {
    selectQueue = [COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    await saveCourseTimetable(db, 3, TERM, "IN2346", [{ ...ROW, room: "B" }], []);
    expect(batchCalls).toEqual([3]);
    expect(linkSql()).toEqual([]);
  });

  // Review finding 2 (PR #215): deleting a draft term deletes its rows (FK
  // cascade), so its timetable offerings must be demoted in the same batch.
  it("term delete, flag on: the delete, then the link statements (demotion) in one batch", async () => {
    selectQueue = [[TERM]];
    const res = makeRes();
    await handleTimetableTermDelete({ method: "POST", body: { id: 7 } }, res, ON);
    expect(res.statusCode).toBe(200);
    expect(batchCalls).toEqual([10]);
    expect(batchQueries[0][0].rawSql).toBeUndefined(); // the term delete comes first
    const links = linkSql();
    expect(links).toHaveLength(9);
    expect(links.at(-2).text).toMatch(/^\s*update course_offerings o\s+set status = 'planned'/);
    expect(links.at(-1).text).toMatch(/^\s*delete from course_offerings o/);
  });

  it("term delete, flag off: the plain delete, no batch, no link statement", async () => {
    selectQueue = [[TERM]];
    const res = makeRes();
    await handleTimetableTermDelete({ method: "POST", body: { id: 7 } }, res, OFF);
    expect(res.statusCode).toBe(200);
    expect(db.delete).toHaveBeenCalledTimes(1);
    expect(db.batch).not.toHaveBeenCalled();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("course save, flag off: the batch holds the lock, the date check and the row writes only", async () => {
    selectQueue = [[TERM], COURSE, [ROW], [], [{ ...ROW, room: "B", revision: 5 }], []];
    const res = makeRes();
    await handleTimetableCourseSave(
      { method: "POST", body: { termId: 7, courseCode: "IN2346", sessions: [{ ...ROW, room: "B" }], exams: [] } },
      res,
      OFF
    );
    expect(batchCalls).toEqual([3]);
    expect(linkSql()).toEqual([]);
  });
});

// ── Timetable side of archive A3 (timetable-next spec §6.5, T5) ──────────────
// T5 only reads: the editor's `offered` marker, and "Back to draft" hides the
// timetable only — never the academic term that offerings and demand use.
describe("T5 — offered marker and Back to draft (archiveOfferings)", () => {
  const ON = { ...CTX, tenant: { ...TENANT, featureFlags: { archiveOfferings: true } } };
  const OFF = { ...CTX, tenant: { ...TENANT, featureFlags: { archiveOfferings: false } } };
  const LISTED = { ...TERM, label: "WiSe 2026/27", academicYear: 2026, catalogueSlot: 1 };

  it("term list, flag off: today's response exactly — no `offerings` key, no raw read", async () => {
    selectQueue = [[LISTED], [{ termId: 7, n: 2 }]];
    const res = makeRes();
    await handleTimetableTerms({ method: "GET" }, res, OFF);
    expect(res.statusCode).toBe(200);
    expect(db.execute).not.toHaveBeenCalled();
    expect(res.body.terms).toHaveLength(1);
    expect(Object.keys(res.body.terms[0]).sort()).toEqual(
      [
        "academicYear",
        "catalogueSlot",
        "courseCount",
        "holidays",
        "id",
        "label",
        "lectureEnd",
        "lectureStart",
        "status",
        "timezone",
      ].sort()
    );
  });

  it("term list, flag on: each term carries its offerings (one tenant-scoped raw read)", async () => {
    selectQueue = [[LISTED], [{ termId: 7, n: 2 }]];
    db.execute.mockImplementationOnce(async () => ({
      rows: [
        { term_id: 7, academic_term_id: 40, code: "IN2346", status: "confirmed" },
        { term_id: 7, academic_term_id: 40, code: "IN0001", status: "cancelled" },
      ],
    }));
    const res = makeRes();
    await handleTimetableTerms({ method: "GET" }, res, ON);
    expect(res.statusCode).toBe(200);
    expect(db.execute).toHaveBeenCalledTimes(1);
    expect(res.body.terms[0].offerings).toEqual({ IN2346: "confirmed", IN0001: "cancelled" });
    expect(res.body.terms[0].courseCount).toBe(2);
  });

  // "Back to draft" = timetable-term-status with status "draft" (TermBar).
  for (const [name, ctx] of [
    ["flag on", ON],
    ["flag off", OFF],
  ]) {
    it(`Back to draft, ${name}: one UPDATE of timetable_terms, nothing else is written`, async () => {
      selectQueue = [[{ ...TERM, status: "published" }]];
      updateQueue = [[{ ...TERM, status: "draft" }]];
      const res = makeRes();
      await handleTimetableTermStatus({ method: "POST", body: { id: 7, status: "draft" } }, res, ctx);
      expect(res.statusCode).toBe(200);
      expect(res.body.term.status).toBe("draft");
      // the only write: timetable_terms, scoped to (id, tenant)
      expect(db.update).toHaveBeenCalledTimes(1);
      expect(db.update.mock.calls[0][0]).toBe(SCHEMA.timetableTerms);
      expect(setCalls).toEqual([expect.objectContaining({ status: "draft", publishedAt: null })]);
      expect(Object.keys(setCalls[0]).sort()).toEqual(["publishedAt", "status", "updatedAt"]);
      expect(JSON.stringify(whereCalls.at(-1))).toBe(
        JSON.stringify({ and: [{ eq: ["t.id", 7] }, { eq: ["t.tenantId", 3] }] })
      );
      // academic_terms / course_offerings are only reachable through raw SQL
      // (undeclared tables) or the link writers' batch: neither runs.
      expect(db.execute).not.toHaveBeenCalled();
      expect(db.batch).not.toHaveBeenCalled();
      expect(db.insert).not.toHaveBeenCalled();
      expect(db.delete).not.toHaveBeenCalled();
    });
  }

  // A3 (PR #215 finding 2) appends the link statements to the delete so the
  // offerings it leaves without rows are demoted; the academic term itself —
  // which offerings and demand's term labels use — is never deleted.
  it("deleting a draft term deletes only its timetable_terms row (sessions go by FK; the academic term stays)", async () => {
    selectQueue = [[TERM]];
    const res = makeRes();
    await handleTimetableTermDelete({ method: "POST", body: { id: 7 } }, res, ON);
    expect(res.statusCode).toBe(200);
    expect(db.delete).toHaveBeenCalledTimes(1);
    expect(db.delete.mock.calls[0][0]).toBe(SCHEMA.timetableTerms);
    expect(db.batch).toHaveBeenCalledTimes(1);
    const raw = JSON.stringify(db.execute.mock.calls);
    expect(raw).not.toMatch(/delete from academic_terms/i);
    expect(raw).not.toMatch(/update academic_terms/i);
  });
});
