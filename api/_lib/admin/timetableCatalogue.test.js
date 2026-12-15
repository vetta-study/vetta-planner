import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../cache.js", () => ({ cacheGet: vi.fn(), cacheSet: vi.fn(), cacheDel: vi.fn() }));
vi.mock("../../../db/client.js", () => {
  const cols = (prefix, names) => Object.fromEntries(names.map((n) => [n, `${prefix}.${n}`]));
  return {
    schema: {
      timetableTerms: {
        _name: "timetable_terms",
        ...cols("t", ["id", "tenantId", "label", "status", "academicYear", "catalogueSlot"]),
      },
      timetableSessions: {
        _name: "timetable_sessions",
        ...cols("s", [
          "id",
          "tenantId",
          "termId",
          "courseCode",
          "kind",
          "groupLabel",
          "weekday",
          "startMin",
          "endMin",
          "weeks",
          "room",
          "note",
          "revision",
        ]),
      },
      timetableExams: {
        _name: "timetable_exams",
        ...cols("e", [
          "id",
          "tenantId",
          "termId",
          "courseCode",
          "date",
          "startMin",
          "endMin",
          "room",
          "label",
          "revision",
        ]),
      },
      courses: {
        _name: "courses",
        ...cols("c", ["tenantId", "code", "name", "category", "tracksCodes", "ec", "quarters", "discontinued"]),
      },
    },
  };
});
vi.mock("drizzle-orm", () => ({
  and: (...a) => ({ and: a }),
  eq: (a, b) => ({ eq: [a, b] }),
  asc: (a) => ({ asc: a }),
}));

import { buildCatalogue, handleTimetableCatalogue, loadByHour } from "./timetableCatalogue.js";

// Every select records what it asked for: the column map, the table, the
// join and the where — so the tests can assert scoping without a database.
let selectQueue;
let selects;
function chain(cols, value) {
  const rec = { cols, from: null, join: null, where: null };
  selects.push(rec);
  const c = {
    from: (t) => {
      rec.from = t._name;
      return c;
    },
    innerJoin: (t, on) => {
      rec.join = { table: t._name, on };
      return c;
    },
    where: (w) => {
      rec.where = w;
      return c;
    },
    orderBy: () => c,
    limit: () => c,
    // biome-ignore lint/suspicious/noThenProperty: thenable query mock
    then: (res, rej) => Promise.resolve(value).then(res, rej),
  };
  return c;
}
const db = { select: vi.fn((cols) => chain(cols, selectQueue.shift())) };

function makeRes() {
  const res = { statusCode: null, body: null, headers: {} };
  res.status = vi.fn((c) => {
    res.statusCode = c;
    return res;
  });
  res.json = vi.fn((b) => {
    res.body = b;
    return res;
  });
  res.send = vi.fn((b) => {
    res.body = b;
    return res;
  });
  res.setHeader = vi.fn((k, v) => {
    res.headers[k.toLowerCase()] = v;
  });
  return res;
}

const ON = { timetableCatalogue: true };
const tenant = (featureFlags = ON) => ({
  id: 3,
  slug: "tum",
  rulesConfig: { timetable: { slotsPerYear: 2 } },
  featureFlags,
});
const ctx = (featureFlags) => ({ tenant: tenant(featureFlags), db, slug: "tum", user: { id: "u1" } });
const req = (query) => ({ method: "GET", query: { tenant: "tum", ...query } });

const TERM = { id: 7, label: "WiSe 2026/27", status: "draft", academicYear: 2026, catalogueSlot: 1 };
const sess = (id, code, over = {}) => ({
  id,
  termId: 7,
  courseCode: code,
  kind: "lecture",
  groupLabel: null,
  weekday: 2,
  startMin: 600,
  endMin: 690,
  weeks: null,
  room: "R1",
  note: null,
  revision: 0,
  ...over,
});
const exam = (id, code, over = {}) => ({
  id,
  termId: 7,
  courseCode: code,
  date: "2027-02-15",
  startMin: 540,
  endMin: 660,
  room: null,
  label: null,
  revision: 0,
  ...over,
});
const course = (code, over = {}) => ({
  code,
  name: `Name ${code}`,
  category: "mastermodule",
  tracksCodes: ["FLUID"],
  ec: 5,
  quarters: [1],
  discontinued: false,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  selects = [];
});

describe("timetable-catalogue: gate", () => {
  for (const flags of [{}, { timetableCatalogue: false }, { timetableCatalogue: "true" }, { timetable: true }]) {
    it(`404s before any read when featureFlags is ${JSON.stringify(flags)}`, async () => {
      const res = makeRes();
      await handleTimetableCatalogue(req({ termId: "7" }), res, ctx(flags));
      expect(res.statusCode).toBe(404);
      expect(db.select).not.toHaveBeenCalled();
    });
  }

  it("405s anything but GET", async () => {
    const res = makeRes();
    await handleTimetableCatalogue({ method: "POST", query: { termId: "7" } }, res, ctx());
    expect(res.statusCode).toBe(405);
    expect(db.select).not.toHaveBeenCalled();
  });

  for (const termId of [undefined, "", "abc", "1.5", "-1"]) {
    it(`400s termId=${JSON.stringify(termId)} without reading`, async () => {
      const res = makeRes();
      await handleTimetableCatalogue(req({ termId }), res, ctx());
      expect(res.statusCode).toBe(400);
      expect(db.select).not.toHaveBeenCalled();
    });
  }

  it("400s an unknown format", async () => {
    const res = makeRes();
    await handleTimetableCatalogue(req({ termId: "7", format: "xlsx" }), res, ctx());
    expect(res.statusCode).toBe(400);
    expect(db.select).not.toHaveBeenCalled();
  });

  it("404s a term of another tenant, after one tenant-scoped read", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handleTimetableCatalogue(req({ termId: "7" }), res, ctx());
    expect(res.statusCode).toBe(404);
    expect(selects).toHaveLength(1);
    expect(JSON.stringify(selects[0].where)).toContain(JSON.stringify({ eq: ["t.tenantId", 3] }));
    expect(JSON.stringify(selects[0].where)).toContain(JSON.stringify({ eq: ["t.id", 7] }));
  });
});

describe("timetable-catalogue: reads", () => {
  function run(query = {}) {
    selectQueue = [
      [TERM],
      [sess(1, "MW1420"), sess(2, "MW1420", { kind: "tutorial", groupLabel: "A", weekday: 3 })],
      [exam(5, "MW1420")],
      [course("MW1420"), course("MW0305", { category: "hochschulpraktika", tracksCodes: [] })],
    ];
    const res = makeRes();
    return handleTimetableCatalogue(req({ termId: "7", ...query }), res, ctx()).then(() => res);
  }

  it("scopes every read by tenant, inner-joins courses on (tenant_id, code), and uses explicit column maps", async () => {
    await run();
    expect(selects).toHaveLength(4);
    for (const s of selects) {
      // Never a bare select(): drizzle would enumerate every declared column.
      expect(s.cols && typeof s.cols === "object").toBe(true);
      expect(Object.keys(s.cols).length).toBeGreaterThan(0);
    }
    const [termQ, sessQ, examQ, courseQ] = selects;
    expect(termQ.from).toBe("timetable_terms");
    expect(sessQ.from).toBe("timetable_sessions");
    expect(examQ.from).toBe("timetable_exams");
    expect(courseQ.from).toBe("courses");
    for (const [q, p] of [
      [sessQ, "s"],
      [examQ, "e"],
    ]) {
      expect(q.join.table).toBe("courses");
      expect(JSON.stringify(q.join.on)).toContain(JSON.stringify({ eq: ["c.tenantId", `${p}.tenantId`] }));
      expect(JSON.stringify(q.join.on)).toContain(JSON.stringify({ eq: ["c.code", `${p}.courseCode`] }));
      expect(JSON.stringify(q.where)).toContain(JSON.stringify({ eq: [`${p}.tenantId`, 3] }));
      expect(JSON.stringify(q.where)).toContain(JSON.stringify({ eq: [`${p}.termId`, 7] }));
    }
    expect(courseQ.where).toEqual({ eq: ["c.tenantId", 3] });
    // The tenant comes from the verified ctx, never from the query string.
    expect(JSON.stringify(selects)).not.toContain('"tum"');
  });

  it("returns the term (drafts included), courses with sessions and exams, uncovered and load", async () => {
    const res = await run();
    expect(res.statusCode).toBe(200);
    expect(res.body.term).toEqual({ id: 7, label: "WiSe 2026/27", status: "draft", academicYear: 2026, slot: 1 });
    expect(res.body.courses).toHaveLength(1);
    expect(res.body.courses[0]).toMatchObject({
      code: "MW1420",
      name: "Name MW1420",
      category: "mastermodule",
      columns: ["FLUID"],
      ec: 5,
    });
    expect(res.body.courses[0].sessions.map((s) => s.id)).toEqual([1, 2]);
    expect(res.body.courses[0].exams.map((x) => x.id)).toEqual([5]);
    expect(res.body.uncovered).toEqual([{ code: "MW0305", name: "Name MW0305", category: "hochschulpraktika" }]);
    expect(res.body.load).toEqual([
      { weekday: 2, hour: 10, sessions: 1 },
      { weekday: 2, hour: 11, sessions: 1 },
      { weekday: 3, hour: 10, sessions: 1 },
      { weekday: 3, hour: 11, sessions: 1 },
    ]);
  });

  it("format=csv serves the importer contract as an attachment", async () => {
    const res = await run({ format: "csv" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="vetta-timetable-tum-WiSe-2026-27.csv"');
    expect(res.body).toBe(
      "module_code,kind,group,weekday,start,end,weeks,room\n" +
        "MW1420,lecture,,2,10:00,11:30,all,R1\n" +
        "MW1420,tutorial,A,3,10:00,11:30,all,R1\n"
    );
  });

  it("column= narrows courses, uncovered and load to that column", async () => {
    const res = await run({ column: "ANTRIEB" });
    expect(res.body.courses).toEqual([]);
    expect(res.body.uncovered).toEqual([]);
    expect(res.body.load).toEqual([]);
  });

  it("400s an over-long column without reading", async () => {
    const res = makeRes();
    await handleTimetableCatalogue(req({ termId: "7", column: "x".repeat(65) }), res, ctx());
    expect(res.statusCode).toBe(400);
    expect(db.select).not.toHaveBeenCalled();
  });
});

describe("buildCatalogue (pure)", () => {
  const base = { term: TERM, slotsPerYear: 2 };

  it("drops rows whose code is not in the catalogue (orphans never surface)", () => {
    const out = buildCatalogue({
      ...base,
      sessions: [sess(1, "GONE"), sess(2, "MW1420")],
      exams: [exam(3, "GONE")],
      courses: [course("MW1420")],
    });
    expect(out.courses.map((c) => c.code)).toEqual(["MW1420"]);
    expect(out.load.reduce((n, c) => n + c.sessions, 0)).toBe(2);
  });

  it("lists a course with only exams, and counts it as uncovered (no session)", () => {
    const out = buildCatalogue({ ...base, sessions: [], exams: [exam(3, "MW1420")], courses: [course("MW1420")] });
    expect(out.courses.map((c) => c.code)).toEqual(["MW1420"]);
    expect(out.courses[0].sessions).toEqual([]);
    expect(out.uncovered.map((c) => c.code)).toEqual(["MW1420"]);
  });

  it("uncovered: offered in the term's slot (catalogue slot maths), not retired, no session; sorted", () => {
    const out = buildCatalogue({
      ...base,
      sessions: [sess(1, "HAS")],
      exams: [],
      courses: [
        course("ZZ1", { quarters: [3] }), // year-2 WiSe -> slot 1 at 2 slots/year
        course("SS1", { quarters: [2] }), // summer only
        course("AA1", { quarters: [1, 2] }),
        course("OLD", { quarters: [1], discontinued: true }),
        course("HAS", { quarters: [1] }),
        course("BAD", { quarters: null }),
      ],
    });
    expect(out.uncovered.map((c) => c.code)).toEqual(["AA1", "ZZ1"]);
  });

  it("sorts courses by code and sessions by day, start, kind, group", () => {
    const out = buildCatalogue({
      ...base,
      sessions: [
        sess(1, "B", { weekday: 3 }),
        sess(2, "A", { weekday: 2, startMin: 700, endMin: 760 }),
        sess(3, "A", { weekday: 2, startMin: 600, endMin: 660, kind: "tutorial", groupLabel: "B" }),
        sess(4, "A", { weekday: 2, startMin: 600, endMin: 660, kind: "tutorial", groupLabel: "A" }),
      ],
      exams: [],
      courses: [course("B"), course("A")],
    });
    expect(out.courses.map((c) => c.code)).toEqual(["A", "B"]);
    expect(out.courses[0].sessions.map((s) => s.id)).toEqual([4, 3, 2]);
  });

  it("columns default to [] and a null category stays null", () => {
    const out = buildCatalogue({
      ...base,
      sessions: [sess(1, "X")],
      exams: [],
      courses: [course("X", { tracksCodes: null, category: null })],
    });
    expect(out.courses[0].columns).toEqual([]);
    expect(out.courses[0].category).toBeNull();
  });
});

describe("loadByHour (pure)", () => {
  it("counts a session in every clock hour it overlaps; touching an hour boundary does not count", () => {
    expect(
      loadByHour([
        { weekday: 1, startMin: 585, endMin: 675 }, // 09:45-11:15 -> 9, 10, 11
        { weekday: 1, startMin: 600, endMin: 660 }, // 10:00-11:00 -> 10
      ])
    ).toEqual([
      { weekday: 1, hour: 9, sessions: 1 },
      { weekday: 1, hour: 10, sessions: 2 },
      { weekday: 1, hour: 11, sessions: 1 },
    ]);
  });
  it("empty in, empty out", () => {
    expect(loadByHour([])).toEqual([]);
  });
});
