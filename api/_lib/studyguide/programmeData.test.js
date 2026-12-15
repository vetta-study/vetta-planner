// Study guide S2 readers (studyguide-next spec §6.2, §9, §10 S2 "SQL text").
// Every query is rendered with drizzle's real Postgres dialect and checked:
// each table it names (from/join) is filtered `<alias>.tenant_id = $n` with
// $n bound to the tenant id — regulation_courses directly AND through its
// regulations and courses joins. A fake db answers from in-memory rows; it
// proves the shaping only — Postgres never runs here (AGENTS.md, 7c4b260).

import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import {
  coversIntake,
  legacyTrackRedirect,
  loadCourseProgrammes,
  loadIndexProgrammes,
  loadProgramme,
  loadRegulation,
  programmesOn,
} from "./programmeData.js";

const TENANT_ID = 42;
const dialect = new PgDialect();
const NOW = new Date("2026-10-04T12:00:00Z");

function tenant(over = {}) {
  return {
    id: TENANT_ID,
    slug: "tudelft-ide",
    featureFlags: { studyguide: true, studyguideProgrammes: true, archiveRegulations: true, archiveOfferings: true },
    rulesConfig: {
      minTotalEC: 120,
      categoryMinimums: [{ category: "theme_dfi", min: 15, label: "DfI theme courses", tracks: ["DFI"] }],
    },
    displayConfig: { studyguide: { academicYear: "2026-27" } },
    ...over,
  };
}

// The tables a query names, with their aliases: `from x a` / `join x a`.
function tableAliases(text) {
  return [...text.matchAll(/\b(?:from|join)\s+([a-z_]+)\s+([a-z]+)\b/g)].map((m) => ({ table: m[1], alias: m[2] }));
}

// $n of every `<alias>.tenant_id = $n` in the text.
function tenantParams(text, alias) {
  return [...text.matchAll(new RegExp(`\\b${alias}\\.tenant_id = \\$(\\d+)`, "g"))].map((m) => Number(m[1]));
}

function fakeDb(answer) {
  const queries = [];
  return {
    queries,
    execute: async (q) => {
      const rendered = dialect.sqlToQuery(q);
      const text = rendered.sql.replace(/\s+/g, " ").trim();
      queries.push({ text, params: rendered.params });
      return { rows: answer(text, rendered.params) || [] };
    },
  };
}

const PROGRAMME = {
  id: 7,
  slug: "spd",
  name: "MSc Strategic Product Design",
  i18n: null,
  degree: "MSc",
  ects_total: 120,
  updated_at: new Date("2026-09-01T00:00:00Z"),
};

const REGULATIONS = [
  {
    id: 11,
    code: "TER-2026-27",
    status: "active",
    valid_from_year: 2026,
    valid_from_slot: 1,
    valid_to_year: null,
    valid_to_slot: null,
    rules: { minTotalEC: 120 },
    source_url: "https://example.org/ter",
    verified_at: new Date("2026-09-30T00:00:00Z"),
    updated_at: new Date("2026-09-02T00:00:00Z"),
  },
  {
    id: 12,
    code: "TER-2026-27-SPD2024",
    status: "active",
    valid_from_year: 2024,
    valid_from_slot: 1,
    valid_to_year: 2025,
    valid_to_slot: 4,
    rules: {
      categoryMinimums: [{ category: "theme_spd", min: 15, label: "SPD theme courses (choose 3)", tracks: ["SPD24"] }],
      legacyTrackCode: "SPD24",
    },
    source_url: null,
    verified_at: null,
    updated_at: new Date("2026-09-03T00:00:00Z"),
  },
  {
    id: 10,
    code: "TER-2023-24",
    status: "retired",
    valid_from_year: 2023,
    valid_from_slot: 1,
    valid_to_year: 2023,
    valid_to_slot: 4,
    rules: {},
    source_url: null,
    verified_at: "2024-01-15 00:00:00",
    updated_at: null,
  },
];

const REG_COURSE_ROWS = [
  {
    code: "SPD101",
    name: "Strategy studio",
    ec: 10,
    quarters: [1],
    span: 1,
    type: "core",
    category: null,
    tracks_codes: ["SPD", "SPD24"],
    tags: [],
    desc: "Studio.",
    assessment: "Project",
    reg_required: false,
    i18n: null,
    updated_at: new Date("2026-09-04T00:00:00Z"),
    role: "core",
    rc_category: null,
    groups: [],
    rc_updated_at: new Date("2026-09-05T00:00:00Z"),
    languages: null,
    assessment_types: null,
    lecturers: null,
    d_updated_at: null,
    has_blocks: false,
  },
  {
    code: "SPD210",
    name: "Brand futures",
    ec: 5,
    quarters: [3],
    span: 1,
    type: "elective",
    category: "theme_spd",
    tracks_codes: [],
    tags: [],
    desc: "Brands.",
    assessment: "",
    reg_required: false,
    i18n: { de: { name: "Markenzukunft" } },
    updated_at: new Date("2026-09-04T00:00:00Z"),
    role: "elective",
    rc_category: "theme_spd",
    groups: ["THEME"],
    rc_updated_at: new Date("2026-09-05T00:00:00Z"),
    languages: ["en"],
    assessment_types: ["project"],
    lecturers: [{ name: "Dr. A. Visser", role: "responsible" }],
    d_updated_at: new Date("2026-09-06T00:00:00Z"),
    has_blocks: true,
  },
];

let endedOn = null;
let TERM_UPDATED = null;

function curriculumAnswer(text, params) {
  if (text.includes("max(at.ends_on)")) return [{ ended_on: endedOn }];
  if (text.includes("from programmes p where") && text.includes("p.slug =")) {
    return params.includes("spd") ? [PROGRAMME] : [];
  }
  if (text.includes("from programmes p where")) return [PROGRAMME];
  if (text.includes("from regulations r where") && text.includes("r.code =")) {
    return REGULATIONS.filter((r) => params.includes(r.code));
  }
  if (text.includes("from regulations r where")) return REGULATIONS;
  if (text.includes("from tracks tr")) return [{ code: "SPD", name: "Strategic Product Design", i18n: null }];
  if (text.includes("from academic_terms at where")) {
    return [{ academic_year: 2026, slot: 1, label: "Q1 2026-27", updated_at: TERM_UPDATED }];
  }
  if (text.includes("from regulation_courses rc") && text.includes("join programmes p")) {
    return [
      { ...PROGRAMME, code: "TER-2026-27", status: "active", valid_from_year: 2026, valid_from_slot: 1, role: "core" },
      {
        ...PROGRAMME,
        code: "TER-2026-27-SPD2024",
        status: "active",
        valid_from_year: 2024,
        valid_from_slot: 1,
        valid_to_year: 2025,
        valid_to_slot: 4,
        role: "core",
      },
    ].map((r) => ({ ...r, category: null, groups: [], updated_at: new Date("2026-09-07T00:00:00Z") }));
  }
  if (text.includes("from regulation_courses rc")) return REG_COURSE_ROWS;
  if (text.includes("from course_offerings o")) {
    return [
      {
        academic_year: 2026,
        slot: 2,
        label: "Q2 2026-27",
        status: "confirmed",
        language: "en",
        lecturers: ["Dr. A. Visser", { name: "Prof. B. Jansen" }, { role: "x" }, ""],
        updated_at: new Date("2026-09-08T00:00:00Z"),
      },
    ];
  }
  throw new Error(`unexpected query: ${text}`);
}

async function everyQuery() {
  const db = fakeDb(curriculumAnswer);
  const t = tenant();
  await loadIndexProgrammes(db, t);
  await loadProgramme(db, t, "spd", NOW);
  await loadRegulation(db, t, "spd", "TER-2026-27-SPD2024", { slotCount: 4 });
  await loadCourseProgrammes(db, t, 99, NOW);
  return db.queries;
}

describe("SQL text: tenant isolation (§9 S2)", () => {
  it("every table every query names is filtered by its own tenant_id bound to the tenant", async () => {
    const queries = await everyQuery();
    // index 1, programme 4, regulation 4, course 2
    // index 1, programme 4, regulation 4, course 3
    expect(queries.length).toBe(12);
    for (const q of queries) {
      const tables = tableAliases(q.text);
      expect(tables.length, q.text).toBeGreaterThan(0);
      for (const { table, alias } of tables) {
        const ns = tenantParams(q.text, alias);
        expect(ns.length, `${table} ${alias} in: ${q.text}`).toBeGreaterThan(0);
        for (const n of ns) expect(q.params[n - 1], `${table} ${alias}`).toBe(TENANT_ID);
      }
    }
  });

  it("regulation_courses is filtered by rc.tenant_id and reached through tenant-scoped regulations and courses joins", async () => {
    const rcQueries = (await everyQuery()).filter((q) => q.text.includes("from regulation_courses rc"));
    expect(rcQueries).toHaveLength(2);
    for (const q of rcQueries) {
      expect(q.text).toMatch(/where rc\.tenant_id = \$\d+/);
      expect(q.text).toMatch(/join regulations r on r\.id = rc\.regulation_id and r\.tenant_id = \$\d+/);
      expect(q.text).toMatch(/join courses c on c\.id = rc\.course_id and c\.tenant_id = \$\d+/);
    }
  });

  it("names explicit columns only: no select *", async () => {
    for (const q of await everyQuery()) expect(q.text).not.toMatch(/select\s+(\w+\.)?\*/);
  });

  it("reads no student data", async () => {
    for (const q of await everyQuery()) {
      expect(q.text).not.toMatch(/\b(plans|plan_courses|memberships|users)\b/);
    }
  });
});

describe("programmesOn", () => {
  it("needs studyguideProgrammes, archiveRegulations and archiveOfferings, each strictly true", () => {
    expect(programmesOn(tenant())).toBe(true);
    for (const featureFlags of [
      {},
      { studyguideProgrammes: true },
      { archiveRegulations: true },
      { studyguideProgrammes: true, archiveRegulations: true },
      { studyguideProgrammes: true, archiveRegulations: true, archiveOfferings: false },
      { studyguideProgrammes: true, archiveOfferings: true },
      { studyguideProgrammes: true, archiveRegulations: true, archiveOfferings: "true" },
      { studyguideProgrammes: "true", archiveRegulations: true, archiveOfferings: true },
      { studyguideProgrammes: true, archiveRegulations: 1, archiveOfferings: true },
    ]) {
      expect(programmesOn(tenant({ featureFlags }))).toBe(false);
    }
    expect(programmesOn(null)).toBe(false);
  });
});

describe("coversIntake", () => {
  const r = (fy, fs, ty, ts) => ({ validFromYear: fy, validFromSlot: fs, validToYear: ty, validToSlot: ts });
  it("compares (year, slot) inclusively; null bounds are open", () => {
    expect(coversIntake(r(2026, 1, null, null), 2026, 1)).toBe(true);
    expect(coversIntake(r(2026, 2, null, null), 2026, 1)).toBe(false);
    expect(coversIntake(r(2024, 1, 2025, 4), 2026, 1)).toBe(false);
    expect(coversIntake(r(2024, 1, 2026, 1), 2026, 1)).toBe(true);
    expect(coversIntake(r(null, null, null, null), 1999, 1)).toBe(true);
    expect(coversIntake(r(null, null, 2025, 2), 2025, 3)).toBe(false);
  });
});

describe("loadIndexProgrammes", () => {
  it("lists active programmes without ids, i18n only when set", async () => {
    const db = fakeDb(curriculumAnswer);
    const { programmes, v } = await loadIndexProgrammes(db, tenant());
    expect(programmes).toEqual([{ slug: "spd", name: "MSc Strategic Product Design", degree: "MSc", ectsTotal: 120 }]);
    expect(v).toBe("2026-09-01T00:00:00.000Z");
    expect(db.queries[0].text).toContain("p.status = 'active'");
  });
});

describe("loadProgramme", () => {
  it("shapes the programme page: current regulation, every non-draft regulation, tracks", async () => {
    const data = await loadProgramme(fakeDb(curriculumAnswer), tenant(), "spd", NOW);
    expect(data.programme).toEqual({
      slug: "spd",
      name: "MSc Strategic Product Design",
      i18n: null,
      degree: "MSc",
      ectsTotal: 120,
    });
    expect(data.currentRegulation).toBe("TER-2026-27");
    expect(data.regulations.map((r) => [r.code, r.status])).toEqual([
      ["TER-2026-27", "active"],
      ["TER-2026-27-SPD2024", "active"],
      ["TER-2023-24", "retired"],
    ]);
    expect(data.regulations[0]).toEqual({
      code: "TER-2026-27",
      intakes: { from: { academicYear: 2026, slot: 1, label: "Q1 2026-27" }, to: null },
      status: "active",
      sourceUrl: "https://example.org/ter",
      verifiedAt: "2026-09-30",
    });
    // No term on record → the academic-year label; a string timestamp still yields its date.
    expect(data.regulations[1].intakes).toEqual({
      from: { academicYear: 2024, slot: 1, label: "2024-25" },
      to: { academicYear: 2025, slot: 4, label: "2025-26" },
    });
    expect(data.regulations[2].verifiedAt).toBe("2024-01-15");
    expect(data.tracks).toEqual([{ code: "SPD", name: "Strategic Product Design" }]);
    expect(data.v).toBe("2026-09-03T00:00:00.000Z");
    expect(JSON.stringify(data)).not.toMatch(/"id"|rules/);
  });

  it("the current regulation follows the tenant's academic year", async () => {
    const pinned = tenant({ displayConfig: { studyguide: { academicYear: "2025-26" } } });
    const data = await loadProgramme(fakeDb(curriculumAnswer), pinned, "spd", NOW);
    expect(data.currentRegulation).toBe("TER-2026-27-SPD2024");
  });

  it("null for an unknown programme, without further queries", async () => {
    const db = fakeDb(curriculumAnswer);
    expect(await loadProgramme(db, tenant(), "nope", NOW)).toBeNull();
    expect(db.queries).toHaveLength(1);
  });
});

describe("loadRegulation", () => {
  it("groups the regulation's courses by its own rules, role and category", async () => {
    const data = await loadRegulation(fakeDb(curriculumAnswer), tenant(), "spd", "TER-2026-27-SPD2024", {
      slotCount: 4,
    });
    expect(data.programme).toEqual({ slug: "spd", name: "MSc Strategic Product Design", i18n: null });
    expect(data.regulation).toEqual({
      code: "TER-2026-27-SPD2024",
      intakes: {
        from: { academicYear: 2024, slot: 1, label: "2024-25" },
        to: { academicYear: 2025, slot: 4, label: "2025-26" },
      },
      status: "active",
      sourceUrl: null,
      verifiedAt: null,
      totalEc: 120,
    });
    expect(data.groups.map((g) => [g.key, g.label, g.minEc, g.kind])).toEqual([
      ["core", "Compulsory courses", null, "compulsory"],
      ["theme_spd", "SPD theme courses (choose 3)", 15, "elective"],
    ]);
    const row = data.groups[1].courses[0];
    expect(row).toMatchObject({
      code: "SPD210",
      role: "elective",
      category: "theme_spd",
      groups: ["THEME"],
      lecturers: ["Dr. A. Visser"],
      languages: ["en"],
      hasText: true,
      runsIn: [3],
      i18n: { de: { name: "Markenzukunft" } },
    });
    expect(data.groups[0].courses[0]).not.toHaveProperty("category");
    expect(data.v).toBe("2026-09-06T00:00:00.000Z");
  });

  it("falls back to the tenant's rules for keys the regulation does not hold", async () => {
    const data = await loadRegulation(fakeDb(curriculumAnswer), tenant(), "spd", "TER-2026-27", { slotCount: 4 });
    // TER-2026-27 holds minTotalEC only; the tenant's minimum is track-scoped to DFI, so no theme group.
    expect(data.regulation.totalEc).toBe(120);
    expect(data.groups.map((g) => g.key)).toEqual(["core", "free"]);
  });

  it("null for an unknown programme or regulation code", async () => {
    expect(await loadRegulation(fakeDb(curriculumAnswer), tenant(), "nope", "TER-2026-27", {})).toBeNull();
    expect(await loadRegulation(fakeDb(curriculumAnswer), tenant(), "spd", "TER-1999", {})).toBeNull();
  });
});

describe("loadCourseProgrammes", () => {
  it("lists only regulations current this academic year, and the coming offerings with lecturer names", async () => {
    const db = fakeDb(curriculumAnswer);
    const { partOf, offerings, updatedAt } = await loadCourseProgrammes(db, tenant(), 99, NOW);
    expect(partOf).toEqual([
      {
        programme: { slug: "spd", name: "MSc Strategic Product Design" },
        regulation: { code: "TER-2026-27", current: true },
        role: "core",
        category: null,
        groups: [],
      },
    ]);
    expect(offerings).toEqual([
      {
        term: { academicYear: 2026, slot: 2, label: "Q2 2026-27" },
        status: "confirmed",
        language: "en",
        lecturers: ["Dr. A. Visser", "Prof. B. Jansen"],
      },
    ]);
    // per partOf row: rc, r, p; per offering: o, at; the ended-term boundary
    expect(updatedAt).toHaveLength(2 * 3 + 2 + 1);
    const offeringsQuery = db.queries.find(
      (q) => q.text.includes("from course_offerings o") && !q.text.includes("max(at.ends_on)")
    );
    expect(offeringsQuery.text).toContain("(at.academic_year, at.slot) >= ($");
    expect(offeringsQuery.text).toContain("at.ends_on is null or at.ends_on >= current_date");
    expect(offeringsQuery.params).toEqual([TENANT_ID, TENANT_ID, 99, 2026, 6]);
  });
});

describe("legacyTrackRedirect", () => {
  const MAP = {
    DFI: "programme/dfi",
    SPD24: "programme/spd/regulation/TER-2026-27-SPD2024",
    BAD: "https://evil.example/x",
    UP: "programme/../admin",
  };
  const ide = (flags) => tenant({ featureFlags: flags, displayConfig: { studyguide: { legacyTrackRedirects: MAP } } });
  const ON = { studyguideProgrammes: true, archiveRegulations: true, archiveOfferings: true };

  it("answers the mapped path while programmesOn", () => {
    expect(legacyTrackRedirect(ide(ON), "DFI")).toBe("programme/dfi");
    expect(legacyTrackRedirect(ide(ON), "SPD24")).toBe("programme/spd/regulation/TER-2026-27-SPD2024");
  });

  it("is null when either flag is off, the code is unmapped, inherited, or the path is not a guide path", () => {
    expect(legacyTrackRedirect(ide({ studyguideProgrammes: true }), "DFI")).toBeNull();
    expect(legacyTrackRedirect(ide({ archiveRegulations: true }), "DFI")).toBeNull();
    expect(legacyTrackRedirect(ide({ ...ON, archiveOfferings: false }), "DFI")).toBeNull();
    expect(legacyTrackRedirect(ide(ON), "IPD")).toBeNull();
    expect(legacyTrackRedirect(ide(ON), "constructor")).toBeNull();
    expect(legacyTrackRedirect(ide(ON), "__proto__")).toBeNull();
    expect(legacyTrackRedirect(ide(ON), "BAD")).toBeNull();
    expect(legacyTrackRedirect(ide(ON), "UP")).toBeNull();
    expect(legacyTrackRedirect(tenant(), "DFI")).toBeNull();
  });
});

// tenant-guard on S2: every row that shapes a response moves its `v` (ETag).
describe("freshness: v moves with every row behind the response", () => {
  const PART = {
    ...PROGRAMME,
    code: "TER-2026-27",
    status: "active",
    valid_from_year: 2026,
    valid_from_slot: 1,
    role: "core",
    category: null,
    groups: [],
    updated_at: new Date("2026-09-01T00:00:00Z"),
    r_updated_at: new Date("2026-09-01T00:00:00Z"),
    p_updated_at: new Date("2026-09-01T00:00:00Z"),
  };
  const courseV = async (over = {}, ended = null) => {
    endedOn = ended;
    const db = fakeDb((text, params) => {
      if (text.includes("join programmes p")) return [{ ...PART, ...over }];
      if (text.includes("from course_offerings o") && !text.includes("max(")) return [];
      return curriculumAnswer(text, params);
    });
    const { updatedAt } = await loadCourseProgrammes(db, tenant(), 99, NOW);
    endedOn = null;
    return updatedAt
      .filter(Boolean)
      .map((d) => new Date(d).getTime())
      .reduce((a, b) => Math.max(a, b), 0);
  };

  it("course: a programme rename or a regulation change moves it", async () => {
    const base = await courseV();
    expect(await courseV({ p_updated_at: new Date("2026-10-01T00:00:00Z") })).toBeGreaterThan(base);
    expect(await courseV({ r_updated_at: new Date("2026-10-01T00:00:00Z") })).toBeGreaterThan(base);
  });

  it("course: the day a term ends, its end moves v (the 304 breaks)", async () => {
    const base = await courseV();
    expect(await courseV({}, "2026-10-02")).toBe(Date.parse("2026-10-03T00:00:00Z"));
    expect(await courseV({}, new Date("2026-10-02T00:00:00Z"))).toBe(Date.parse("2026-10-03T00:00:00Z"));
    expect(await courseV({}, "2026-10-02")).toBeGreaterThan(base);
    const q = [];
    const db = fakeDb((text, params) => {
      q.push({ text, params });
      return curriculumAnswer(text, params);
    });
    await loadCourseProgrammes(db, tenant(), 99, NOW);
    const ended = db.queries.find((x) => x.text.includes("max(at.ends_on)"));
    expect(ended.text).toContain("at.ends_on < current_date");
    expect(ended.params).toEqual([TENANT_ID, TENANT_ID, 99, 2026]);
  });

  it("course: offerings carry their term's updated_at", async () => {
    const db = fakeDb(curriculumAnswer);
    await loadCourseProgrammes(db, tenant(), 99, NOW);
    expect(db.queries.find((x) => x.text.includes("o.lecturers")).text).toContain("at.updated_at as at_updated_at");
  });

  it("programme and regulation: an academic-term relabel moves v", async () => {
    TERM_UPDATED = null;
    const p0 = (await loadProgramme(fakeDb(curriculumAnswer), tenant(), "spd", NOW)).v;
    const r0 = (await loadRegulation(fakeDb(curriculumAnswer), tenant(), "spd", "TER-2026-27", {})).v;
    TERM_UPDATED = new Date("2026-10-01T00:00:00Z");
    expect((await loadProgramme(fakeDb(curriculumAnswer), tenant(), "spd", NOW)).v).toBe("2026-10-01T00:00:00.000Z");
    expect((await loadRegulation(fakeDb(curriculumAnswer), tenant(), "spd", "TER-2026-27", {})).v).toBe(
      "2026-10-01T00:00:00.000Z"
    );
    expect(p0).not.toBe("2026-10-01T00:00:00.000Z");
    expect(r0).not.toBe("2026-10-01T00:00:00.000Z");
    TERM_UPDATED = null;
  });

  it("pages serve only active and retired rows", async () => {
    const db = fakeDb(curriculumAnswer);
    await loadProgramme(db, tenant(), "spd", NOW);
    await loadRegulation(db, tenant(), "spd", "TER-2026-27", {});
    const pageReads = db.queries.filter(
      (x) => x.text.includes("p.slug =") || x.text.includes("from regulations r where")
    );
    expect(pageReads).toHaveLength(4);
    for (const x of pageReads) {
      expect(x.text).toMatch(/status in \('active', 'retired'\)/);
      expect(x.text).not.toContain("<> 'draft'");
    }
  });
});

// Archive merge-time trap (Mode C rows 1-2): once regulationRulesOf becomes
// rulesResolve.js mergeRuleSources, legacyTrackCode is stripped from the
// merged rules. A regulation that holds ONLY its legacyTrackCode falls back to
// the tenant's track-scoped minimums, which must still be scoped to that
// track — this fails if the scoping code stops finding legacyTrackCode.
describe("regulation scoped by its legacyTrackCode when its rules fall back to the tenant's", () => {
  it("shows only the minimums that apply to the regulation's track", async () => {
    const scoped = tenant({
      rulesConfig: {
        minTotalEC: 120,
        categoryMinimums: [
          { category: "theme_dfi", min: 15, label: "DfI theme", tracks: ["DFI"] },
          { category: "theme_spd", min: 15, label: "SPD theme", tracks: ["SPD24"] },
          { category: "thesis", min: 30, max: 30, label: "Thesis" },
        ],
      },
    });
    const regulation = { ...REGULATIONS[1], rules: { legacyTrackCode: "SPD24" } };
    const rows = [
      { ...REG_COURSE_ROWS[1], code: "SPD210", rc_category: "theme_spd" },
      { ...REG_COURSE_ROWS[1], code: "DFI300", rc_category: "theme_dfi" },
    ];
    const db = fakeDb((text, params) => {
      if (text.includes("from regulations r where") && text.includes("r.code =")) return [regulation];
      if (text.includes("from regulation_courses rc")) return rows;
      return curriculumAnswer(text, params);
    });
    const data = await loadRegulation(db, scoped, "spd", "TER-2026-27-SPD2024", { slotCount: 4 });
    expect(data.groups.map((g) => [g.key, g.courses.map((c) => c.code)])).toEqual([
      ["theme_spd", ["SPD210"]],
      ["free", ["DFI300"]],
    ]);
  });
});
