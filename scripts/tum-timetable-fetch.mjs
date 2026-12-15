#!/usr/bin/env node
// Collects TUM lecture times for one term from PUBLIC, no-login TUM sources and
// writes them as a CSV for scripts/timetable-import.mjs. Read-only towards TUM:
// GET requests only, one every 1.5 s, identified by User-Agent, the two hosts
// below only (scripts/lib/tumPublic.mjs refuses any other). Never logs in.
//
// Sources (both verified 2026-10-03 for WiSe 2026/27):
//   1. TUMonline public course REST (the same JSON the public course search
//      page loads): the preset's curriculum version(s) and term. Courses of
//      several curricula are unioned by TUMonline course id. Course -> module
//      code comes from the title "(MW1420)" or, failing that, from the course's
//      public curriculum positions in any configured curriculum. Has rooms and groups.
//   2. TUM NAT API (api.srv.nat.tum.de, public Swagger): module schedule by
//      module code. Fallback for modules source 1 did not cover.
//
// Terms are presets in docs/timetable/presets.json (default wise-2026-27 = the
// constants this script used before it was parametrised). A preset with a null
// field refuses to run; overrides below may fill it.
//
// Output (<out> is the preset's "out"): docs/timetable/<out>.csv,
// docs/timetable/<missingOut>.txt and docs/timetable/<out>.manifest.json.
// Raw responses are cached in the OS temp dir, one directory per term and
// curriculum set, so an interrupted run resumes and a SoSe run can never
// resume from WiSe data.
//
// Usage: node scripts/tum-timetable-fetch.mjs [--fresh] [--preset <name>]
//          [--term-id <n>] [--curriculum <id>[,<id>...]] [--start <date>] [--end <date>]
//          [--holiday <from>..<to>]... [--discover-curricula]
//        node scripts/tum-timetable-fetch.mjs --season-audit [--preset <name>]
//          (offline, reads that preset's cache only)
// --fresh deletes only this preset's cache directory. The default takes ~45 min
// (about 1,600 requests); each added curriculum adds ~10 list pages plus its new
// courses. It never touches the database; importing is a separate, human-run
// step (see docs/timetable/README.md).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectEvents,
  inTerm,
  isExamish,
  listEe,
  modulesFromPositions,
  sweepEe,
  unionCourseLists,
} from "../api/_lib/integrations/providers/campusonline/ee.js";
import { SESSION_CSV_HEADER, sessionCsvRow } from "../src/lib/timetable/csv.js";
import { parseImportCsv, planImport } from "../src/lib/timetable/csvImport.js";
import { addDays, isIsoDate, mondayOf, toDayNumber } from "../src/lib/timetable/dates.js";
import { eventsToSlotRows } from "../src/lib/timetable/eventSlots.js";
import { weekCount } from "../src/lib/timetable/weeks.js";
import { createCache, createClient, NAT, TUMONLINE } from "./lib/tumPublic.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT_DIR = join(ROOT, "docs", "timetable");
const CACHE_ROOT = join(tmpdir(), "tum-timetable-fetch");
const DEFAULT_PRESET = "wise-2026-27";

// ---------------------------------------------------------------------------
// Presets and arguments (pure)
// ---------------------------------------------------------------------------

export class FetchConfigError extends Error {}

const REQUIRED_WHEN_RUNNING = ["termId", "start", "end"];
// --discover-curricula only lists courses and their curriculum positions: no dates.
const REQUIRED_TO_DISCOVER = ["termId"];
const posInt = (v) => Number.isInteger(v) && v > 0;

// Problems of one preset: `errors` are malformed values, `unset` are the nulls
// that make a preset refuse to run until someone verifies and fills them.
export function validatePreset(p) {
  if (!p || typeof p !== "object") return { errors: ["not an object"], unset: [] };
  const errors = [];
  const unset = REQUIRED_WHEN_RUNNING.filter((k) => p[k] == null);
  if (p.termId != null && !posInt(p.termId)) errors.push("termId must be a positive integer or null");
  if (!Array.isArray(p.curricula) || !p.curricula.length || !p.curricula.every(posInt)) {
    errors.push("curricula must be a non-empty array of positive integers");
  }
  if (![1, 2, 3, 4].includes(p.slot)) errors.push("slot must be 1, 2, 3 or 4");
  for (const k of ["start", "end"]) {
    if (p[k] != null && !isIsoDate(p[k])) errors.push(`${k} must be YYYY-MM-DD or null`);
  }
  if (isIsoDate(p.start) && isIsoDate(p.end) && toDayNumber(p.start) > toDayNumber(p.end)) {
    errors.push("start is after end");
  }
  if (!Array.isArray(p.holidays)) errors.push("holidays must be an array");
  else {
    for (const h of p.holidays) {
      if (!isIsoDate(h?.from) || !isIsoDate(h?.to) || toDayNumber(h.from) > toDayNumber(h.to)) {
        errors.push("each holiday needs from <= to as YYYY-MM-DD");
        break;
      }
    }
  }
  for (const k of ["out", "missingOut"]) {
    if (typeof p[k] !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(p[k])) errors.push(`${k} must match [a-z0-9-]+`);
  }
  if (typeof p.label !== "string" || !p.label) errors.push("label is required");
  return { errors, unset };
}

const VALUE_FLAGS = new Set(["--preset", "--term-id", "--curriculum", "--start", "--end", "--holiday"]);
const BOOL_FLAGS = new Set(["--fresh", "--discover-curricula", "--season-audit"]);

function readFlags(argv) {
  const opts = { holiday: [] };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (BOOL_FLAGS.has(flag) && inline === undefined) {
      opts[flag.slice(2)] = true;
    } else if (VALUE_FLAGS.has(flag)) {
      const value = inline ?? argv[++i];
      if (value === undefined || value.startsWith("--")) throw new FetchConfigError(`${flag} needs a value`);
      if (flag === "--holiday") opts.holiday.push(value);
      else opts[flag.slice(2)] = value;
    } else {
      throw new FetchConfigError(`unknown argument ${argv[i]}`);
    }
  }
  return opts;
}

// argv (without node and script) + the presets file -> the resolved run config.
// Throws FetchConfigError for anything that must not run: unknown flag or preset,
// malformed override, or a preset that still has a null after the overrides.
export function parseFetchArgs(argv, presets) {
  const opts = readFlags(argv);
  const name = opts.preset ?? DEFAULT_PRESET;
  const base = presets?.[name];
  if (!base) throw new FetchConfigError(`unknown preset "${name}" (have: ${Object.keys(presets || {}).join(", ")})`);

  // Clone defensively and validate once, after the overrides: an override may fill a
  // gap (curricula: [] + --curriculum), and a malformed field must end as a
  // FetchConfigError (exit 2), never a TypeError.
  if (typeof base !== "object") throw new FetchConfigError(`preset "${name}" is invalid: not an object`);
  const cfg = {
    ...base,
    curricula: Array.isArray(base.curricula) ? [...base.curricula] : base.curricula,
    holidays: Array.isArray(base.holidays) ? base.holidays.map((h) => ({ ...h })) : base.holidays,
  };
  if (opts["term-id"] !== undefined) {
    if (!/^\d+$/.test(opts["term-id"])) throw new FetchConfigError("--term-id must be a positive integer");
    cfg.termId = Number(opts["term-id"]);
  }
  if (opts.curriculum !== undefined) {
    const ids = opts.curriculum.split(",").map((x) => x.trim());
    if (!ids.every((x) => /^\d+$/.test(x)))
      throw new FetchConfigError("--curriculum must be ids like 5344 or 5344,5345");
    cfg.curricula = [...new Set(ids.map(Number))];
  }
  if (opts.start !== undefined) cfg.start = opts.start;
  if (opts.end !== undefined) cfg.end = opts.end;
  if (opts.holiday.length) {
    // Given at least once, --holiday replaces the preset's holidays.
    cfg.holidays = opts.holiday.map((h) => {
      const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(h);
      if (!m) throw new FetchConfigError(`--holiday must be <from>..<to> as YYYY-MM-DD, got "${h}"`);
      return { from: m[1], to: m[2] };
    });
  }

  const discoverOnly = opts["discover-curricula"] === true && opts["season-audit"] !== true;
  const required = discoverOnly ? REQUIRED_TO_DISCOVER : REQUIRED_WHEN_RUNNING;
  const { errors, unset: allUnset } = validatePreset(cfg);
  const unset = allUnset.filter((k) => required.includes(k));
  if (unset.length) {
    throw new FetchConfigError(
      `preset "${name}" refuses to run: ${unset.join(", ")} not set. Verify them on TUMonline and fill docs/timetable/presets.json (or pass the matching overrides).`
    );
  }
  if (errors.length) throw new FetchConfigError(`preset "${name}" is invalid: ${errors.join("; ")}`);
  if (cfg.start != null && cfg.end != null && weekCount(termOf(cfg)) > 30)
    throw new FetchConfigError("start..end spans more than 30 lecture weeks");

  return {
    preset: name,
    label: cfg.label,
    termId: cfg.termId,
    curricula: cfg.curricula,
    slot: cfg.slot,
    start: cfg.start,
    end: cfg.end,
    holidays: cfg.holidays,
    out: cfg.out,
    missingOut: cfg.missingOut,
    fresh: opts.fresh === true,
    discover: opts["discover-curricula"] === true,
    seasonAudit: opts["season-audit"] === true,
  };
}

// The term object the rest of the repo's timetable code understands
// (lectureWeeks / inHoliday), plus what the fetch needs on top.
export function termOf(cfg) {
  return {
    lectureStart: cfg.start,
    lectureEnd: cfg.end,
    holidays: cfg.holidays,
    firstMonday: mondayOf(cfg.start),
    // NAT's end parameter is the day after the last lecture day.
    natEnd: addDays(cfg.end, 1),
  };
}

// Modules the term can have times for: catalogue courses offered in the slot.
export function moduleSet(courses, slot) {
  return new Set(courses.filter((c) => c.quarters?.includes(slot) && c.code !== "THESIS").map((c) => c.code));
}

// Cache layout: tmpdir()/tum-timetable-fetch/<termId>-<curricula joined by +>.
export function cacheDirFor(cfg, root = CACHE_ROOT) {
  const curricula = [...cfg.curricula].sort((a, b) => a - b).join("+");
  return join(root, `${cfg.termId}-${curricula}`);
}
export const natCacheName = (cfg) => `nat-${cfg.start}_${cfg.end}.json`;

// Before the per-preset directories the cache was flat: <root>/tumonline.json and
// <root>/nat.json, always WiSe 2026/27 (term 207, curriculum 5344, 12 Oct - 5 Feb).
// Nothing reads those files any more; this only says where they are and how to
// move them. Read-only: it never moves or deletes anything.
const LEGACY_CACHE = { termId: 207, curricula: "5344", start: "2026-10-12", end: "2027-02-05" };
export function legacyCacheNotice(cfg, root = CACHE_ROOT) {
  const dir = cacheDirFor(cfg, root);
  if (cfg.termId !== LEGACY_CACHE.termId || cfg.curricula.join("+") !== LEGACY_CACHE.curricula) return null;
  if (existsSync(join(dir, "tumonline.json")) || !existsSync(join(root, "tumonline.json"))) return null;
  const moves = [`${join(root, "tumonline.json")} -> ${join(dir, "tumonline.json")}`];
  if (cfg.start === LEGACY_CACHE.start && cfg.end === LEGACY_CACHE.end && existsSync(join(root, "nat.json")))
    moves.push(`${join(root, "nat.json")} -> ${join(dir, natCacheName(cfg))}`);
  return `an old-layout cache (WiSe 2026/27, before per-preset directories) is NOT read by this run. To resume from it, move: ${moves.join("; ")}`;
}

// --fresh: delete the run's own cache directory and nothing else.
export function resetCacheDir(dir, root = CACHE_ROOT) {
  if (dirname(resolve(dir)) !== resolve(root))
    throw new Error(`refusing to delete ${dir}: not a direct child of ${root}`);
  rmSync(dir, { recursive: true, force: true });
}

export function buildManifest(cfg, counts, { fetchedAt, gitSha }) {
  return {
    preset: cfg.preset,
    termId: cfg.termId,
    curricula: cfg.curricula,
    start: cfg.start,
    end: cfg.end,
    holidays: cfg.holidays,
    fetchedAt,
    gitSha,
    counts,
  };
}

// ---------------------------------------------------------------------------
// Sweeps (network; never called from tests)
// ---------------------------------------------------------------------------

// Moved to api/_lib/integrations/providers/campusonline/ee.js (the connector's ee-public
// transport shares them); re-exported for this script's callers and tests.
export { collectEvents, isExamish, modulesFromPositions, unionCourseLists };

// The ee-public reads, with this script's resumable cache behind them (ee.js holds the logic).
const eeHooks = (cache, state) => ({ save: () => cache.save("tumonline.json", state), log: console.log });
const loadEeState = (cache) => cache.load("tumonline.json", { list: null, courses: {} });

async function sweepList(client, cache, cfg) {
  const state = loadEeState(cache);
  return listEe((url) => client.get(url), cfg, state, eeHooks(cache, state));
}

export async function sweepTumonline(client, cache, cfg) {
  const state = loadEeState(cache);
  return sweepEe((url) => client.get(url), cfg, state, eeHooks(cache, state));
}

export async function sweepNat(client, cache, cfg, term, codes) {
  const file = natCacheName(cfg);
  const state = cache.load(file, {});
  for (const code of codes) {
    if (state[code]) continue;
    const body = await client.get(
      `${NAT}/mhb/module/${encodeURIComponent(code)}/schedule?start=${cfg.start}&end=${term.natEnd}`
    );
    state[code] = body || [];
    if (Object.keys(state).length % 50 === 0) cache.save(file, state);
  }
  cache.save(file, state);
  return state;
}

// Season audit (--season-audit, offline): catalogue modules TUMonline teaches this
// term — a confirmed class date inside the lecture period — that the catalogue does
// not mark for the preset's slot (quarters lacks it; 1 = WiSe), so collectEvents
// drops their times. Fixed by a /curriculum-data-fix (catalogue + migration, e.g.
// 0046), never here.
export function wiseNotMarked(tum, catalogue, term, slot = 1) {
  const byCode = new Map(catalogue.map((c) => [c.code, c]));
  const listById = new Map(tum.list.map((l) => [String(l.id), l]));
  const found = new Map();
  for (const [id, c] of Object.entries(tum.courses)) {
    const title = listById.get(id)?.title;
    if (isExamish(title)) continue;
    const taught = c.groups.some((g) =>
      g.appts.some(
        (a) => (!a.status || a.status === "CONFIRMED") && (!a.type || a.type === "A") && inTerm(a.from, term)
      )
    );
    if (!taught) continue;
    for (const code of c.modules) {
      const cat = byCode.get(code);
      if (!cat || code === "THESIS" || cat.quarters?.includes(slot)) continue;
      if (!found.has(code))
        found.set(code, { code, name: cat.name, category: cat.category, quarters: cat.quarters, courses: [] });
      found.get(code).courses.push(title || id);
    }
  }
  return [...found.values()].sort((a, b) => a.code.localeCompare(b.code));
}

// Events -> weekly slots (src/lib/timetable/eventSlots.js, shared with the
// `timetable-feed` connector) -> CSV in the timetable-import.mjs contract.
export function eventsToCsv(events, term) {
  const { rows, codes } = eventsToSlotRows(events, term);
  const lines = [SESSION_CSV_HEADER, ...rows.map(sessionCsvRow)];
  return { csv: `${lines.join("\n")}\n`, codes };
}

// Reads only the cache of an earlier run of the same preset; no request, no file written.
function seasonAudit(cfg, cache, term, courses) {
  const tum = cache.load("tumonline.json", null);
  if (!tum) {
    console.error(`[tum-timetable-fetch] --season-audit needs a finished run's cache at ${cache.dir}; none found`);
    process.exit(2);
  }
  const rows = wiseNotMarked(tum, courses, term, cfg.slot);
  for (const r of rows)
    console.log([r.code, JSON.stringify(r.quarters), r.category, r.name, r.courses.join(" | ")].join("\t"));
  console.log(
    `[tum-timetable-fetch] ${rows.length} module(s) taught in ${cfg.label} but not marked for slot ${cfg.slot}`
  );
}

// ---------------------------------------------------------------------------
// --discover-curricula (read-only; never enumerates TUMonline's curricula)
// ---------------------------------------------------------------------------

// Which curricula do the already-listed courses also belong to? Input is the raw
// allCurriculumPositions response of each listed course. Ranked by how many
// catalogue modules still missing (not found by the main sweep) a curriculum
// lists, then by how many catalogue modules it lists at all. The founder
// confirms each id on TUMonline's public curriculum page before adding it.
export function rankCurricula(positionResponses, { catalogueCodes, missingCodes, configured = [] }) {
  const byId = new Map();
  for (const pos of positionResponses) {
    for (const r of pos?.resource || []) {
      const d = r.content?.coCurriculumPositionDto;
      const info = d?.studyNameInfoDto;
      const id = info?.curriculumVersionId;
      if (id == null) continue;
      if (!byId.has(id)) byId.set(id, { curriculumVersionId: id, name: "", modules: new Set() });
      const row = byId.get(id);
      // Field name of the study name is unverified; take the first one present.
      const name = info.studyName?.value ?? info.studyName ?? info.name?.value ?? info.name ?? info.designation;
      if (!row.name && typeof name === "string") row.name = name;
      for (const p of d.curriculumPositionPathDto?.path || []) {
        if (/Module node/.test(p.description?.value || "") && catalogueCodes.has(p.designation))
          row.modules.add(p.designation);
      }
    }
  }
  return [...byId.values()]
    .map((r) => ({
      curriculumVersionId: r.curriculumVersionId,
      name: r.name,
      configured: configured.includes(r.curriculumVersionId),
      catalogueModules: r.modules.size,
      missingModules: [...r.modules].filter((c) => missingCodes.has(c)).length,
    }))
    .sort(
      (a, b) =>
        b.missingModules - a.missingModules ||
        b.catalogueModules - a.catalogueModules ||
        a.curriculumVersionId - b.curriculumVersionId
    );
}

async function discoverCurricula(client, cache, cfg, wise, all) {
  const state = await sweepList(client, cache, cfg);
  const positions = cache.load("positions.json", {});
  let n = 0;
  for (const c of state.list) {
    if (positions[c.id]) continue;
    positions[c.id] =
      (await client.get(`${TUMONLINE}/slc.cm.curriculumposition/positions/${c.id}/course/allCurriculumPositions`)) ||
      {};
    if (++n % 25 === 0) cache.save("positions.json", positions);
  }
  cache.save("positions.json", positions);
  const found = new Set(Object.values(state.courses).flatMap((c) => c.modules));
  // Without a finished sweep nothing is known to be found, so every slot module counts as missing.
  const missingCodes = new Set([...wise].filter((code) => !found.has(code)));
  const ranked = rankCurricula(Object.values(positions), {
    catalogueCodes: all,
    missingCodes,
    configured: cfg.curricula,
  });
  console.log("curriculumVersionId\tconfigured\tcatalogueModules\tmissingModules\tname");
  for (const r of ranked) {
    console.log(`${r.curriculumVersionId}\t${r.configured}\t${r.catalogueModules}\t${r.missingModules}\t${r.name}`);
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

const gitSha = () => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
};

async function main() {
  const presets = JSON.parse(readFileSync(join(OUT_DIR, "presets.json"), "utf8"));
  let cfg;
  try {
    cfg = parseFetchArgs(process.argv.slice(2), presets);
  } catch (e) {
    if (!(e instanceof FetchConfigError)) throw e;
    console.error(`[tum-timetable-fetch] ${e.message}`);
    process.exit(2);
  }
  const cache = createCache(cacheDirFor(cfg));
  const notice = cfg.fresh ? null : legacyCacheNotice(cfg);
  if (notice) console.log(`[tum-timetable-fetch] ${notice}`);
  const courses = JSON.parse(readFileSync(join(ROOT, "scripts", "catalogues", "tum.json"), "utf8")).courses;
  if (cfg.seasonAudit) return seasonAudit(cfg, cache, termOf(cfg), courses);
  const client = createClient();
  if (cfg.fresh) resetCacheDir(cache.dir);
  cache.ensure();
  mkdirSync(OUT_DIR, { recursive: true });
  const wise = moduleSet(courses, cfg.slot);
  const all = new Set(courses.map((c) => c.code));

  if (cfg.discover) {
    await discoverCurricula(client, cache, cfg, wise, all);
    return;
  }
  const term = termOf(cfg);

  const tum = await sweepTumonline(client, cache, cfg);
  const nat = await sweepNat(client, cache, cfg, term, [...wise]);
  const { events, skipped } = collectEvents(tum, nat, wise, term);
  const { csv, codes } = eventsToCsv(events, term);

  const { rows, errors: parseErrors } = parseImportCsv(csv);
  const { byCode, errors } = planImport(rows, parseErrors, all, weekCount(term));
  writeFileSync(join(OUT_DIR, `${cfg.out}.csv`), csv);
  const missing = [...wise].filter((c) => !codes.has(c));
  writeFileSync(
    join(OUT_DIR, `${cfg.missingOut}.txt`),
    `${missing.map((c) => `${c}\t${courses.find((x) => x.code === c).category}\t${courses.find((x) => x.code === c).name}`).join("\n")}\n`
  );
  const counts = {
    listed: tum.list.length,
    modulesWithTimes: byCode.size,
    csvRows: rows.length,
    missing: missing.length,
    skippedNonClassDates: skipped.length,
  };
  const fetchedAt = new Date().toISOString();
  writeFileSync(
    join(OUT_DIR, `${cfg.out}.manifest.json`),
    `${JSON.stringify(buildManifest(cfg, counts, { fetchedAt, gitSha: gitSha() }), null, 2)}\n`
  );
  console.log({
    fetchedAt,
    preset: cfg.preset,
    wiseModules: wise.size,
    modulesWithTimes: counts.modulesWithTimes,
    csvRows: counts.csvRows,
    importErrors: errors.length,
    skippedNonClassDates: counts.skippedNonClassDates,
  });
  if (errors.length) {
    console.log(errors.join("\n"));
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error("[tum-timetable-fetch] failed:", e.message);
    process.exit(1);
  });
}
