// H1.3 guard (docs/plans/2026-10-04-hardening-h1-spec.md §7, §11): no bare
// drizzle read of the tables whose schema keeps growing.
//
// A bare `.select().from(t)`, `.selectDistinct().from(t)`, `.returning()` or a
// relational `db.query.<t>` read makes drizzle name every column DECLARED in
// db/schema.js. One column declared before its migration reached production
// then 500s every such read of that table — the 2026-08-19
// (`memberships.track_code`) and 2026-08-28 (`tenants.mcp_public`, through
// api/_lib/tenant.js on every route) outages. The reads use the explicit maps
// in db/columns.js instead.
//
// Limit: this protects SELECT and RETURNING only. A drizzle INSERT still names
// every declared column, so "migration before declaration" and the preship
// schema-drift gate stay mandatory.
//
// Source-level on purpose, like routeErrorScope.test.js: every handler suite
// mocks the db, so a green suite cannot see which columns a query names.
//
// Run with: npx vitest run api/_lib/explicitColumns.test.js

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import {
  API_KEY_LIST_COLUMNS,
  API_KEY_USAGE_COLUMNS,
  CALENDAR_FEED_COLUMNS,
  CAMPUS_ROOM_COLUMNS,
  COURSE_COLUMNS,
  COURSE_ROW_COLUMNS,
  EXTERNAL_ID_COLUMNS,
  INTEGRATION_CONNECTION_COLUMNS,
  INTEGRATION_RUN_COLUMNS,
  INTEGRATION_RUN_SUMMARY_COLUMNS,
  MEMBERSHIP_COLUMNS,
  PERSONAL_CALENDAR_EVENT_COLUMNS,
  PERSONAL_CALENDAR_SOURCE_COLUMNS,
  PLAN_COLUMNS,
  PLAN_COURSE_COLUMNS,
  PROFILE_COLUMNS,
  TENANT_COLUMNS,
  TIMETABLE_EXAM_COLUMNS,
  TIMETABLE_PLAN_SETTINGS_COLUMNS,
  TIMETABLE_SESSION_COLUMNS,
  TIMETABLE_TERM_COLUMNS,
  TRACK_COLUMNS,
} from "../../db/columns.js";
import * as schema from "../../db/schema.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── Which tables are guarded ─────────────────────────────────────────────────
// By SQL name, so a timetable_* table declared later is guarded on arrival.
const GUARDED_SQL_NAMES = new Set([
  "tenants",
  "memberships",
  "plans",
  "plan_courses",
  "courses",
  "tracks",
  "profiles",
  "calendar_feeds",
  "integration_connections",
  "integration_runs",
  "external_ids",
  "campus_rooms",
  "personal_calendar_sources",
  "personal_calendar_events",
  "api_keys",
  "api_key_usage_daily",
]);
const isGuardedSqlName = (name) => GUARDED_SQL_NAMES.has(name) || name.startsWith("timetable_");

const TABLES = new Map(); // schema export name → SQL table name
for (const [key, value] of Object.entries(schema)) {
  if (is(value, PgTable)) TABLES.set(key, getTableName(value));
}
const GUARDED = new Set([...TABLES].filter(([, sqlName]) => isGuardedSqlName(sqlName)).map(([key]) => key));

// Applied history: these migrations ran on production long ago and are never
// re-run against today's schema, so editing them would rewrite the record of
// what ran. Each entry must still match a finding (a stale entry fails below).
const FROZEN = [
  { file: "scripts/migrations/0002-module-columns.js", table: "tenants", reason: "applied migration, history" },
  { file: "scripts/migrations/0003-column-deadline.js", table: "tenants", reason: "applied migration, history" },
  { file: "scripts/migrations/0005-tum-de-backfill.js", table: "tenants", reason: "applied migration, history" },
  {
    file: "scripts/migrations/0006-thesis-category-minimum.js",
    table: "tenants",
    reason: "applied migration, history",
  },
];

// ── Scanner ──────────────────────────────────────────────────────────────────

/**
 * Comments become spaces and string/template contents become spaces (quotes
 * kept), with every offset and newline preserved, so a match index maps back
 * to the original line and a paren inside a string cannot unbalance a chain.
 * Template `${…}` bodies stay code.
 */
function maskSource(src) {
  const out = src.split("");
  const blank = (i) => {
    if (out[i] !== "\n") out[i] = " ";
  };
  const templateDepth = []; // brace depth at which each open `${` resumes its template
  let braces = 0;
  let i = 0;
  const n = src.length;
  const scanString = (quote) => {
    i++;
    while (i < n && src[i] !== quote) {
      if (src[i] === "\\") {
        blank(i);
        i++;
      }
      if (i < n) blank(i);
      i++;
    }
    i++;
  };
  const scanTemplate = () => {
    // i is just past the opening backtick or a closing `}` of `${…}`
    while (i < n) {
      if (src[i] === "\\") {
        blank(i);
        blank(i + 1);
        i += 2;
      } else if (src[i] === "`") {
        i++;
        return;
      } else if (src[i] === "$" && src[i + 1] === "{") {
        blank(i);
        i += 2;
        templateDepth.push(braces);
        braces++;
        return;
      } else {
        blank(i);
        i++;
      }
    }
  };
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      while (i < n && src[i] !== "\n") blank(i++);
    } else if (ch === "/" && next === "*") {
      blank(i++);
      blank(i++);
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) blank(i++);
      blank(i++);
      blank(i++);
    } else if (ch === '"' || ch === "'") {
      scanString(ch);
    } else if (ch === "`") {
      i++;
      scanTemplate();
    } else if (ch === "{") {
      braces++;
      i++;
    } else if (ch === "}") {
      braces--;
      i++;
      if (templateDepth.length && templateDepth[templateDepth.length - 1] === braces) {
        templateDepth.pop();
        scanTemplate();
      }
    } else {
      i++;
    }
  }
  return out.join("");
}

const OPEN = { ")": "(", "]": "[", "}": "{" };
const CLOSE = { "(": ")", "[": "]", "{": "}" };

/** Index of the bracket closing the one at `start`, or -1. */
function matchForward(text, start) {
  const stack = [];
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (CLOSE[ch]) stack.push(CLOSE[ch]);
    else if (OPEN[ch]) {
      if (stack.pop() !== ch) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/** Index of the bracket opening the one at `end`, or -1. */
function matchBackward(text, end) {
  const stack = [];
  for (let i = end; i >= 0; i--) {
    const ch = text[i];
    if (OPEN[ch]) stack.push(OPEN[ch]);
    else if (CLOSE[ch]) {
      if (stack.pop() !== ch) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/**
 * Names that resolve to a schema table in this file: `const T = schema.x`,
 * `const T = () => schema.x`, a named import from db/schema.js, and
 * `const s = schema` (then `s.x`). Each name keeps every definition with its
 * offset, so two functions reusing `T` for different tables resolve to the
 * nearest preceding one.
 */
function collectAliases(masked, src) {
  const aliases = new Map();
  const add = (name, table, at) => {
    if (!aliases.has(name)) aliases.set(name, []);
    aliases.get(name).push({ table, at });
  };
  const schemaNames = new Set(["schema"]);
  for (const m of masked.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*schema\s*;/g)) schemaNames.add(m[1]);
  const schemaRef = [...schemaNames].join("|");
  const aliasRe = new RegExp(
    `\\b(?:const|let|var)\\s+(\\w+)\\s*=\\s*(?:\\(\\s*\\)\\s*=>\\s*)?(?:${schemaRef})\\.(\\w+)\\s*[;,\\n]`,
    "g"
  );
  for (const m of masked.matchAll(aliasRe)) add(m[1], m[2], m.index);
  // Named imports from db/schema.js (module specifiers are masked, so read the original).
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["'][./]*\/?db\/schema(?:\.js)?["']/g)) {
    for (const part of m[1].split(",")) {
      const [orig, local] = part.split(/\s+as\s+/).map((s) => s.trim());
      if (orig) add(local || orig, orig, -1);
    }
  }
  return { aliases, schemaNames };
}

/** Schema export name for a `.from(...)`/`.insert(...)` argument, or null (unresolvable). */
function resolveTarget(arg, at, { aliases, schemaNames }) {
  const expr = arg.trim();
  let m = expr.match(/^(\w+)\.(\w+)$/);
  if (m && schemaNames.has(m[1])) return TABLES.has(m[2]) ? m[2] : null;
  m = expr.match(/^(\w+)(\(\s*\))?$/);
  if (m && aliases.has(m[1])) {
    const defs = aliases.get(m[1]).filter((d) => d.at < at);
    const def = defs[defs.length - 1];
    return def && TABLES.has(def.table) ? def.table : null;
  }
  return null;
}

/** The argument text of the call whose name ends right before `open` (the `(`). */
function argAt(masked, open) {
  const close = matchForward(masked, open);
  return close === -1 ? null : masked.slice(open + 1, close);
}

/** Walk a call chain backward from `pos` to its `.insert/.update/.delete(X)` head. */
function chainHead(masked, pos) {
  let i = pos - 1;
  for (;;) {
    while (i >= 0 && /\s/.test(masked[i])) i--;
    if (masked[i] !== ")") return null;
    const open = matchBackward(masked, i);
    if (open === -1) return null;
    let j = open - 1;
    while (j >= 0 && /\s/.test(masked[j])) j--;
    const end = j + 1;
    while (j >= 0 && /\w/.test(masked[j])) j--;
    const name = masked.slice(j + 1, end);
    if (!name) return null;
    let k = j;
    while (k >= 0 && /\s/.test(masked[k])) k--;
    if (masked[k] !== ".") return null;
    if (name === "insert" || name === "update" || name === "delete") {
      return { verb: name, arg: masked.slice(open + 1, i) };
    }
    i = k - 1;
  }
}

/** The first top-level argument of every `.xJoin(T, …)` call chained after the call opening at `open`. */
function joinedTargets(masked, open) {
  const out = [];
  let close = matchForward(masked, open);
  while (close !== -1) {
    const next = masked.slice(close + 1).match(/^\s*\.\s*(\w+)\s*\(/);
    if (!next) break;
    const callOpen = close + 1 + next[0].length - 1;
    if (/^(inner|left|right|full|cross)Join$/.test(next[1])) {
      const args = argAt(masked, callOpen) ?? "";
      let depth = 0;
      let cut = args.length;
      for (let i = 0; i < args.length; i++) {
        const ch = args[i];
        if (ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ")" || ch === "]" || ch === "}") depth--;
        else if (ch === "," && depth === 0) {
          cut = i;
          break;
        }
      }
      out.push({ index: close + 1, arg: args.slice(0, cut) });
    }
    close = matchForward(masked, callOpen);
  }
  return out;
}

/**
 * Every bare read in `src`: `{ line, kind, table }`, where `table` is the
 * schema export name or null when the target could not be resolved.
 */
function scanSource(src) {
  const masked = maskSource(src);
  const ctx = collectAliases(masked, src);
  const lineOf = (index) => src.slice(0, index).split("\n").length;
  const found = [];
  for (const m of masked.matchAll(/\.(select|selectDistinct|returning)\s*\(\s*\)/g)) {
    const kind = m[1];
    const after = m.index + m[0].length;
    let table = null;
    if (kind === "returning") {
      const head = chainHead(masked, m.index);
      if (head) table = resolveTarget(head.arg, m.index, ctx);
    } else {
      const from = masked.slice(after).match(/^\s*\.from\s*\(/);
      if (from) {
        const open = after + from[0].length - 1;
        const arg = argAt(masked, open);
        if (arg !== null) table = resolveTarget(arg, m.index, ctx);
        // A bare select also lists every declared column of each joined table.
        for (const join of joinedTargets(masked, open)) {
          found.push({ line: lineOf(join.index), kind: "join", table: resolveTarget(join.arg, m.index, ctx) });
        }
      }
    }
    found.push({ line: lineOf(m.index), kind, table });
  }
  for (const m of masked.matchAll(/\.query\s*\.\s*(\w+)\s*\.\s*find(?:Many|First)\s*\(/g)) {
    found.push({ line: lineOf(m.index), kind: "query", table: TABLES.has(m[1]) ? m[1] : null });
  }
  return found;
}

/** A finding the guard rejects: a guarded table, or a target it cannot resolve (fail closed). */
const isViolation = (f) => f.table === null || GUARDED.has(f.table);

function sourceFiles(dir, exts) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "__tests__") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (relative(ROOT, full) === join("scripts", "archive")) continue;
      out.push(...sourceFiles(full, exts));
    } else if (exts.some((e) => entry.name.endsWith(e)) && !/\.test\.(m?js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

// ── Self-test: the scanner on fixtures ───────────────────────────────────────

describe("explicit-column scanner (fixtures)", () => {
  const tables = (src) => scanSource(src).map((f) => [f.kind, f.table]);

  it("flags a guarded table joined into a bare select, not only the .from() target", () => {
    const src = "await db.select().from(schema.submissions).innerJoin(schema.plans, eq(a, b)).where(x);";
    expect(tables(src)).toEqual([
      ["join", "plans"],
      ["select", "submissions"],
    ]);
    expect(scanSource(src).some(isViolation)).toBe(true);
  });

  it("resolves schema.<t> through a multi-line chain", () => {
    const src = "const rows = await db\n  .select()\n  .from(schema.tenants)\n  .where(x);";
    expect(scanSource(src)).toEqual([{ line: 2, kind: "select", table: "tenants" }]);
  });

  it("resolves `const T = () => schema.x` and `const T = schema.x` aliases, nearest definition wins", () => {
    const src = [
      "const T = () => schema.timetableTerms;",
      "await db.select().from(T()).where(eq(T().id, 1));",
      "function f() {",
      "  const T = schema.tracks;",
      "  return db.selectDistinct().from(T);",
      "}",
    ].join("\n");
    expect(tables(src)).toEqual([
      ["select", "timetableTerms"],
      ["selectDistinct", "tracks"],
    ]);
  });

  it("resolves returning() through insert/update/delete chains", () => {
    const src = [
      "await db.insert(schema.plans).values({ a: 1 }).onConflictDoUpdate({ target: x, set: { b: sql`now()` } }).returning();",
      "await db.update(schema.memberships).set({ role: 'admin' }).where(eq(a, b)).returning();",
      "await db.delete(schema.users).where(eq(a, b)).returning();",
    ].join("\n");
    expect(tables(src)).toEqual([
      ["returning", "plans"],
      ["returning", "memberships"],
      ["returning", "users"],
    ]);
  });

  it("resolves a named import from db/schema.js and a `const s = schema` alias", () => {
    const src = [
      'import { courses as C } from "../../db/schema.js";',
      "const s = schema;",
      "db.select().from(C);",
      "db.select().from(s.profiles);",
    ].join("\n");
    expect(tables(src)).toEqual([
      ["select", "courses"],
      ["select", "profiles"],
    ]);
  });

  it("ignores comments, strings and explicit maps", () => {
    const src = [
      "// db.select().from(schema.tenants)",
      "/* db.select().from(schema.plans) */",
      'const s = "db.select().from(schema.courses)";',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a template literal is the fixture
      "const t = `x ${db.select({ id: schema.plans.id }).from(schema.plans)} .returning()`;",
      "db.select(TENANT_COLUMNS).from(schema.tenants);",
      "db.insert(schema.plans).values(v).returning({ id: schema.plans.id });",
    ].join("\n");
    expect(scanSource(src)).toEqual([]);
  });

  it("fails closed on a target it cannot resolve", () => {
    const src = ["db.select().from(sub);", "db.select().from(pickTable());", "x.returning();"].join("\n");
    const found = scanSource(src);
    expect(found.map((f) => f.table)).toEqual([null, null, null]);
    expect(found.every(isViolation)).toBe(true);
  });

  it("flags relational db.query reads, but not req.query", () => {
    const src = "await db.query.memberships.findFirst({}); const t = req.query.tenant;";
    expect(tables(src)).toEqual([["query", "memberships"]]);
  });

  it("treats an unguarded table as allowed and every scoped table as guarded", () => {
    expect(isViolation({ table: "incidents" })).toBe(false);
    for (const t of [
      "tenants",
      "memberships",
      "plans",
      "planCourses",
      "courses",
      "tracks",
      "profiles",
      "timetableTerms",
      "timetableSessions",
      "timetableExams",
      "timetablePlanSettings",
      "calendarFeeds",
      "integrationConnections",
      "integrationRuns",
      "externalIds",
      "campusRooms",
      "personalCalendarSources",
      "personalCalendarEvents",
      "apiKeys",
      "apiKeyUsageDaily",
    ]) {
      expect(isViolation({ table: t }), t).toBe(true);
    }
  });
});

// ── The guard ────────────────────────────────────────────────────────────────

describe("no bare reads of the guarded tables in api/ and scripts/", () => {
  const files = [
    ...sourceFiles(join(ROOT, "api"), [".js", ".mjs"]),
    ...sourceFiles(join(ROOT, "scripts"), [".js", ".mjs"]),
  ];
  const findings = files.flatMap((path) => {
    const file = relative(ROOT, path).split("\\").join("/");
    return scanSource(readFileSync(path, "utf8")).map((f) => ({ file, ...f }));
  });
  const frozen = (f) => FROZEN.some((a) => a.file === f.file && a.table === f.table);

  it("scans the source tree", () => {
    // Guards the guard: an empty walk would pass vacuously.
    expect(files.length).toBeGreaterThan(100);
    expect(findings.length).toBeGreaterThan(20);
  });

  it("finds no bare select/selectDistinct/returning/db.query read of a guarded or unresolvable table", () => {
    const bad = findings
      .filter((f) => isViolation(f) && !frozen(f))
      .map(
        (f) =>
          `${f.file}:${f.line} ${f.kind === "query" ? "db.query" : `.${f.kind}()`} on ${f.table ?? "<unresolvable target>"}`
      );
    expect(bad, "use an explicit column map from db/columns.js (see the header of this file)").toEqual([]);
  });

  it("every frozen allowlist entry still matches a finding", () => {
    for (const entry of FROZEN) {
      expect(
        findings.some((f) => f.file === entry.file && f.table === entry.table),
        `${entry.file} (${entry.table}) is allowlisted but no longer has a bare read — drop the entry`
      ).toBe(true);
    }
  });
});

// ── The maps ─────────────────────────────────────────────────────────────────

describe("db/columns.js maps", () => {
  const MAPS = {
    TENANT_COLUMNS: [TENANT_COLUMNS, schema.tenants],
    MEMBERSHIP_COLUMNS: [MEMBERSHIP_COLUMNS, schema.memberships],
    PLAN_COLUMNS: [PLAN_COLUMNS, schema.plans],
    PLAN_COURSE_COLUMNS: [PLAN_COURSE_COLUMNS, schema.planCourses],
    COURSE_COLUMNS: [COURSE_COLUMNS, schema.courses],
    COURSE_ROW_COLUMNS: [COURSE_ROW_COLUMNS, schema.courses],
    TRACK_COLUMNS: [TRACK_COLUMNS, schema.tracks],
    PROFILE_COLUMNS: [PROFILE_COLUMNS, schema.profiles],
    TIMETABLE_TERM_COLUMNS: [TIMETABLE_TERM_COLUMNS, schema.timetableTerms],
    TIMETABLE_SESSION_COLUMNS: [TIMETABLE_SESSION_COLUMNS, schema.timetableSessions],
    TIMETABLE_EXAM_COLUMNS: [TIMETABLE_EXAM_COLUMNS, schema.timetableExams],
    TIMETABLE_PLAN_SETTINGS_COLUMNS: [TIMETABLE_PLAN_SETTINGS_COLUMNS, schema.timetablePlanSettings],
    CALENDAR_FEED_COLUMNS: [CALENDAR_FEED_COLUMNS, schema.calendarFeeds],
    INTEGRATION_CONNECTION_COLUMNS: [INTEGRATION_CONNECTION_COLUMNS, schema.integrationConnections],
    INTEGRATION_RUN_COLUMNS: [INTEGRATION_RUN_COLUMNS, schema.integrationRuns],
    INTEGRATION_RUN_SUMMARY_COLUMNS: [INTEGRATION_RUN_SUMMARY_COLUMNS, schema.integrationRuns],
    EXTERNAL_ID_COLUMNS: [EXTERNAL_ID_COLUMNS, schema.externalIds],
    CAMPUS_ROOM_COLUMNS: [CAMPUS_ROOM_COLUMNS, schema.campusRooms],
    PERSONAL_CALENDAR_SOURCE_COLUMNS: [PERSONAL_CALENDAR_SOURCE_COLUMNS, schema.personalCalendarSources],
    PERSONAL_CALENDAR_EVENT_COLUMNS: [PERSONAL_CALENDAR_EVENT_COLUMNS, schema.personalCalendarEvents],
    API_KEY_LIST_COLUMNS: [API_KEY_LIST_COLUMNS, schema.apiKeys],
    API_KEY_USAGE_COLUMNS: [API_KEY_USAGE_COLUMNS, schema.apiKeyUsageDaily],
  };
  // Narrower than the row by design (the catalogue shape; no secret; no preview).
  // Personal calendar maps: no URL ciphertext/fingerprint, no uid_hash (C4/C3).
  const NARROW_MAPS = new Set([
    "COURSE_COLUMNS",
    "INTEGRATION_CONNECTION_COLUMNS",
    "INTEGRATION_RUN_SUMMARY_COLUMNS",
    "PERSONAL_CALENDAR_SOURCE_COLUMNS",
    "PERSONAL_CALENDAR_EVENT_COLUMNS",
    "API_KEY_LIST_COLUMNS",
  ]);

  it.each(Object.entries(MAPS))("%s maps each key to that table's own column, in declaration order", (name, [
    map,
    table,
  ]) => {
    expect(map, `${name} is not exported from db/columns.js`).toBeTruthy();
    const declared = getTableColumns(table);
    const declaredOrder = Object.keys(declared);
    for (const [key, col] of Object.entries(map)) {
      expect(col, `${name}.${key}`).toBe(declared[key]);
    }
    const positions = Object.keys(map).map((k) => declaredOrder.indexOf(k));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  // Byte-identical proof: a full map makes drizzle emit exactly the SQL the bare
  // read it replaced emitted, so the rows (and the JSON and the Redis-cached
  // tenant built from them) cannot differ. COURSE_COLUMNS is the catalogue
  // shape and narrower by design; every other map is the whole row.
  //
  // When a column is DECLARED on one of these tables, this fails on purpose.
  // Do not add the key to the map until its migration is on production — list
  // it in DECLARED_NOT_YET_MAPPED (with the migration number) instead, and move
  // it into the map in a later change.
  const DECLARED_NOT_YET_MAPPED = {};
  const proxyDb = drizzle(async () => ({ rows: [] }));

  it.each(
    Object.entries(MAPS).filter(([name]) => !NARROW_MAPS.has(name))
  )("%s names every declared column, and the same SQL as a bare select", (name, [map, table]) => {
    const pending = DECLARED_NOT_YET_MAPPED[name] || [];
    const expected = Object.keys(getTableColumns(table)).filter((k) => !pending.includes(k));
    expect(Object.keys(map), `${name}: a declared column is missing from the map`).toEqual(expected);
    if (pending.length === 0) {
      expect(proxyDb.select(map).from(table).toSQL().sql).toBe(proxyDb.select().from(table).toSQL().sql);
    }
  });

  // The key lists, spelled out: adding a column to a map is a visible diff here,
  // and it must only happen once that column's migration is on production.
  it("key lists", () => {
    const keys = Object.fromEntries(Object.entries(MAPS).map(([name, [map]]) => [name, Object.keys(map)]));
    expect(keys).toEqual({
      TENANT_COLUMNS: [
        "id",
        "slug",
        "name",
        "branding",
        "rulesConfig",
        "featureFlags",
        "displayConfig",
        "createdAt",
        "coordinatorEnabled",
        "coordinatorTokenHash",
        "coordinatorTokenPrevHash",
        "coordinatorTokenExpiresAt",
        "coordinatorTokenPrevExpiresAt",
        "coordinatorCacheJson",
        "coordinatorCacheAt",
        "semesterStartAt",
        "digestCacheText",
        "digestCacheAt",
        "mcpPublic",
      ],
      MEMBERSHIP_COLUMNS: ["userId", "tenantId", "role", "trackCode", "createdAt", "intake", "intakeSetAt"],
      PLAN_COLUMNS: [
        "id",
        "userId",
        "tenantId",
        "trackCode",
        "profileCode",
        "ambitionCode",
        "ambitionDetail",
        "name",
        "activeVariant",
        "interests",
        "ambitions",
        "skills",
        "state",
        "createdAt",
        "updatedAt",
      ],
      PLAN_COURSE_COLUMNS: [
        "id",
        "planId",
        "courseCode",
        "variant",
        "assignedQ",
        "displayType",
        "note",
        "customName",
        "customEc",
        "customLink",
        "customSpan",
      ],
      COURSE_COLUMNS: [
        "id",
        "code",
        "name",
        "ec",
        "quarters",
        "span",
        "type",
        "category",
        "tracksCodes",
        "profileCodes",
        "tags",
        "prereqs",
        "externalId",
        "desc",
        "assessment",
        "expectedKnowledge",
        "regRequired",
        "discontinued",
        "replaces",
        "meta",
        "i18n",
      ],
      COURSE_ROW_COLUMNS: [
        "id",
        "tenantId",
        "code",
        "name",
        "ec",
        "quarters",
        "span",
        "type",
        "category",
        "tracksCodes",
        "profileCodes",
        "tags",
        "prereqs",
        "externalId",
        "desc",
        "assessment",
        "expectedKnowledge",
        "regRequired",
        "discontinued",
        "replaces",
        "meta",
        "i18n",
        "createdAt",
        "updatedAt",
      ],
      TRACK_COLUMNS: ["id", "tenantId", "code", "name", "i18n"],
      PROFILE_COLUMNS: ["id", "trackId", "code", "name", "i18n"],
      TIMETABLE_TERM_COLUMNS: [
        "id",
        "tenantId",
        "label",
        "academicYear",
        "catalogueSlot",
        "lectureStart",
        "lectureEnd",
        "holidays",
        "timezone",
        "status",
        "publishedAt",
        "createdAt",
        "updatedAt",
      ],
      TIMETABLE_SESSION_COLUMNS: [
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
        "createdAt",
        "updatedAt",
      ],
      TIMETABLE_EXAM_COLUMNS: [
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
        "createdAt",
        "updatedAt",
      ],
      TIMETABLE_PLAN_SETTINGS_COLUMNS: ["planId", "tenantId", "anchor", "groups", "updatedAt"],
      CALENDAR_FEED_COLUMNS: ["id", "tenantId", "planId", "tokenHash", "createdAt", "revokedAt", "lastFetchedAt"],
      INTEGRATION_CONNECTION_COLUMNS: [
        "id",
        "tenantId",
        "provider",
        "slug",
        "label",
        "status",
        "config",
        "secretKeyVersion",
        "secretSetAt",
        "schedule",
        "nextRunAt",
        "leaseUntil",
        "consecutiveFailures",
        "createdAt",
        "updatedAt",
      ],
      INTEGRATION_RUN_COLUMNS: [
        "id",
        "tenantId",
        "connectionId",
        "trigger",
        "actor",
        "dryRun",
        "status",
        "entities",
        "cursor",
        "counts",
        "errors",
        "preview",
        "importRunId",
        "ticks",
        "startedAt",
        "heartbeatAt",
        "finishedAt",
      ],
      INTEGRATION_RUN_SUMMARY_COLUMNS: [
        "id",
        "connectionId",
        "trigger",
        "actor",
        "dryRun",
        "status",
        "counts",
        "startedAt",
        "finishedAt",
      ],
      EXTERNAL_ID_COLUMNS: [
        "id",
        "tenantId",
        "namespace",
        "entity",
        "externalId",
        "localTable",
        "localId",
        "localCode",
        "remoteHash",
        "applied",
        "firstSeenAt",
        "lastSeenAt",
        "lastSeenRunId",
        "retiredAt",
      ],
      CAMPUS_ROOM_COLUMNS: [
        "id",
        "tenantId",
        "code",
        "name",
        "buildingCode",
        "buildingName",
        "address",
        "floor",
        "lat",
        "lng",
        "seats",
        "usage",
        "navUrl",
        "source",
        "attribution",
        "fetchedAt",
        "createdAt",
        "updatedAt",
      ],
      PERSONAL_CALENDAR_SOURCE_COLUMNS: [
        "id",
        "tenantId",
        "userId",
        "host",
        "status",
        "lastError",
        "etag",
        "lastModified",
        "eventCount",
        "lastFetchedAt",
        "lastSuccessAt",
        "lastUsedAt",
        "createdAt",
      ],
      PERSONAL_CALENDAR_EVENT_COLUMNS: [
        "id",
        "startsAt",
        "endsAt",
        "allDay",
        "title",
        "location",
        "status",
        "kind",
        "courseCode",
        "matchKind",
      ],
      API_KEY_LIST_COLUMNS: [
        "id",
        "tenantId",
        "keyPrefix",
        "label",
        "scopes",
        "ratePerMin",
        "dailyCap",
        "createdBy",
        "createdAt",
        "lastUsedAt",
        "expiresAt",
        "revokedAt",
      ],
      API_KEY_USAGE_COLUMNS: ["keyId", "tenantId", "day", "requests", "denied"],
    });
  });
});
