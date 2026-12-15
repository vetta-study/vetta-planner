// End-to-end proof of the integration core with the fixture connector
// (docs/integrations/03-spec.md §I1.9, §I1.11): runner → page → adapters →
// saveCourseTimetable → external_ids, against an in-memory db
// (tests/helpers/memoryDb.js). Two tenants hold the same codes and rows so
// every scenario also proves the other tenant is never touched.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", async () => {
  const { drizzleOps } = await import("../../../tests/helpers/memoryDb.js");
  return drizzleOps(await vi.importActual("drizzle-orm"));
});
vi.mock("../../../db/client.js", async () => ({
  schema: await vi.importActual("../../../db/schema.js"),
  getDb: () => {
    throw new Error("no real db in tests");
  },
}));
vi.mock("../cache.js", () => ({ cacheGet: vi.fn(async () => null), cacheSet: vi.fn(), cacheDel: vi.fn() }));
// Pass-through spy: the real writer runs, and a test can read the opts it got.
vi.mock("../admin/timetableEditor.js", async () => {
  const actual = await vi.importActual("../admin/timetableEditor.js");
  return { ...actual, saveCourseTimetable: vi.fn(actual.saveCourseTimetable) };
});

import { randomBytes } from "node:crypto";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../db/schema.js";
import { makeMemoryDb } from "../../../tests/helpers/memoryDb.js";
import { saveCourseTimetable } from "../admin/timetableEditor.js";
import { cacheDel } from "../cache.js";
import { connectionAad, seal } from "../secretBox.js";
import { acceptPreview } from "./apply.js";
import { clearOldPreviews, tick } from "./cron.js";
import { checkRoom } from "./entities/room.js";
import fixture from "./providers/fixture.js";
import { runSlice } from "./runner.js";
import { SafeHttpError } from "./safeHttp.js";
import { acquireLease, createRun, RunConflictError, readSecret } from "./store.js";

const TERM = { year: 2026, slot: 1 };
const session = (n, over = {}) => ({
  externalId: `950|A|lecture|${n}`,
  term: TERM,
  courseCode: "mw1420",
  kind: "lecture",
  groupLabel: "A",
  weekday: n === 1 ? 1 : 3,
  startMin: 600,
  endMin: 690,
  weeks: null,
  room: "MW 0001",
  ...over,
});
const EXAM = {
  externalId: "EX1",
  term: TERM,
  courseCode: "MW1420",
  date: "2027-02-15",
  startMin: 480,
  endMin: 600,
  room: "MW 2001",
  label: "Klausur",
};
const ROOM = { externalId: "5606.EG.011", code: "5606.EG.011", name: "Hörsaal 1", lat: 48.26, lng: 11.67, seats: 120 };
const COURSES = [
  { externalId: "M-1", code: "MW1420", name: "A different name" },
  { externalId: "M-2", code: "MW9999", name: "Brand new module" },
];
const records = (over = {}) => ({
  course: COURSES,
  room: [ROOM],
  session: [session(1), session(2)],
  exam: [EXAM],
  ...over,
});

let clock;
let db;
const T1 = {
  id: 1,
  slug: "tum-sandbox",
  featureFlags: { integrations: true },
  rulesConfig: { timetable: { slotsPerYear: 2 } },
};
const T2 = {
  id: 2,
  slug: "other",
  featureFlags: { integrations: true },
  rulesConfig: { timetable: { slotsPerYear: 2 } },
};

function seed() {
  db.seed("tenants", [
    { ...T1, name: "Sandbox", branding: {}, displayConfig: {} },
    { ...T2, name: "Other", branding: {}, displayConfig: {} },
  ]);
  for (const t of [T1, T2]) {
    db.seed("courses", [
      { tenantId: t.id, code: "MW1420", name: "Fluid Mechanics", ec: 5, discontinued: false, i18n: {} },
    ]);
    db.seed("timetable_terms", [
      {
        id: t.id * 10,
        tenantId: t.id,
        label: "WiSe 2026/27",
        academicYear: 2026,
        catalogueSlot: 1,
        lectureStart: "2026-10-12",
        lectureEnd: "2027-02-05",
        holidays: [],
        timezone: "Europe/Berlin",
        status: "draft",
      },
    ]);
  }
  // Tenant 2 already has rows for the same course and term: they must never change.
  db.seed("timetable_sessions", [
    {
      tenantId: 2,
      termId: 20,
      courseCode: "MW1420",
      kind: "lecture",
      groupLabel: "A",
      weekday: 1,
      startMin: 600,
      endMin: 690,
      room: "OTHER",
    },
  ]);
}

function connection(tenantId, over = {}) {
  db.seed("integration_connections", [
    {
      tenantId,
      provider: "fixture",
      slug: "fx",
      label: "Fixture",
      status: "dry_run",
      config: { pageSize: 50, records: records() },
      secretCiphertext: null,
      secretKeyVersion: null,
      schedule: "manual",
      nextRunAt: null,
      leaseUntil: null,
      consecutiveFailures: 0,
      ...over,
    },
  ]);
  return db.tables.integration_connections.at(-1);
}

const setRecords = (conn, recs) => {
  conn.config = { ...conn.config, records: recs };
};

async function runToEnd(tenant, conn, { dryRun, budgetMs = 50_000, entities } = {}) {
  const run = await createRun(db, {
    tenantId: tenant.id,
    connectionId: conn.id,
    trigger: "admin",
    actor: "u1",
    dryRun,
    entities: entities || ["course", "room", "session", "exam"],
  });
  let r;
  for (let i = 0; i < 100; i++) {
    r = await runSlice(db, { tenant, runId: run.id, budgetMs, now: () => clock });
    if (!["queued", "running", "paused"].includes(r.run.status)) return r.run;
  }
  throw new Error("run did not finish");
}

const t1Sessions = () => db.tables.timetable_sessions.filter((s) => s.tenantId === 1).sort((a, b) => a.id - b.id);
const t2Snapshot = () =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(db.tables).map(([k, rows]) => [k, rows.filter((r) => r.tenantId === 2 && k !== "tenants")])
    )
  );

beforeEach(() => {
  clock = Date.parse("2026-10-19T10:00:00Z");
  db = makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable, now: () => clock });
  seed();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("dry run", () => {
  it("previews every change and writes nothing but its own run row", async () => {
    const conn = connection(1);
    const before = t2Snapshot();
    const run = await runToEnd(T1, conn, { dryRun: true });
    expect(run.status).toBe("succeeded");
    expect(t1Sessions()).toHaveLength(0);
    expect(db.tables.campus_rooms).toHaveLength(0);
    expect(db.tables.external_ids).toHaveLength(0);
    const actions = run.preview.items.map((p) => `${p.entity}:${p.action}`).sort();
    expect(actions).toEqual([
      "course:conflict",
      "course:propose",
      "exam:create",
      "room:create",
      "session:create",
      "session:create",
    ]);
    expect(run.counts.session).toMatchObject({ fetched: 2, normalised: 2, created: 2 });
    expect(t2Snapshot()).toBe(before);
  });
});

describe("applying run", () => {
  it("writes exactly the previewed creates, never a course, and a second run is all unchanged", async () => {
    const conn = connection(1, { status: "active" });
    const before = t2Snapshot();
    const dry = await runToEnd(T1, conn, { dryRun: true });
    const live = await runToEnd(T1, conn, { dryRun: false });
    expect(live.status).toBe("succeeded");
    expect(t1Sessions().map((s) => [s.weekday, s.room, s.groupLabel])).toEqual([
      [1, "MW 0001", "A"],
      [3, "MW 0001", "A"],
    ]);
    expect(db.tables.timetable_exams.filter((x) => x.tenantId === 1)).toHaveLength(1);
    expect(db.tables.campus_rooms).toMatchObject([{ tenantId: 1, code: "5606.EG.011", seats: 120, source: "manual" }]);
    // amendment 3: proposals only — the course row and the catalogue are untouched
    expect(db.tables.courses.find((c) => c.tenantId === 1).name).toBe("Fluid Mechanics");
    expect(db.tables.courses.filter((c) => c.tenantId === 1)).toHaveLength(1);
    expect(dry.preview.items.filter((p) => p.action === "create")).toHaveLength(4);
    expect(db.tables.external_ids.map((l) => l.entity).sort()).toEqual([
      "course",
      "exam",
      "room",
      "session",
      "session",
    ]);
    const again = await runToEnd(T1, conn, { dryRun: false });
    expect(again.counts.session).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    expect(again.counts.room).toMatchObject({ created: 0, unchanged: 1 });
    expect(t1Sessions().map((s) => s.revision)).toEqual([0, 0]);
    expect(t2Snapshot()).toBe(before);
  });

  it('keeps an admin edit ("Admin edit kept") and still applies the other fields', async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false });
    t1Sessions()[0].room = "ADMIN ROOM";
    setRecords(conn, records({ session: [session(1, { room: "MW 0009", endMin: 700 }), session(2)] }));
    const run = await runToEnd(T1, conn, { dryRun: false });
    const [first] = t1Sessions();
    expect(first.room).toBe("ADMIN ROOM");
    expect(first.endMin).toBe(700);
    const item = run.preview.items.find((p) => p.entity === "session" && p.action === "update");
    expect(item.fields.room).toMatchObject({ local: "ADMIN ROOM", remote: "MW 0009", outcome: "conflict" });
  });

  it("a course over the editor's 60-row cap is refused as an item error, not written and not a crash", async () => {
    const conn = connection(1, { status: "active" });
    const many = Array.from({ length: 61 }, (_, i) =>
      session(i + 1, { weekday: (i % 6) + 1, startMin: 480 + i * 5, endMin: 900 })
    );
    conn.config = { pageSize: 100, records: records({ session: many }) }; // one page = the whole course-term
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(t1Sessions()).toHaveLength(0);
    expect(run.counts.session.errors).toBe(61);
    expect(run.errors[0]).toMatchObject({ entity: "session", code: "timetable_refused", message: "Too many rows" });
  });

  // Without the tenant row the writer skips the archive link statements
  // (featureFlags.archiveOfferings), so a connector's rows would never get links.
  it("passes the run's tenant row to every timetable save", async () => {
    const conn = connection(1, { status: "active" });
    saveCourseTimetable.mockClear();
    await runToEnd(T1, conn, { dryRun: false });
    expect(saveCourseTimetable).toHaveBeenCalled();
    for (const call of saveCourseTimetable.mock.calls) expect(call[6].tenant).toBe(T1);
  });

  it("updates a moved slot in place, keeping the row id (calendar UID)", async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false });
    const ids = t1Sessions().map((s) => s.id);
    // Wed series moved to Tue and is now listed first — the ordinals swapped.
    setRecords(conn, records({ session: [session(1, { weekday: 2 }), session(2, { weekday: 1 })] }));
    await runToEnd(T1, conn, { dryRun: false });
    const after = t1Sessions();
    expect(after.map((s) => s.id)).toEqual(ids);
    expect(after.map((s) => s.weekday).sort()).toEqual([1, 2]);
    expect(after.find((s) => s.weekday === 1).revision).toBe(0); // the unmoved series is untouched
    expect(after.find((s) => s.weekday === 2).revision).toBe(1);
  });
});

describe("retirement", () => {
  it("a dry run previews the delete (amendment 2); the applying run deletes it on a draft term", async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false });
    setRecords(conn, records({ session: [session(1)] }));
    const dry = await runToEnd(T1, conn, { dryRun: true });
    expect(dry.preview.items.filter((p) => p.action === "retire" && p.entity === "session")).toHaveLength(1);
    expect(t1Sessions()).toHaveLength(2);
    await runToEnd(T1, conn, { dryRun: false });
    expect(t1Sessions()).toHaveLength(1);
    expect(db.tables.external_ids.filter((l) => l.retiredAt)).toHaveLength(1);
  });

  it("an incomplete pass retires nothing", async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false });
    setRecords(conn, records({ session: [session(1)], exam: [{ bad: true }] }));
    const run = await runToEnd(T1, conn, { dryRun: false });
    expect(run.status).toBe("failed"); // 100 % of the exam page failed normalisation
    expect(t1Sessions()).toHaveLength(2);
  });

  // A second draft term of tenant 1 (2026 slot 2) for the scope tests.
  const seedSummer = () =>
    db.seed("timetable_terms", [
      {
        id: 11,
        tenantId: 1,
        label: "SoSe 2027",
        academicYear: 2026,
        catalogueSlot: 2,
        lectureStart: "2027-04-12",
        lectureEnd: "2027-07-16",
        holidays: [],
        timezone: "Europe/Berlin",
        status: "draft",
      },
    ]);
  const SUMMER = { year: 2026, slot: 2 };
  const summer = (n, over = {}) => session(n, { externalId: `951|A|lecture|${n}`, term: SUMMER, ...over });
  const termOf = () => t1Sessions().map((s) => s.termId);

  it("never retires rows of a term this run did not fetch (records narrowed to one term)", async () => {
    seedSummer();
    const conn = connection(1, { status: "active" });
    setRecords(conn, records({ session: [session(1), session(2), summer(1)] }));
    await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(termOf()).toEqual([10, 10, 11]);
    // The connection now covers only the winter term, and one winter series is gone.
    setRecords(conn, records({ session: [session(1)] }));
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(termOf()).toEqual([10, 11]); // the summer row survives; the winter one retired
    expect(run.preview.items.filter((p) => p.action === "retire")).toHaveLength(1);
  });

  it("limits retirement to the connector's declared term scope, even when that term is now empty", async () => {
    seedSummer();
    const conn = connection(1, { status: "active" });
    setRecords(conn, records({ session: [session(1), summer(1)] }));
    await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    // e.g. config.timetableTermId changed from 11 to 10, and the winter feed is empty
    conn.config = { ...conn.config, retireTermIds: [10], records: records({ session: [] }) };
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(termOf()).toEqual([11]);
  });

  it("a record that fails normalisation still counts as seen: its row is never retired", async () => {
    const conn = connection(1, { status: "active" });
    const five = [1, 2, 3, 4, 5].map((n) => session(n, { weekday: n }));
    setRecords(conn, records({ session: five }));
    await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(t1Sessions()).toHaveLength(5);
    // One transient bad record (1 of 5 = 20 %, under the page's failure limit).
    setRecords(conn, records({ session: [...five.slice(0, 4), { ...five[4], weekday: 9 }] }));
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(run.counts.session.skipped).toMatchObject({ bad_time: 1 });
    expect(t1Sessions()).toHaveLength(5);
    expect(run.preview.items.filter((p) => p.action === "retire")).toHaveLength(0);
  });

  it("a course-term whose save is refused keeps its rows: the same run never retires them", async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    const ids = t1Sessions().map((s) => s.id);
    // Series 1 loses its group while series 2 keeps "A": the editor refuses the
    // whole course-term ("Every lecture needs a group, or none of them").
    setRecords(conn, records({ session: [session(1, { groupLabel: null, startMin: 610 }), session(2)] }));
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(run.errors.some((e) => e.code === "timetable_refused")).toBe(true);
    expect(t1Sessions().map((s) => s.id)).toEqual(ids);
    expect(db.tables.external_ids.filter((l) => l.retiredAt)).toHaveLength(0);
  });

  it("on a published term the delete is only proposed, and an accept applies it", async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false });
    db.tables.timetable_terms.find((t) => t.id === 10).status = "published";
    setRecords(conn, records({ session: [session(1)] }));
    const run = await runToEnd(T1, conn, { dryRun: false });
    expect(t1Sessions()).toHaveLength(2);
    const retire = run.preview.items.find((p) => p.action === "retire");
    expect(retire.fields["*"].outcome).toBe("propose");
    const rctx = {
      db,
      tenantId: 1,
      namespace: "fixture:fx",
      provider: "fixture",
      dryRun: false,
      cache: {},
    };
    const out = await acceptPreview(rctx, run, [{ entity: "session", externalId: retire.externalId, field: "*" }]);
    expect(out).toMatchObject({ applied: 1, stale: [], refused: [] });
    expect(t1Sessions()).toHaveLength(1);
  });

  it("an accept goes stale when the row changed after the preview", async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false });
    t1Sessions()[0].room = "ADMIN ROOM";
    setRecords(conn, records({ session: [session(1, { room: "MW 0009" }), session(2)] }));
    const run = await runToEnd(T1, conn, { dryRun: true });
    t1Sessions()[0].room = "EDITED AGAIN";
    const rctx = {
      db,
      tenantId: 1,
      namespace: "fixture:fx",
      provider: "fixture",
      dryRun: false,
      cache: {},
    };
    const out = await acceptPreview(rctx, run, [{ entity: "session", externalId: "950|A|lecture|1", field: "room" }]);
    expect(out.applied).toBe(0);
    expect(out.stale).toEqual([{ entity: "session", externalId: "950|A|lecture|1" }]);
    expect(t1Sessions()[0].room).toBe("EDITED AGAIN");
  });

  it("refuses to accept course proposals in I1 (amendment 3)", async () => {
    const conn = connection(1);
    const run = await runToEnd(T1, conn, { dryRun: true });
    const rctx = {
      db,
      tenantId: 1,
      namespace: "fixture:fx",
      provider: "fixture",
      dryRun: false,
      cache: {},
    };
    const out = await acceptPreview(rctx, run, [{ entity: "course", externalId: "M-1", field: "name" }]);
    expect(out.refused).toEqual([
      { entity: "course", externalId: "M-1", field: "name", reason: "course_writes_pending_a3" },
    ]);
    expect(db.tables.courses.find((c) => c.tenantId === 1).name).toBe("Fluid Mechanics");
  });
});

describe("slices, leases and failures", () => {
  it("a run cut into many slices ends in the same state as one long run", async () => {
    const conn = connection(1, { status: "active", config: { pageSize: 1, records: records() } });
    const realNow = () => clock;
    let ticks = 0;
    const slices = await (async () => {
      const run = await createRun(db, {
        tenantId: 1,
        connectionId: conn.id,
        trigger: "cron",
        actor: "cron",
        dryRun: false,
        entities: ["course", "room", "session", "exam"],
      });
      let r;
      do {
        ticks++;
        r = await runSlice(db, { tenant: T1, runId: run.id, budgetMs: 3_000, now: () => (clock += 1_000) });
      } while (r.run.status === "paused");
      return r.run;
    })();
    expect(slices.status).toBe("succeeded");
    expect(ticks).toBeGreaterThan(1);
    expect(slices.cursor.complete).toEqual({ course: true, room: true, session: true, exam: true });
    const sliced = t1Sessions().map(({ weekday, room }) => [weekday, room]);
    db = makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable, now: realNow });
    seed();
    const conn2 = connection(1, { status: "active" });
    await runToEnd(T1, conn2, { dryRun: false });
    expect(t1Sessions().map(({ weekday, room }) => [weekday, room])).toEqual(sliced);
  });

  it("skips a slice while another slice holds the lease, and allows one open run per connection", async () => {
    const conn = connection(1);
    const run = await createRun(db, {
      tenantId: 1,
      connectionId: conn.id,
      trigger: "admin",
      actor: "u1",
      dryRun: true,
      entities: ["room"],
    });
    await expect(
      createRun(db, {
        tenantId: 1,
        connectionId: conn.id,
        trigger: "admin",
        actor: "u1",
        dryRun: true,
        entities: ["room"],
      })
    ).rejects.toBeInstanceOf(RunConflictError);
    expect(await acquireLease(db, 1, conn.id)).toEqual(expect.any(Number));
    const r = await runSlice(db, { tenant: T1, runId: run.id, budgetMs: 50_000, now: () => clock });
    expect(r.outcome).toBe("leased");
    expect(r.run.status).toBe("queued");
  });

  it("refuses to run another tenant's run (every read carries the tenant id)", async () => {
    const conn = connection(1);
    const run = await createRun(db, {
      tenantId: 1,
      connectionId: conn.id,
      trigger: "admin",
      actor: "u1",
      dryRun: true,
      entities: ["room"],
    });
    const r = await runSlice(db, { tenant: T2, runId: run.id, budgetMs: 50_000, now: () => clock });
    expect(r).toEqual({ run: null, outcome: "not_open" });
  });

  it("fails a run at once when the connector derives a namespace external_ids cannot hold", async () => {
    const conn = connection(1);
    const orig = fixture.namespace;
    fixture.namespace = () => "x".repeat(97);
    try {
      const run = await runToEnd(T1, conn, { dryRun: true, entities: ["room"] });
      expect(run.status).toBe("failed");
      expect(run.errors).toMatchObject([{ code: "bad_namespace" }]);
      expect(conn.leaseUntil).toBeNull();
    } finally {
      fixture.namespace = orig;
    }
  });

  it("skips only a missing term's records, imports the rest and warns the admin once", async () => {
    const conn = connection(1, { status: "active", config: { pageSize: 1, records: records() } });
    const lost = { term: { year: 2030, slot: 2 } };
    setRecords(
      conn,
      records({
        session: [
          session(1),
          session(2),
          session(3, { ...lost, externalId: "x|3" }),
          session(4, { ...lost, externalId: "x|4" }),
        ],
        exam: [EXAM, { ...EXAM, ...lost, externalId: "EX9" }],
      })
    );
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session", "exam"] });
    expect(run.status).toBe("succeeded");
    expect(t1Sessions()).toHaveLength(2);
    expect(db.tables.timetable_exams.filter((x) => x.tenantId === 1)).toHaveLength(1);
    expect(run.counts.session.skipped).toEqual({ term_missing: 2 });
    expect(run.counts.exam.skipped).toEqual({ term_missing: 1 });
    const warnings = run.errors.filter((e) => e.code === "term_missing");
    expect(warnings.map((e) => e.entity)).toEqual(["session", "exam"]); // once per entity, not per page
    expect(warnings[0].message).toMatch(/^No timetable term for 2030 slot 2: its records were skipped/);
    expect(conn.status).toBe("active");
    expect(conn.consecutiveFailures).toBe(0);
  });

  it("a missing term never holds back retirement of the same course in a fetched term", async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(t1Sessions()).toHaveLength(2);
    setRecords(
      conn,
      records({ session: [session(1), session(2, { term: { year: 2030, slot: 2 }, externalId: "x|2" })] })
    );
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(t1Sessions()).toHaveLength(1); // series 2 left the fetched term, so it retires
  });

  it("a series whose own id moved into a missing term retires from the fetched term", async () => {
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    setRecords(conn, records({ session: [session(1), session(2, { term: { year: 2030, slot: 2 } })] }));
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(t1Sessions()).toHaveLength(1);
  });

  it("puts the connection in error after three failed runs", async () => {
    const conn = connection(1, { status: "active" });
    setRecords(conn, records({ session: [session(1, { kind: "nonsense" })] }));
    for (let i = 0; i < 3; i++) {
      const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
      expect(run.status).toBe("failed");
      expect(run.counts.error).toBe("1 of 1 session records failed");
      if (i < 2) expect(conn.status).toBe("active");
    }
    expect(conn.status).toBe("error");
    expect(conn.consecutiveFailures).toBe(3);
  });
});

describe("page errors, heartbeat recovery and secrets", () => {
  it("retries a failing page and fails the run after three consecutive errors", async () => {
    const conn = connection(1);
    const spy = vi
      .spyOn(fixture, "fetchPage")
      .mockRejectedValue(Object.assign(new Error("boom https://x.example/p?t=1"), { code: "http_status" }));
    const run = await runToEnd(T1, conn, { dryRun: true, entities: ["room"] });
    expect(spy).toHaveBeenCalledTimes(3);
    spy.mockRestore();
    expect(run.status).toBe("failed");
    expect(run.errors.every((e) => !e.message.includes("/p?t=1"))).toBe(true);
  });

  it("hands the connector's http client the slice deadline; running out pauses the run, it is no page error", async () => {
    const conn = connection(1);
    const hosts = vi.spyOn(fixture, "hosts").mockReturnValue(["feed.example"]);
    const real = fixture.fetchPage;
    const spy = vi.spyOn(fixture, "fetchPage").mockImplementationOnce(async (ctx) => {
      clock += 60_000; // a slow connector used up the whole slice before its request
      await ctx.http.getText("https://feed.example/x");
      return { records: [], next: null };
    });
    spy.mockImplementation((...a) => real.apply(fixture, a));
    const run = await createRun(db, {
      tenantId: 1,
      connectionId: conn.id,
      trigger: "admin",
      actor: "u1",
      dryRun: true,
      entities: ["room"],
    });
    const first = await runSlice(db, { tenant: T1, runId: run.id, budgetMs: 50_000, now: () => clock });
    expect(first.run.status).toBe("paused");
    expect(first.run.errors).toEqual([]);
    expect(first.run.cursor.pageErrors).toBe(0);
    const second = await runSlice(db, { tenant: T1, runId: run.id, budgetMs: 50_000, now: () => clock });
    hosts.mockRestore();
    spy.mockRestore();
    expect(second.run.status).toBe("succeeded");
  });

  it("a step that throws counts as a page error and fails the run — it is not left running", async () => {
    const conn = connection(1);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    // A database error inside the room adapter's match step.
    const orig = db.select;
    db.select = (...a) => {
      const b = orig(...a);
      const from = b.from;
      b.from = (t) => {
        if (t === schema.campusRooms) throw new Error('duplicate key value violates unique constraint "x" (secret)');
        return from(t);
      };
      return b;
    };
    const run = await runToEnd(T1, conn, { dryRun: true, entities: ["room"] });
    db.select = orig;
    err.mockRestore();
    expect(run.status).toBe("failed");
    expect(run.counts.error).toBe("3 page errors on room");
    // three page errors, then the run's own final error line
    expect(run.errors.filter((e) => e.code === "page_failed")).toHaveLength(4);
    expect(JSON.stringify(run.errors)).not.toContain("secret");
    expect(conn.leaseUntil).toBeNull();
  });

  it("a page that throws half way is retried from a clean slate: nothing is counted or previewed twice", async () => {
    const conn = connection(1, { status: "active" });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    // The first save's term lock fails after match, diff, counts and preview ran.
    const orig = db.execute;
    let fail = true;
    db.execute = (q) => {
      if (fail) {
        fail = false;
        throw new Error("connection reset");
      }
      return orig(q);
    };
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    db.execute = orig;
    err.mockRestore();
    expect(run.status).toBe("succeeded");
    expect(run.counts.session).toMatchObject({ fetched: 2, normalised: 2, created: 2, errors: 1 });
    expect(run.preview.items.filter((p) => p.entity === "session")).toHaveLength(2);
    expect(run.errors.map((e) => e.code)).toEqual(["page_failed"]);
    expect(t1Sessions()).toHaveLength(2);
  });

  it("the preview's 256 KB cap spans the whole run, not each slice", async () => {
    const big = "x".repeat(500);
    const rooms = Array.from({ length: 150 }, (_, i) => ({
      externalId: `R${i}`,
      code: `R${i}`,
      name: big,
      buildingName: big,
      address: big,
    }));
    const config = { pageSize: 10, records: records({ room: rooms }) };
    const sliced = async () => {
      const conn = connection(1, { slug: `fx${db.tables.integration_connections.length}`, config });
      const run = await createRun(db, {
        tenantId: 1,
        connectionId: conn.id,
        trigger: "cron",
        actor: "cron",
        dryRun: true,
        entities: ["room"],
      });
      let r;
      let ticks = 0;
      do {
        ticks++;
        r = await runSlice(db, { tenant: T1, runId: run.id, budgetMs: 3_000, now: () => (clock += 1_000) });
      } while (r.run.status === "paused");
      return { run: r.run, ticks };
    };
    const { run, ticks } = await sliced();
    expect(ticks).toBeGreaterThan(5);
    const whole = await runToEnd(T1, connection(1, { slug: "whole", config }), { dryRun: true, entities: ["room"] });
    expect(whole.preview.truncated).toBe(true);
    expect(run.preview.truncated).toBe(true);
    expect(run.preview.items).toHaveLength(whole.preview.items.length);
    expect(JSON.stringify(run.preview.items).length).toBeLessThanOrEqual(256 * 1024);
  });

  it("reads each page's course-terms in batches and busts the timetable cache once per page", async () => {
    db.seed("courses", [
      { tenantId: 1, code: "MW1421", name: "Fluid Mechanics II", ec: 5, discontinued: false, i18n: {} },
    ]);
    const other = (n) => session(n, { externalId: `960|A|lecture|${n}`, courseCode: "MW1421" });
    const conn = connection(1, { status: "active", config: { pageSize: 50, records: records() } });
    setRecords(conn, records({ session: [session(1), session(2), other(1), other(2)] }));
    cacheDel.mockClear();
    const from = db.log.length;
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(t1Sessions()).toHaveLength(4);
    const reads = db.log.slice(from).filter((l) => l.op === "select");
    // match (1) + the groups' current rows (1) + the read-back of created rows (1)
    expect(reads.filter((l) => l.table === "timetable_sessions")).toHaveLength(3);
    expect(cacheDel).toHaveBeenCalledTimes(1);
  });

  it("renews the connection's lease with every page, so a long CLI slice keeps it", async () => {
    const conn = connection(1);
    const rooms = Array.from({ length: 5 }, (_, i) => ({ ...ROOM, externalId: `R${i}`, code: `R${i}` }));
    setRecords(conn, records({ room: rooms }));
    conn.config.pageSize = 1;
    const run = await createRun(db, {
      tenantId: 1,
      connectionId: conn.id,
      trigger: "cli",
      actor: "cli:x",
      dryRun: true,
      entities: ["room"],
    });
    const held = [];
    const orig = db.batch;
    db.batch = async (statements) => {
      const out = await orig(statements);
      held.push(conn.leaseUntil != null && conn.leaseUntil.getTime() > clock);
      clock += 200_000; // each page "takes" 200 s: two pages outlive one 280 s lease
      return out;
    };
    const r = await runSlice(db, { tenant: T1, runId: run.id, budgetMs: Number.POSITIVE_INFINITY, now: () => clock });
    db.batch = orig;
    expect(r.run.status).toBe("succeeded");
    expect(held.length).toBeGreaterThanOrEqual(6);
    // Without the renewal the lease lapses at the second page and another slice could join.
    expect(held.every(Boolean)).toBe(true);
    expect(conn.leaseUntil).toBeNull(); // released at the end of the slice
  });

  it("a running run whose heartbeat is older than 6 minutes is resumed by the cron", async () => {
    const conn = connection(1);
    db.seed("integration_runs", [
      {
        tenantId: 1,
        connectionId: conn.id,
        trigger: "admin",
        actor: "u",
        dryRun: true,
        status: "running",
        entities: ["room"],
        heartbeatAt: new Date(clock - 7 * 60_000),
      },
    ]);
    const ticked = await tick(db, { now: () => clock });
    expect(ticked).toEqual([{ tenant: "tum-sandbox", connection: "fx", runId: 1, status: "succeeded" }]);
  });

  it("opens a connection's secret only under its own tenant and slug (AAD)", async () => {
    process.env.INTEGRATIONS_SECRET_KEY_V1 = randomBytes(32).toString("base64");
    process.env.INTEGRATIONS_SECRET_KEY_CURRENT = "1";
    try {
      const sealed = seal("feed-token", { purpose: "INTEGRATIONS_SECRET", aad: connectionAad(1, "fx") });
      const mine = connection(1, { secretCiphertext: sealed, secretKeyVersion: 1 });
      const copied = connection(2, { secretCiphertext: sealed, secretKeyVersion: 1 });
      expect(await readSecret(db, 1, mine)).toBe("feed-token");
      await expect(readSecret(db, 2, copied)).rejects.toMatchObject({ code: "auth_failed" });
      expect(await readSecret(db, 2, mine)).toBeNull(); // tenant 2 cannot read tenant 1's row
    } finally {
      delete process.env.INTEGRATIONS_SECRET_KEY_V1;
      delete process.env.INTEGRATIONS_SECRET_KEY_CURRENT;
    }
  });
});

describe("cron tick", () => {
  it("creates a dry run only for due connections of flagged tenants and slices it", async () => {
    const due = connection(1, { schedule: "daily", nextRunAt: new Date(clock - 1000) });
    db.tables.tenants.find((t) => t.id === 2).featureFlags = {};
    connection(2, { schedule: "daily", nextRunAt: new Date(clock - 1000) });
    const ticked = await tick(db, { now: () => clock });
    expect(ticked).toEqual([{ tenant: "tum-sandbox", connection: "fx", runId: 1, status: "succeeded" }]);
    const runs = db.tables.integration_runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ tenantId: 1, trigger: "cron", dryRun: true });
    expect(due.nextRunAt.getTime()).toBeGreaterThan(clock);
    expect(db.tables.timetable_sessions.filter((s) => s.tenantId === 1)).toHaveLength(0);
  });

  it("a failing housekeeping or resume query is logged and never aborts the rest of the tick", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    connection(1, { schedule: "daily", nextRunAt: new Date(clock - 1000) });
    const select = db.select;
    let failPreviews = true; // clearOldPreviews' select ({ id } from integration_runs) fails once
    db.select = (...a) => {
      const b = select(...a);
      const from = b.from;
      b.from = (t) => {
        if (t === schema.integrationRuns && failPreviews && a[0] && Object.keys(a[0]).join() === "id") {
          failPreviews = false;
          throw new Error("previews query failed");
        }
        return from(t);
      };
      return b;
    };
    const ticked = await tick(db, { now: () => clock });
    db.select = select;
    expect(ticked).toEqual([{ tenant: "tum-sandbox", connection: "fx", runId: 1, status: "succeeded" }]);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("[integrations cron]"), "previews query failed");
    err.mockRestore();
  });

  it("a failing resume query still lets the tick schedule and answer", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const due = connection(1, { schedule: "daily", nextRunAt: new Date(clock - 1000) });
    const select = db.select;
    db.select = (...a) => {
      const b = select(...a);
      const inner = b.innerJoin;
      b.innerJoin = (t, on) => {
        if (t === schema.integrationConnections) throw new Error("resume query failed");
        return inner(t, on);
      };
      return b;
    };
    const ticked = await tick(db, { now: () => clock });
    db.select = select;
    expect(ticked).toEqual([]);
    expect(db.tables.integration_runs).toHaveLength(1); // scheduled; resumed by the next tick
    expect(due.nextRunAt.getTime()).toBeGreaterThan(clock);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("[integrations cron]"), "resume query failed");
    err.mockRestore();
  });

  it("runs it cannot slice (CLI-only provider, leased, applying on a dry-run connection) never starve the others", async () => {
    const queued = (tenantId, connectionId, over = {}) => ({
      tenantId,
      connectionId,
      trigger: "cli",
      actor: "cli:x",
      dryRun: true,
      status: "queued",
      entities: ["room"],
      startedAt: new Date(clock - 3600_000),
      ...over,
    });
    const cli = connection(1, { slug: "cli", provider: "campusonline-cli" });
    const leased = connection(1, { slug: "leased", leaseUntil: new Date(clock + 60_000) });
    const dryOnly = connection(1, { slug: "dry" });
    const ok = connection(2);
    db.seed("integration_runs", [
      queued(1, cli.id),
      queued(1, leased.id),
      queued(1, dryOnly.id, { dryRun: false }),
      queued(2, ok.id, { startedAt: new Date(clock) }),
    ]);
    const ticked = await tick(db, { now: () => clock });
    expect(ticked).toEqual([{ tenant: "other", connection: "fx", runId: 4, status: "succeeded" }]);
    expect(db.tables.integration_runs.slice(0, 3).map((r) => r.status)).toEqual(["queued", "queued", "queued"]);
  });

  it("one run that throws does not stop the other runs of the same tick", async () => {
    const c1 = connection(1);
    const c2 = connection(2);
    const queued = (tenantId, connectionId) => ({
      tenantId,
      connectionId,
      trigger: "admin",
      actor: "u",
      dryRun: true,
      status: "queued",
      entities: ["room"],
    });
    db.seed("integration_runs", [queued(1, c1.id), queued(2, c2.id)]);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const orig = db.batch;
    let first = true;
    db.batch = async (statements) => {
      if (first) {
        first = false;
        throw new Error("connection reset");
      }
      return orig(statements);
    };
    const ticked = await tick(db, { now: () => clock });
    db.batch = orig;
    err.mockRestore();
    expect(ticked).toEqual([
      { tenant: "tum-sandbox", connection: "fx", runId: 1, status: "error" },
      { tenant: "other", connection: "fx", runId: 2, status: "succeeded" },
    ]);
  });

  it("clears at most 500 old previews per tick", async () => {
    const conn = connection(1);
    db.seed(
      "integration_runs",
      Array.from({ length: 501 }, () => ({
        tenantId: 1,
        connectionId: conn.id,
        trigger: "admin",
        actor: "u",
        dryRun: true,
        status: "succeeded",
        preview: { items: [] },
        startedAt: new Date(clock - 40 * 86_400_000),
      }))
    );
    expect(await clearOldPreviews(db)).toBe(500);
    expect(db.tables.integration_runs.filter((r) => r.preview !== null)).toHaveLength(1);
    expect(await clearOldPreviews(db)).toBe(1);
    expect(await clearOldPreviews(db)).toBe(0);
  });

  it("clears previews older than 30 days (amendment 6) and keeps newer ones", async () => {
    const conn = connection(1);
    db.seed("integration_runs", [
      {
        tenantId: 1,
        connectionId: conn.id,
        trigger: "admin",
        actor: "u",
        dryRun: true,
        status: "succeeded",
        preview: { items: [1] },
        startedAt: new Date(clock - 31 * 86_400_000),
      },
      {
        tenantId: 1,
        connectionId: conn.id,
        trigger: "admin",
        actor: "u",
        dryRun: true,
        status: "succeeded",
        preview: { items: [2] },
        startedAt: new Date(clock - 86_400_000),
      },
    ]);
    await clearOldPreviews(db);
    expect(db.tables.integration_runs.map((r) => r.preview)).toEqual([null, { items: [2] }]);
  });
});

// Regressions from the /review of PR #255.
describe("review fixes", () => {
  it("a record that fails without any id holds the entity's retirement: no row of the run is deleted", async () => {
    const conn = connection(1, { status: "active" });
    const five = [1, 2, 3, 4, 5].map((n) => session(n, { weekday: n }));
    setRecords(conn, records({ session: five }));
    await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(t1Sessions()).toHaveLength(5);
    // One record the connector cannot even normalise (no externalId, no code): 1 of 5 = 20 %.
    setRecords(conn, records({ session: [...five.slice(0, 4), "garbage"] }));
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(run.counts.session.skipped).toMatchObject({ not_an_object: 1 });
    expect(t1Sessions()).toHaveLength(5);
    expect(db.tables.external_ids.filter((l) => l.retiredAt)).toHaveLength(0);
    expect(run.errors.some((e) => e.code === "retire_held")).toBe(true);
  });

  it("a failed session record protects its course's rows even when pairing renamed their ids", async () => {
    const conn = connection(1, { status: "active" });
    const five = [1, 2, 3, 4, 5].map((n) => session(n, { weekday: n }));
    setRecords(conn, records({ session: five }));
    await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    // The links were stored under other ordinals than the source now uses.
    for (const l of db.tables.external_ids.filter((x) => x.entity === "session"))
      l.externalId = l.externalId.replace(/\|(\d)$/, (_m, n) => `|${Number(n) + 10}`);
    setRecords(conn, records({ session: [...five.slice(0, 4), { ...five[4], weekday: 9 }] }));
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(t1Sessions()).toHaveLength(5);
  });

  it("an unidentified failure of an entity that never retires (rooms) holds nothing and reports nothing", async () => {
    const conn = connection(1);
    const rooms = Array.from({ length: 5 }, (_, i) => ({ ...ROOM, externalId: `R${i}`, code: `R${i}` }));
    setRecords(conn, records({ room: [...rooms.slice(0, 4), "garbage"] }));
    const run = await runToEnd(T1, conn, { dryRun: true, entities: ["room"] });
    expect(run.status).toBe("succeeded");
    expect(run.errors).toEqual([]);
  });

  it("an exam that moved to another course retires its old row instead of leaving a duplicate", async () => {
    db.seed("courses", [{ tenantId: 1, code: "MW2000", name: "Other", ec: 5, discontinued: false, i18n: {} }]);
    const conn = connection(1, { status: "active" });
    await runToEnd(T1, conn, { dryRun: false, entities: ["exam"] });
    const exams = () => db.tables.timetable_exams.filter((x) => x.tenantId === 1);
    expect(exams().map((x) => x.courseCode)).toEqual(["MW1420"]);
    setRecords(conn, records({ exam: [{ ...EXAM, courseCode: "MW2000" }] }));
    const dry = await runToEnd(T1, conn, { dryRun: true, entities: ["exam"] });
    expect(dry.preview.items.map((p) => p.action).sort()).toEqual(["create", "retire"]);
    const run = await runToEnd(T1, conn, { dryRun: false, entities: ["exam"] });
    expect(run.status).toBe("succeeded");
    expect(exams().map((x) => x.courseCode)).toEqual(["MW2000"]);
    const live = db.tables.external_ids.filter((l) => l.entity === "exam" && !l.retiredAt);
    expect(live).toMatchObject([{ externalId: "EX1", localId: exams()[0].id }]);
    const again = await runToEnd(T1, conn, { dryRun: false, entities: ["exam"] });
    expect(again.counts.exam).toMatchObject({ created: 0, unchanged: 1 });
    expect(exams()).toHaveLength(1);
  });

  it("refuses to accept a value the preview had to clip, instead of writing the clipped text", async () => {
    const long = (c) => `https://nav.tum.de/${c.repeat(600)}`;
    const conn = connection(1, { status: "active" });
    setRecords(conn, records({ room: [{ ...ROOM, navUrl: long("a") }] }));
    await runToEnd(T1, conn, { dryRun: false, entities: ["room"] });
    const room = db.tables.campus_rooms.find((r) => r.tenantId === 1);
    room.navUrl = "https://admin.example/edited"; // an admin edit: the next change is a conflict
    setRecords(conn, records({ room: [{ ...ROOM, navUrl: long("b") }] }));
    const run = await runToEnd(T1, conn, { dryRun: true, entities: ["room"] });
    const item = run.preview.items.find((p) => p.entity === "room");
    expect(item.fields.navUrl.outcome).toBe("conflict");
    const rctx = { db, tenantId: 1, namespace: "fixture:fx", provider: "fixture", dryRun: false, cache: {} };
    const out = await acceptPreview(rctx, run, [{ entity: "room", externalId: ROOM.externalId, field: "navUrl" }]);
    expect(out.applied).toBe(0);
    expect(out.refused).toEqual([
      { entity: "room", externalId: ROOM.externalId, field: "navUrl", reason: "value_clipped" },
    ]);
    expect(room.navUrl).toBe("https://admin.example/edited");
  });

  it("a NavigaTUM room without attribution is a per-record skip, not a failed page", () => {
    expect(checkRoom({ ...ROOM, attribution: "" }, { provider: "navigatum" })).toEqual({
      reason: "missing_attribution",
    });
    expect(checkRoom({ ...ROOM }, { provider: "navigatum" })).toEqual({ reason: "missing_attribution" });
    expect(checkRoom({ ...ROOM, attribution: "© NavigaTUM" }, { provider: "navigatum" }).attribution).toBe(
      "© NavigaTUM"
    );
    expect(checkRoom({ ...ROOM }, { provider: "fixture" }).code).toBe(ROOM.code);
  });

  it("a request out of slice time pauses the run at once instead of re-fetching in a loop", async () => {
    const conn = connection(1);
    let calls = 0;
    const spy = vi.spyOn(fixture, "fetchPage").mockImplementation(async () => {
      calls += 1;
      if (calls > 5) clock += 60_000; // stop a regression from spinning forever
      throw new SafeHttpError("deadline", { host: "feed.example" });
    });
    const run = await createRun(db, {
      tenantId: 1,
      connectionId: conn.id,
      trigger: "admin",
      actor: "u1",
      dryRun: true,
      entities: ["room"],
    });
    const r = await runSlice(db, { tenant: T1, runId: run.id, budgetMs: 50_000, now: () => clock });
    spy.mockRestore();
    expect(r.run.status).toBe("paused");
    expect(calls).toBe(1);
  });

  it("a slice whose lease lapsed and was taken over neither renews nor clears the new holder's lease", async () => {
    const conn = connection(1);
    const rooms = Array.from({ length: 3 }, (_, i) => ({ ...ROOM, externalId: `R${i}`, code: `R${i}` }));
    setRecords(conn, records({ room: rooms }));
    conn.config.pageSize = 1;
    const run = await createRun(db, {
      tenantId: 1,
      connectionId: conn.id,
      trigger: "cli",
      actor: "cli:x",
      dryRun: true,
      entities: ["room"],
    });
    const other = new Date(clock + 999_000);
    const real = fixture.fetchPage;
    const spy = vi.spyOn(fixture, "fetchPage").mockImplementation(async (...a) => {
      // The first page took longer than the lease; another slice took the connection meanwhile.
      conn.leaseUntil = other;
      return real.apply(fixture, a);
    });
    const r = await runSlice(db, { tenant: T1, runId: run.id, budgetMs: Number.POSITIVE_INFINITY, now: () => clock });
    spy.mockRestore();
    expect(r.outcome).toBe("leased");
    expect(conn.leaseUntil).toEqual(other);
    expect(r.run.cursor.entityIndex ?? 0).toBe(0); // its page was rolled back with the lost lease
  });
});
