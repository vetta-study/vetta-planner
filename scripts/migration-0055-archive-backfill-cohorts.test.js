// Migration 0055 (archive backfill: programmes, regulations, membership
// cohorts): the constants equal spec §5.1, every write is tenant-scoped,
// student-only and NULL-guarded, one transaction, the manifest, the post-check,
// and the down-step's refusals and per-tenant revert. The database is a fake
// that records SQL; the real SQL was rehearsed on a throwaway local Postgres
// (see the PR), never against a real database from here.

import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COHORT_CODE_TENANTS,
  combineManifests,
  down,
  PROGRAMMES,
  readManifests,
  slotsPerYearOf,
  tenantMode,
  up,
} from "./migrations/0055-archive-backfill-cohorts.js";

const dialect = new PgDialect();
const squash = (t) => t.replace(/\s+/g, " ").trim();

const TENANTS = [
  // Ids far from every other number in the SQL (slots, offsets, years), so a
  // statement's tenant is the one tenant id among its params.
  { id: 101, slug: "tum", rules_config: { timetable: { slotsPerYear: 2 } } },
  { id: 102, slug: "tum-sandbox", rules_config: { timetable: { slotsPerYear: 2 } } },
  { id: 103, slug: "tudelft", rules_config: { intake: { springOffset: 2 }, timetable: { slotsPerYear: 4 } } },
  { id: 104, slug: "tudelft-ide", rules_config: { timetable: { slotsPerYear: 4 } } },
];
const ALL_KEYS = Object.values(PROGRAMMES).flatMap((ps) =>
  ps.flatMap((p) => p.regulations.map((r) => `${p.slug}/${r.code}`))
);

function makeDb({
  tables = true,
  cohortColumns = true,
  tenants = TENANTS,
  dupes = [],
  counts = { students: 2, programme_set: 2, regulation_set: 2 },
  staff = 0,
  batchRows = () => [],
  personSet = [],
  externalRefs = [],
} = {}) {
  const state = { log: [], batches: [] };
  const route = (text, params) => {
    if (text.includes("current_database")) return [{ current_database: "test" }];
    if (text.startsWith("select to_regclass"))
      return [{ programmes: tables ? "programmes" : null, regulations: tables ? "regulations" : null }];
    if (text.includes("from information_schema.columns"))
      return cohortColumns
        ? ["programme_id", "regulation_id", "intake_year", "intake_slot", "intake_source"].map((column_name) => ({
            column_name,
          }))
        : [];
    if (text.includes("from tenants where slug in")) return tenants;
    if (text.includes("having count(*) > 1")) return dupes;
    if (text.includes("as key from regulations")) return ALL_KEYS.map((key) => ({ key }));
    if (text.includes("as students")) return [counts];
    if (text.includes("programme_null_no_current_plan")) return [{}];
    if (text.includes("role <> 'student'")) return [{ n: staff }];
    if (text.includes("in ('student', 'admin', 'sso') group by")) return personSet;
    if (text.includes("from pg_constraint")) return externalRefs;
    return batchRows(text, params);
  };
  return {
    state,
    execute: (q) => {
      const { sql, params } = dialect.sqlToQuery(q);
      const entry = { text: squash(sql), params };
      state.log.push(entry);
      return Promise.resolve({ rows: route(entry.text, params) });
    },
    batch: vi.fn(async (statements) => {
      state.batches.push(statements.length);
      return Promise.all(statements);
    }),
  };
}

const writesOf = (db) => db.state.log.filter((e) => /\b(insert into|update memberships|delete from)\b/.test(e.text));
const updatesOf = (db) => db.state.log.filter((e) => /\bupdate memberships m\b/.test(e.text));

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("0055 constants (spec §5.1 table)", () => {
  it("one programme + one regulation per tenant, IDE three programmes and SPD two regulations", () => {
    const flat = Object.entries(PROGRAMMES).flatMap(([tenant, ps]) =>
      ps.flatMap((p) =>
        p.regulations.map((r) => [tenant, p.slug, p.name, p.degree, p.ectsTotal, r.code, r.from, r.to, r.rules])
      )
    );
    expect(flat).toEqual([
      ["tum", "msc-aerospace", "MSc Aerospace", "MSc", 120, "SPO-2024", [2024, 1], null, {}],
      ["tum-sandbox", "msc-aerospace", "MSc Aerospace", "MSc", 120, "SPO-2024", [2024, 1], null, {}],
      ["tudelft", "msc-ae", "MSc Aerospace Engineering", "MSc", 120, "OER-2026-27", null, null, {}],
      [
        "tudelft-ide",
        "ipd",
        "MSc Integrated Product Design",
        "MSc",
        120,
        "TER-2026-27",
        null,
        null,
        { legacyTrackCode: "IPD" },
      ],
      [
        "tudelft-ide",
        "dfi",
        "MSc Design for Interaction",
        "MSc",
        120,
        "TER-2026-27",
        null,
        null,
        { legacyTrackCode: "DFI" },
      ],
      [
        "tudelft-ide",
        "spd",
        "MSc Strategic Product Design",
        "MSc",
        120,
        "TER-2026-27",
        [2026, 1],
        null,
        { legacyTrackCode: "SPD" },
      ],
      [
        "tudelft-ide",
        "spd",
        "MSc Strategic Product Design",
        "MSc",
        120,
        "TER-2026-27-SPD2024",
        [2024, 1],
        [2025, 3],
        { legacyTrackCode: "SPD24" },
      ],
    ]);
  });

  it("rules stay {} except IDE's legacyTrackCode (D10), and the IDE codes are the four tracks, once each", () => {
    for (const [tenant, ps] of Object.entries(PROGRAMMES)) {
      for (const r of ps.flatMap((p) => p.regulations)) {
        expect(Object.keys(r.rules)).toEqual(tenant === "tudelft-ide" ? ["legacyTrackCode"] : []);
      }
    }
    const codes = PROGRAMMES["tudelft-ide"].flatMap((p) => p.regulations.map((r) => r.rules.legacyTrackCode));
    expect(codes).toEqual(["IPD", "DFI", "SPD", "SPD24"]);
    const ide = JSON.parse(readFileSync("scripts/catalogues/tudelft-ide.json", "utf8"));
    expect(Object.keys(ide.tracks).sort()).toEqual([...codes].sort());
  });

  it("modes: three single-programme tenants, IDE by track; a mixed tenant is a constants error", () => {
    expect(Object.fromEntries(Object.entries(PROGRAMMES).map(([k, ps]) => [k, tenantMode(ps)]))).toEqual({
      tum: "single",
      "tum-sandbox": "single",
      tudelft: "single",
      "tudelft-ide": "track",
    });
    expect(() => tenantMode([{ regulations: [{ rules: {} }, { rules: {} }] }])).toThrow(/one programme/);
    expect(COHORT_CODE_TENANTS).toEqual(["tudelft-ide"]);
  });

  it("slotsPerYearOf matches timetableSlotsPerYear's test", () => {
    expect(slotsPerYearOf({ timetable: { slotsPerYear: 2 } })).toBe(2);
    expect(slotsPerYearOf({ timetable: { slotsPerYear: 13 } })).toBeNull();
    expect(slotsPerYearOf({ timetable: { slotsPerYear: "4" } })).toBeNull();
    expect(slotsPerYearOf(null)).toBeNull();
  });
});

describe("0055 up", () => {
  it("refuses without 0053 or 0054, before any write", async () => {
    for (const opts of [{ tables: false }, { cohortColumns: false }]) {
      const db = makeDb(opts);
      await expect(up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) })).rejects.toThrow(/REFUSED: needs/);
      expect(db.batch).not.toHaveBeenCalled();
    }
  });

  it("refuses when a track tenant already has two regulations with one legacyTrackCode", async () => {
    const db = makeDb({ dupes: [{ code: "IPD", n: 2 }] });
    await expect(up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) })).rejects.toThrow(
      /duplicate legacyTrackCode/
    );
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("one batch, lock_timeout first, current_database printed before it", async () => {
    const db = makeDb();
    await up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) });
    expect(db.state.log[0].text).toContain("current_database");
    expect(db.batch).toHaveBeenCalledTimes(1);
    const lock = db.state.log.findIndex((e) => e.text === "set local lock_timeout = '5s'");
    expect(lock).toBeGreaterThan(0);
    // 4 tenants: 6 programmes + 7 regulations; 2 membership updates each; IDE cohort code; 4 anchors.
    expect(db.state.batches[0]).toBe(1 + 6 + 7 + 8 + 1 + 4);
  });

  it("every insert is on-conflict-do-nothing and names its tenant id; rules are {} or legacyTrackCode only", async () => {
    const db = makeDb();
    await up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) });
    const inserts = db.state.log.filter((e) => e.text.startsWith("insert into"));
    expect(inserts).toHaveLength(13);
    for (const e of inserts) {
      expect(e.text).toMatch(/on conflict \((tenant_id, slug|programme_id, code)\) do nothing/);
      const ids = e.params.filter((p) => TENANTS.some((t) => t.id === p));
      expect(ids).toHaveLength(1);
    }
    const rules = inserts
      .filter((e) => e.text.startsWith("insert into regulations"))
      .map((e) => JSON.parse(e.params.find((p) => typeof p === "string" && p.startsWith("{"))));
    expect(rules).toEqual([
      {},
      {},
      {},
      { legacyTrackCode: "IPD" },
      { legacyTrackCode: "DFI" },
      { legacyTrackCode: "SPD" },
      { legacyTrackCode: "SPD24" },
    ]);
  });

  it("every membership update is student-only, NULL-guarded, and scoped to one tenant id everywhere", async () => {
    const db = makeDb();
    await up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) });
    const updates = updatesOf(db);
    expect(updates).toHaveLength(13);
    for (const e of updates) {
      expect(e.text).toContain("m.role = 'student'");
      expect(e.text).toMatch(/m\.(programme_id|regulation_id|intake_year) is null/);
      expect(e.text).toMatch(/where m\.tenant_id = \$\d+/);
      expect(e.text).toMatch(/returning m\.user_id, m\.tenant_id/);
      // All tenant-id params of one statement are the same tenant.
      const ids = new Set(e.params.filter((p) => TENANTS.some((t) => t.id === p)));
      expect(ids.size).toBe(1);
      expect(e.params.filter((p) => typeof p === "number" && p > 100 && !ids.has(p))).toEqual([]);
    }
    // Intake writes never overwrite: all three intake columns must be NULL.
    for (const e of updates.filter((u) => u.text.includes("set intake_year"))) {
      expect(e.text).toContain("m.intake_year is null and m.intake_slot is null and m.intake_source is null");
    }
  });

  it("IDE maps through the current plan's track to the non-draft regulation, and the cohort code only from its own tenant", async () => {
    const db = makeDb();
    await up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) });
    const ide = updatesOf(db).filter((e) => e.params.includes(104));
    const track = ide.filter((e) => e.text.includes("legacyTrackCode"));
    expect(track).toHaveLength(2);
    for (const e of track) {
      expect(e.text).toMatch(/^with current_plans AS \( SELECT DISTINCT ON \(p\.user_id\)/);
      expect(e.text).toContain("r.status <> 'draft'");
      expect(e.text).toContain("r.rules->>'legacyTrackCode' = cp.track_code");
    }
    const cohort = ide.find((e) => e.text.includes("pseudonymous_cohort_codes"));
    expect(cohort.text).toContain("cc.tenant_id = pc.tenant_id");
    expect(cohort.text).toContain("when extract(month from cc.starts_on) >= 8 then 1 else 3");
    expect(cohort.text).toContain("extract(month from cc.starts_on) in (1, 2)");
    expect(cohort.text).toContain("intake_source = 'cohort_code'");
    expect(updatesOf(db).filter((e) => e.text.includes("pseudonymous_cohort_codes"))).toHaveLength(1);
  });

  it("anchor rule: validAnchor for the membership's intake offset, S and springOffset from the tenant", async () => {
    const db = makeDb();
    await up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) });
    const anchors = updatesOf(db).filter((e) => e.text.includes("intake_source = 'anchor'"));
    expect(anchors).toHaveLength(4);
    const tudelft = anchors.find((e) => e.params.includes(103));
    expect(tudelft.text).toMatch(
      /\(\(a\.period - 1 \+ case when m\.intake = 'spring' then \$\d+ else 0 end\) % \$\d+\) \+ 1 = a\.slot/
    );
    // S = 4 and springOffset = 2 for tudelft; tum: S = 2, springOffset 0.
    expect(tudelft.params).toEqual(expect.arrayContaining([4, 2]));
    const tum = anchors.find((e) => e.params.includes(101));
    expect(tum.params).toContain(2);
    expect(tum.params).not.toContain(4);
    expect(tum.text).toContain("s.tenant_id = $");
  });

  it("skips the anchor rule where slotsPerYear is not configured, and tenants missing from the database", async () => {
    const db = makeDb({ tenants: [{ id: 101, slug: "tum", rules_config: {} }] });
    await up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) });
    expect(updatesOf(db).filter((e) => e.text.includes("'anchor'"))).toHaveLength(0);
    expect(db.state.batches[0]).toBe(1 + 1 + 1 + 2);
  });

  it("writes a manifest of inserted rows and the values set per (user, tenant), even when nothing changed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0055-"));
    const db = makeDb({
      batchRows: (text, params) => {
        if (text.startsWith("insert into programmes"))
          return [{ id: 10 + params[0], tenant_id: params[0], slug: params[1] }];
        if (text.startsWith("update memberships m set programme_id") && params.includes(101))
          return [{ user_id: "u1", tenant_id: 101, programme_id: 11 }];
        if (text.includes("set intake_year") && text.includes("'anchor'") && params.includes(101))
          return [{ user_id: "u1", tenant_id: 101, intake_year: 2026, intake_slot: 1, intake_source: "anchor" }];
        return [];
      },
    });
    const manifest = await up(db, { backupDir: dir });
    expect(manifest.memberships).toEqual([
      {
        user_id: "u1",
        tenant_id: 101,
        set: { programme_id: 11, intake_year: 2026, intake_slot: 1, intake_source: "anchor" },
      },
    ]);
    expect(manifest.programmes).toHaveLength(6);
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/-0055-archive-backfill-cohorts\.up\.json$/);
    expect(JSON.parse(readFileSync(join(dir, files[0]), "utf8")).memberships).toEqual(manifest.memberships);
    const again = await up(makeDb(), { backupDir: dir });
    expect(again.memberships).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it("prints the manifest when the file cannot be written", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mig0055-"));
    const notADir = join(dir, "file");
    writeFileSync(notADir, "x");
    await up(makeDb(), { backupDir: notADir });
    expect(console.log.mock.calls.some((c) => String(c[0]).includes("could NOT be written"))).toBe(true);
  });

  it("post-check: fails when a single-programme tenant keeps a student without programme, or staff got an intake", async () => {
    await expect(
      up(makeDb({ counts: { students: 3, programme_set: 2, regulation_set: 2 } }), {
        backupDir: mkdtempSync(join(tmpdir(), "mig0055-")),
      })
    ).rejects.toThrow(/validation FAILED — tum: 1 students without programme/);
    await expect(up(makeDb({ staff: 1 }), { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) })).rejects.toThrow(
      /1 non-student memberships carry a backfilled intake/
    );
  });

  it("never writes created_at-derived intakes or touches other tenants' rows", async () => {
    const db = makeDb();
    await up(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) });
    for (const e of writesOf(db)) expect(e.text).not.toContain("created_at");
  });
});

describe("0055 down", () => {
  function manifestDir(manifests) {
    const dir = mkdtempSync(join(tmpdir(), "mig0055-"));
    for (const [i, m] of manifests.entries()) {
      writeFileSync(
        join(dir, `2026-10-0${i + 1}T00-00-00-000Z-0055-archive-backfill-cohorts.up.json`),
        JSON.stringify({ database: "test", ...m })
      );
    }
    return dir;
  }
  const M1 = {
    programmes: [{ id: 11, tenant_id: 1, slug: "msc-aerospace" }],
    regulations: [{ id: 21, tenant_id: 1, programme_id: 11, code: "SPO-2024" }],
    memberships: [
      { user_id: "u1", tenant_id: 1, set: { programme_id: 11, regulation_id: 21 } },
      { user_id: "i1", tenant_id: 4, set: { intake_year: 2026, intake_slot: 1, intake_source: "cohort_code" } },
    ],
  };
  const M2 = {
    programmes: [],
    regulations: [],
    memberships: [{ user_id: "u1", tenant_id: 1, set: { intake_year: 2026, intake_slot: 1, intake_source: "anchor" } }],
  };

  it("combines manifests per tenant, merging a pair's columns across runs", () => {
    const dir = manifestDir([M1, M2]);
    const combined = combineManifests(readManifests(dir));
    expect([...combined.keys()]).toEqual([1, 4]);
    expect(combined.get(1).memberships).toEqual([
      {
        user_id: "u1",
        set: { programme_id: 11, regulation_id: 21, intake_year: 2026, intake_slot: 1, intake_source: "anchor" },
      },
    ]);
  });

  it("refuses a manifest written against another database (or recording none)", async () => {
    for (const database of ["rehearsal", undefined]) {
      const dir = manifestDir([{ ...M1, database }]);
      await expect(down(makeDb(), { backupDir: dir })).rejects.toThrow(/not written against test/);
    }
  });

  it("refuses without a manifest; never reconstructs", async () => {
    const db = makeDb();
    await expect(down(db, { backupDir: mkdtempSync(join(tmpdir(), "mig0055-")) })).rejects.toThrow(/no \*-0055/);
    expect(db.batch).not.toHaveBeenCalled();
  });

  it("refuses on person-set start terms unless --force, and on A2 foreign keys always", async () => {
    const person = makeDb({ personSet: [{ tenant: "tum", intake_source: "student", n: 1 }] });
    await expect(down(person, { backupDir: manifestDir([M1]) })).rejects.toThrow(/person-set start terms/);
    expect(person.batch).not.toHaveBeenCalled();
    const forced = makeDb({ personSet: [{ tenant: "tum", intake_source: "student", n: 1 }] });
    await down(forced, { backupDir: manifestDir([M1]), force: true });
    expect(forced.batch).toHaveBeenCalledTimes(1);
    const a2 = makeDb({
      externalRefs: [{ referencing_table: "regulation_courses", conname: "regulation_courses_regulation_fk" }],
    });
    await expect(down(a2, { backupDir: manifestDir([M1]), force: true })).rejects.toThrow(/regulation_courses/);
    expect(a2.batch).not.toHaveBeenCalled();
  });

  it("reverts per tenant: only the columns the up set, only while unchanged; deletes inserted rows by id AND slug/code when unreferenced", async () => {
    const dir = manifestDir([M1, M2]);
    const db = makeDb();
    await down(db, { backupDir: dir });
    expect(db.batch).toHaveBeenCalledTimes(1);
    // lock + tum (memberships, regulations, programmes) + ide (memberships only)
    expect(db.state.batches[0]).toBe(1 + 3 + 1);
    const reverts = updatesOf(db);
    expect(reverts.map((e) => e.params.filter((p) => typeof p === "number"))).toEqual([
      [1, 1],
      [4, 4],
    ]);
    const tum = reverts[0];
    expect(tum.text).toContain("m.regulation_id is not distinct from x.regulation_id");
    expect(tum.text).toContain("then null else m.programme_id end");
    const payload = JSON.parse(tum.params.find((p) => typeof p === "string"));
    expect(payload).toEqual([
      {
        user_id: "u1",
        set_programme: true,
        programme_id: 11,
        set_regulation: true,
        regulation_id: 21,
        set_intake: true,
        intake_year: 2026,
        intake_slot: 1,
        intake_source: "anchor",
      },
    ]);
    const ide = JSON.parse(reverts[1].params.find((p) => typeof p === "string"));
    expect(ide[0]).toMatchObject({ set_programme: false, set_regulation: false, set_intake: true });
    const deletes = db.state.log.filter((e) => e.text.startsWith("delete from"));
    expect(deletes.map((e) => e.text.slice(0, 24))).toEqual(["delete from regulations ", "delete from programmes p"]);
    expect(deletes[0].text).toContain("r.id = k.id and r.programme_id = k.programme_id and r.code = k.code");
    expect(deletes[0].text).toContain("m.regulation_id = r.id");
    expect(deletes[1].text).toContain("p.id = k.id and p.slug = k.slug");
    expect(deletes[1].text).toContain("not exists (select 1 from regulations r");
    expect(readdirSync(dir).every((f) => f.endsWith(".up.reverted.json"))).toBe(true);
    expect(readManifests(dir)).toEqual([]);
  });

  it("with the cohort columns already dropped (0054 --down first) it only deletes the inserted rows", async () => {
    const db = makeDb({ cohortColumns: false });
    await down(db, { backupDir: manifestDir([M1]) });
    expect(updatesOf(db)).toHaveLength(0);
    const deletes = db.state.log.filter((e) => e.text.startsWith("delete from"));
    expect(deletes).toHaveLength(2);
    for (const e of deletes) expect(e.text).not.toContain("memberships");
  });
});
