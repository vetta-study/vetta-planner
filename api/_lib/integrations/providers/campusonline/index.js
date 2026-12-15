// CAMPUSonline / TUMonline connector (docs/integrations/03-spec.md §I2a).
//
//   provider campusonline        namespace tumonline (both transports share TUMonline's id space,
//                                so a tenant has at most one campusonline connection:
//                                scripts/integration-connection.mjs refuses a second)
//
//   transport   serverSafe  credential        state
//   co-oauth    yes         client secret     INERT until TUM grants a client: with no sealed secret
//                           (sealed)          a run is refused ("Waiting for credentials") and the
//                                             network is never touched. Built against synthetic
//                                             fixtures (__fixtures__/oauth); field names live in
//                                             oauthFields.js and are all unverified.
//   ee-public   NO          none              TUMonline's public course-search JSON. CLI only
//                                             (founder decision F1): no schedule, never from a Vercel
//                                             function, >= 1.5 s between requests, campus.tum.de only.
//                                             Sessions only; the reads are the ones
//                                             scripts/tum-timetable-fetch.mjs uses (ee.js is their
//                                             single definition).
//
// config  common:   { transport, terms: [{ termId, academicYear, slot }], timetableTermMap: { "<termId>": <timetable_terms.id> },
//                     minIntervalMs? }
//         co-oauth: + { baseUrl, authUrl, clientId, scopes?, paths?, filters? }   (the secret is the client secret)
//                     filters: { courses|appointments|rooms|organisations: { <query param>: <value> } } narrows a
//                     list at the server (an org unit, a curriculum version) when the API supports it [U]
//         ee-public:+ { curricula: [..] }  with minIntervalMs >= 1500        (exactly one term)
//
// Entities of a run are chosen by the run (--entities / the admin page), not by config: an entity
// left out of a run is simply not passed, whereas an empty pass of an entity the run DOES name would
// read as "everything is gone" — so a pass that, after the catalogue and lecture-week filters, holds
// nothing is refused (empty_pass) and retires nothing.
//
// co-oauth lists are paged by offset, the position in the cursor, so a slice that runs out of time
// resumes where it stopped (never from the start of the term):
//   course   cursor { step: "list", offset, staged } -> { step: "emit", after, staged }. Only modules
//            of the tenant catalogue are kept (so `staged` is bounded by the catalogue), only their
//            merged fields (name, nameDe, ec; text capped at 500), and a module's several LVs merge
//            into ONE record (externalId = the module code), so one local course gets one proposal.
//            Each emit page's cursor drops the modules it emitted.
//   session  cursor { term, termId, after, kept, partial? }, term by term, module by module: the
//            tenant's catalogue codes in sorted order, each module's appointments asked for on their
//            own (MODULE_PARAM), all of its pages read and planned into that module's complete
//            records, up to MODULES_PER_PAGE modules per page. `after` is the last module done and
//            `kept` the term's record count so far (the empty_pass guard at the term's end). Nothing
//            of a finished module stays in the cursor, so it is O(1) whatever the size of the term;
//            only a module the slice deadline cut off mid-list carries its read part along
//            (`partial` { code, offset, events }), bounded by that one module. The appointments
//            endpoint is never read in full: its order is unknown [U], so a module's records could
//            not be completed before the whole term had been held. The cost is one request (at least)
//            per catalogue module and term; a listing that names another module's code is a server
//            ignoring MODULE_PARAM and fails the run (filter_ignored) before it files dates wrongly.
// Course fields stay propose-only in the core; offerings have no adapter yet. Sessions go only to the
// timetable term named in timetableTermMap (a missing one is the run error term_missing); courses are
// never created. A cursor whose term is no longer the configured one fails the run (config_changed).

import { SafeHttpError } from "../../safeHttp.js";
import { eventsToRecords } from "../feedPlan.js";
import { loadKnownCodes, loadTermById } from "../tenantData.js";
import { collectEvents, PAUSE_MS, sweepEe, TUMONLINE } from "./ee.js";
import { listPage } from "./oauth.js";
import {
  appointmentToEvent,
  DEFAULT_PATHS,
  MODULE_PARAM,
  normaliseCourse,
  normaliseOrganisation,
  normaliseRoom,
  TERM_PARAM,
} from "./oauthFields.js";

const PAGE_COURSES = 25; // ee-public session pages: modules per page
const MODULES_PER_PAGE = 25; // co-oauth session pages: modules read per page
const PAGE_RECORDS = 100; // course pages: records per page
const TRANSPORTS = new Set(["co-oauth", "ee-public"]);
const KEYS = new Set([
  "transport",
  "terms",
  "timetableTermMap",
  "minIntervalMs",
  "baseUrl",
  "authUrl",
  "clientId",
  "scopes",
  "paths",
  "filters",
  "curricula",
]);
const OAUTH_ONLY = ["baseUrl", "authUrl", "clientId", "scopes", "paths", "filters"];
// Query parameters the connector sets itself: a filter may not override them.
const RESERVED_PARAMS = new Set(["offset", "limit", TERM_PARAM, MODULE_PARAM]);
const MAX_FILTER_PARAMS = 5;
const posInt = (v) => Number.isInteger(v) && v > 0;

// ---- config --------------------------------------------------------------

function urlError(name, value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    return `${name} must be an https URL`;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash)
    return `${name} must be a plain https URL (no credentials, query or fragment)`;
  return null;
}

function termsError(terms, max) {
  if (!Array.isArray(terms) || terms.length < 1 || terms.length > max)
    return `terms must be a list of 1..${max} { termId, academicYear, slot }`;
  const ok = terms.every(
    (t) =>
      t &&
      posInt(t.termId) &&
      Number.isInteger(t.academicYear) &&
      t.academicYear >= 2000 &&
      t.academicYear <= 2100 &&
      posInt(t.slot) &&
      t.slot <= 12
  );
  return ok ? null : "each term needs a positive integer termId, academicYear 2000..2100 and slot 1..12";
}

function mapError(map) {
  if (map === undefined) return null;
  if (!map || typeof map !== "object" || Array.isArray(map)) return "timetableTermMap must be an object";
  const ok = Object.entries(map).every(([k, v]) => /^\d+$/.test(k) && posInt(v));
  return ok ? null : 'timetableTermMap maps a TUMonline term id ("207") to a timetable term id (integer)';
}

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function pathsError(paths) {
  if (paths === undefined) return null;
  if (!isPlainObject(paths)) return "paths must be an object";
  for (const [k, v] of Object.entries(paths)) {
    if (!Object.hasOwn(DEFAULT_PATHS, k)) return `unknown path ${k}`;
    if (typeof v !== "string" || !/^\/[\w./-]{0,198}$/.test(v) || v.includes(".."))
      return `paths.${k} must be an absolute path`;
  }
  return null;
}

function filterParamsError(key, params) {
  if (!isPlainObject(params) || Object.keys(params).length > MAX_FILTER_PARAMS)
    return `filters.${key} must be an object of at most ${MAX_FILTER_PARAMS} query parameters`;
  for (const [name, v] of Object.entries(params)) {
    if (RESERVED_PARAMS.has(name))
      return `filters.${key}.${name} is reserved: paging, the term and the module are set by the connector`;
    if (!/^[A-Za-z][\w.-]{0,40}$/.test(name)) return `filters.${key}: ${name} is not a query parameter name`;
    if (!(Number.isInteger(v) || (typeof v === "string" && /^[\w.:-]{1,64}$/.test(v))))
      return `filters.${key}.${name} must be an integer or a short plain string`;
  }
  return null;
}

function filtersError(filters) {
  if (filters === undefined) return null;
  if (!isPlainObject(filters)) return "filters must be an object";
  for (const [key, params] of Object.entries(filters)) {
    if (!Object.hasOwn(DEFAULT_PATHS, key))
      return `unknown filter ${key} (one of ${Object.keys(DEFAULT_PATHS).join(", ")})`;
    const bad = filterParamsError(key, params);
    if (bad) return bad;
  }
  return null;
}

function oauthError(c) {
  if ("curricula" in c) return "curricula belongs to the ee-public transport";
  if (!c.baseUrl || !c.authUrl) return "co-oauth needs baseUrl and authUrl";
  const bad = urlError("baseUrl", c.baseUrl) || urlError("authUrl", c.authUrl);
  if (bad) return bad;
  if (typeof c.clientId !== "string" || !/^[\w.@:-]{1,128}$/.test(c.clientId))
    return "clientId must be 1..128 characters";
  const scopes = c.scopes;
  if (
    scopes !== undefined &&
    !(Array.isArray(scopes) && scopes.length <= 10 && scopes.every((s) => /^[\w.:-]{1,64}$/.test(s)))
  )
    return "scopes must be a list of at most 10 short scope names";
  const gap = c.minIntervalMs;
  if (gap !== undefined && !(Number.isInteger(gap) && gap >= 1000 && gap <= 60000))
    return "minIntervalMs must be an integer 1000..60000";
  return pathsError(c.paths) || filtersError(c.filters);
}

function publicError(c) {
  const stray = OAUTH_ONLY.find((k) => k in c);
  if (stray) return `${stray} belongs to the co-oauth transport`;
  if (!Array.isArray(c.curricula) || c.curricula.length < 1 || c.curricula.length > 5 || !c.curricula.every(posInt))
    return "ee-public needs curricula: 1..5 curriculum version ids";
  if (!Number.isInteger(c.minIntervalMs) || c.minIntervalMs < PAUSE_MS || c.minIntervalMs > 60000)
    return `ee-public needs minIntervalMs >= ${PAUSE_MS} (one request per ${PAUSE_MS / 1000} s, as the fetch script)`;
  return null;
}

function configSchema(config) {
  if (!isPlainObject(config)) return "config must be an object";
  const unknown = Object.keys(config).find((k) => !KEYS.has(k));
  if (unknown) return `unknown config key ${unknown}`;
  if (!TRANSPORTS.has(config.transport)) return 'transport must be "co-oauth" or "ee-public"';
  const common =
    termsError(config.terms, config.transport === "ee-public" ? 1 : 8) || mapError(config.timetableTermMap);
  if (common) return common;
  return config.transport === "co-oauth" ? oauthError(config) : publicError(config);
}

// ee-public reads TUMonline only (NAT is the fetch script's, never the connector's).
const hosts = (config) =>
  config.transport === "ee-public"
    ? [new URL(TUMONLINE).hostname]
    : [...new Set([config.baseUrl, config.authUrl].filter(Boolean).map((u) => new URL(u).hostname))];

const pathOf = (config, key) => config.paths?.[key] || DEFAULT_PATHS[key];
const filtersOf = (config, key) => config.filters?.[key] || {};

// ---- shared ------------------------------------------------------------------

class SourceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SourceError";
    this.code = code;
    this.fatal = true;
  }
}

function rejected(problems) {
  const err = new SourceError(
    "source_invalid",
    `TUMonline data rejected: ${problems.length} problem(s), the run stops and nothing is retired`
  );
  err.details = problems.slice(0, 20);
  return err;
}

const countSkips = (skipped, reason, n = 1) => {
  skipped[reason] = (skipped[reason] || 0) + n;
};

const knownCodeSets = new WeakMap(); // ctx (one per slice) -> Promise<Set>

function knownCodesOnce(ctx) {
  if (!knownCodeSets.has(ctx))
    knownCodeSets.set(
      ctx,
      loadKnownCodes(ctx).catch((err) => {
        knownCodeSets.delete(ctx); // a retried page reads again
        throw err;
      })
    );
  return knownCodeSets.get(ctx);
}

// ---- sessions: both transports end in dated events of one term ---------------

async function targetTerm(ctx, t) {
  const id = ctx.config.timetableTermMap?.[String(t.termId)];
  const row = id ? await loadTermById(ctx, id) : null;
  if (!row) throw new SourceError("term_missing", `No timetable term mapped for TUMonline term ${t.termId}`);
  if (row.academicYear !== t.academicYear || row.catalogueSlot !== t.slot)
    throw new SourceError("term_mismatch", `Timetable term ${id} is not ${t.academicYear} slot ${t.slot}`);
  return row;
}

const emptyPass = (termId) =>
  new SourceError(
    "empty_pass",
    `TUMonline has no class dates of catalogue modules in the lecture weeks of term ${termId}: nothing is retired`
  );

/** Dated events -> records; any problem rejects them all. */
function planEvents(events, { term, knownCodes }) {
  const planned = eventsToRecords(events, { term, knownCodes });
  if (planned.errors.length) throw rejected(planned.errors);
  return planned;
}

/** Dated events -> the term's records by module code; nothing left after the filters is an empty pass. */
function planOf(events, { term, knownCodes, termId }) {
  const planned = planEvents(events, { term, knownCodes });
  if (!planned.records.length) throw emptyPass(termId);
  const byCode = new Map();
  for (const r of planned.records) byCode.set(r.courseCode, [...(byCode.get(r.courseCode) || []), r]);
  return { codes: [...byCode.keys()].sort(), byCode, skipped: planned.skipped };
}

const termStart = (config, i) => ({ term: i, termId: config.terms[i].termId });

/** The configured term a session cursor is on; a cursor the config no longer matches fails the run. */
function termIndex(config, cursor) {
  if (!cursor) return 0;
  const i = cursor.term;
  if (!Number.isInteger(i) || i < 0 || i >= config.terms.length || cursor.termId !== config.terms[i].termId)
    throw new SourceError(
      "config_changed",
      "The connection's terms changed during this run: its cursor names a term that is no longer configured. Start a new run."
    );
  return i;
}

// One emitted page of a term's plan; `base` is the cursor the next page of this term continues from.
function emitPage(config, i, plan, base) {
  const after = base.after || "";
  const rest = plan.codes.filter((c) => c > after);
  const chunk = rest.slice(0, PAGE_COURSES);
  let next = null;
  if (rest.length > PAGE_COURSES) next = { ...base, after: chunk[chunk.length - 1] };
  else if (i + 1 < config.terms.length) next = termStart(config, i + 1);
  return { records: chunk.flatMap((c) => plan.byCode.get(c)), next, skipped: after ? undefined : plan.skipped };
}

// co-oauth: a module's appointments are read on their own, so a page holds complete modules.

const isDeadline = (err) => err instanceof SafeHttpError && err.code === "deadline";
// A cut-off module's events ride in the cursor compactly (the code is the module's).
const pack = (events) => events.map((e) => [e.kind, e.group, e.from, e.to, e.room]);
const unpack = (code, list) => list.map(([kind, group, from, to, room]) => ({ code, kind, group, from, to, room }));

function filterIgnored(code, other) {
  return new SourceError(
    "filter_ignored",
    `Asked for the appointments of ${code}, TUMonline answered with ${other}'s: the appointments endpoint does not honour ${MODULE_PARAM}`
  );
}

/**
 * Every page of one module's appointments of the term, from `from` ({ offset, events }) on.
 * Returns { events, skipped, offset: null } when the list is read to its end, or { offset } of
 * the next page when the slice deadline cut it off after at least one page (a deadline before
 * any page is thrown: nothing was read).
 */
async function moduleEvents(ctx, t, term, code, from) {
  const extra = { ...filtersOf(ctx.config, "appointments"), [TERM_PARAM]: t.termId, [MODULE_PARAM]: code };
  const events = from ? unpack(code, from.events) : [];
  const skipped = {};
  let offset = from?.offset ?? 0;
  for (let pages = 0; offset !== null; pages++) {
    let page;
    try {
      page = await listPage(ctx, pathOf(ctx.config, "appointments"), { offset }, extra);
    } catch (err) {
      if (pages > 0 && isDeadline(err)) break;
      throw err;
    }
    for (const raw of page.records) {
      const out = appointmentToEvent(raw, { tz: term.timezone, fallbackCode: code });
      if (out.skip) countSkips(skipped, out.skip);
      else if (out.event.code !== code.toUpperCase()) throw filterIgnored(code, out.event.code);
      else events.push({ ...out.event, code });
    }
    offset = page.next ? page.next.offset : null;
  }
  return { events, skipped, offset };
}

const addSkips = (into, from) => {
  for (const [reason, n] of Object.entries(from || {})) countSkips(into, reason, n);
};

async function oauthSessionPage(ctx, i, cursor) {
  const t = ctx.config.terms[i];
  const term = await targetTerm(ctx, t);
  const knownCodes = await knownCodesOnce(ctx);
  const after = cursor?.after ?? "";
  const todo = [...knownCodes].filter((c) => c > after).sort();
  const records = [];
  const skipped = {};
  let last = after;
  let partial = null;
  for (const code of todo.slice(0, MODULES_PER_PAGE)) {
    const from = cursor?.partial?.code === code ? cursor.partial : null;
    let got;
    try {
      got = await moduleEvents(ctx, t, term, code, from);
    } catch (err) {
      if (last !== after && isDeadline(err)) break; // the modules done so far are this page
      throw err;
    }
    addSkips(skipped, got.skipped);
    if (got.offset !== null) {
      partial = { code, offset: got.offset, events: pack(got.events) };
      break;
    }
    const planned = planEvents(got.events, { term, knownCodes });
    addSkips(skipped, planned.skipped);
    records.push(...planned.records);
    last = code;
  }
  const kept = (cursor?.kept ?? 0) + records.length;
  const base = { ...termStart(ctx.config, i), after: last, kept };
  let next;
  if (partial) next = { ...base, partial };
  else if (todo.some((c) => c > last)) next = base;
  else if (!kept) throw emptyPass(t.termId);
  else next = i + 1 < ctx.config.terms.length ? termStart(ctx.config, i + 1) : null;
  return { records, next, skipped };
}

// ee-public: the sweep survives a retried page within the slice (state is filled in place).
const sweeps = new WeakMap();

async function publicEvents(ctx, t, term, knownCodes) {
  if (!sweeps.has(ctx)) sweeps.set(ctx, { list: null, courses: {} });
  const get = async (url) => {
    try {
      return await ctx.http.getJson(url);
    } catch (err) {
      if (err?.code === "http_status" && err.status === 404) return null;
      throw err;
    }
  };
  const state = await sweepEe(get, { termId: t.termId, curricula: ctx.config.curricula }, sweeps.get(ctx), {
    log: ctx.log,
  });
  return collectEvents(state, {}, knownCodes, term).events;
}

const plans = new WeakMap(); // ctx (one per slice) -> Map(term index -> Promise<plan>)

async function buildPublicPlan(ctx, i) {
  const t = ctx.config.terms[i];
  const knownCodes = await knownCodesOnce(ctx);
  const term = await targetTerm(ctx, t);
  return planOf(await publicEvents(ctx, t, term, knownCodes), { term, knownCodes, termId: t.termId });
}

function publicPlan(ctx, i) {
  if (!plans.has(ctx)) plans.set(ctx, new Map());
  const byTerm = plans.get(ctx);
  if (!byTerm.has(i)) {
    byTerm.set(
      i,
      buildPublicPlan(ctx, i).catch((err) => {
        byTerm.delete(i); // a retry of the page downloads again
        throw err;
      })
    );
  }
  return byTerm.get(i);
}

async function sessionPage(ctx, cursor) {
  const i = termIndex(ctx.config, cursor);
  if (ctx.config.transport === "co-oauth") return oauthSessionPage(ctx, i, cursor);
  const plan = await publicPlan(ctx, i);
  return emitPage(ctx.config, i, plan, { ...termStart(ctx.config, i), after: cursor?.after ?? "" });
}

// ---- courses (co-oauth): catalogue modules only, one record per module ------------------

const MERGED_FIELDS = ["name", "nameDe", "ec"];
const MAX_STAGED_TEXT = 500; // checkCourse's own cap on name/nameDe

// What the course cursor keeps per module: the merged fields only (code and
// externalId are the key), text capped — the cursor is rewritten with every
// persisted page, so it must not grow with what a source sends.
function stagedFields(record, have = {}) {
  const out = { ...have };
  for (const f of MERGED_FIELDS) {
    if (out[f] !== undefined || record[f] === undefined) continue;
    out[f] = typeof record[f] === "string" ? record[f].slice(0, MAX_STAGED_TEXT) : record[f];
  }
  return out;
}

function stageCourses(records, knownCodes, staged) {
  const skipped = {};
  for (const raw of records) {
    const out = raw && typeof raw === "object" ? normaliseCourse(raw) : { ok: false, reason: "not_an_object" };
    if (!out.ok) {
      countSkips(skipped, out.reason);
      continue;
    }
    const code = out.record.code.toUpperCase();
    const have = staged[code];
    if (!knownCodes.has(code)) countSkips(skipped, "not_in_catalogue");
    else if (!have) staged[code] = stagedFields(out.record);
    else {
      // another LV of the same module: it fills only what the module's record still lacks
      countSkips(skipped, "merged_lv");
      staged[code] = stagedFields(out.record, have);
    }
  }
  return skipped;
}

async function coursePage(ctx, cursor) {
  const cur = { step: "list", offset: 0, staged: {}, ...structuredClone(cursor || {}) };
  if (cur.step === "list") {
    const knownCodes = await knownCodesOnce(ctx);
    const page = await listPage(
      ctx,
      pathOf(ctx.config, "courses"),
      { offset: cur.offset },
      filtersOf(ctx.config, "courses")
    );
    const skipped = stageCourses(page.records, knownCodes, cur.staged);
    if (page.next) cur.offset = page.next.offset;
    else Object.assign(cur, { step: "emit", offset: 0, after: "" });
    return { records: [], next: cur, skipped };
  }
  const codes = Object.keys(cur.staged).sort();
  if (!codes.length)
    throw new SourceError(
      "empty_pass",
      "The courses endpoint listed no module of the tenant catalogue: check config.paths.courses and config.filters.courses"
    );
  const rest = codes.filter((c) => c > (cur.after || ""));
  const chunk = rest.slice(0, PAGE_RECORDS);
  const records = chunk.map((code) => ({ externalId: code, code, ...cur.staged[code] }));
  if (rest.length <= chunk.length) return { records, next: null };
  // The next cursor carries only the modules still to emit: it shrinks page by page.
  const after = chunk[chunk.length - 1];
  const staged = Object.fromEntries(rest.slice(chunk.length).map((code) => [code, cur.staged[code]]));
  return { records, next: { ...cur, after, staged } };
}

// ---- rooms and organisations (co-oauth) ----------------------------------------------

const RESOURCE = { room: "rooms", org_unit: "organisations" };

async function resourcePage(ctx, entity, cursor) {
  const key = RESOURCE[entity];
  const page = await listPage(ctx, pathOf(ctx.config, key), cursor, filtersOf(ctx.config, key));
  if (!cursor && !page.records.length)
    throw new SourceError("empty_pass", `The ${key} endpoint returned nothing: check config.paths.${key}`);
  return page;
}

async function fetchPage(ctx, entity, cursor) {
  if (ctx.config.transport === "ee-public") {
    if (entity !== "session")
      throw new SourceError("entity_unsupported", "ee-public provides sessions only: run with --entities session");
    return sessionPage(ctx, cursor);
  }
  if (entity === "session") return sessionPage(ctx, cursor);
  if (entity === "course") return coursePage(ctx, cursor);
  return resourcePage(ctx, entity, cursor);
}

const NORMALISERS = { room: normaliseRoom, org_unit: normaliseOrganisation };

// Sessions and courses are built (and checked) in fetchPage: they arrive canonical.
function normalise(_ctx, entity, raw) {
  if (entity === "session" || entity === "course") return { ok: true, record: raw };
  const fn = NORMALISERS[entity];
  if (!fn) return { ok: false, reason: "unsupported_entity" };
  if (!raw || typeof raw !== "object") return { ok: false, reason: "not_an_object" };
  return fn(raw);
}

export { SourceError };

export default {
  provider: "campusonline",
  namespace: "tumonline",
  entities: ["course", "session", "room", "org_unit"],
  // The public transport is CLI only (founder decision F1); the OAuth one runs in a function.
  serverSafe: { when: { transport: "co-oauth" } },
  // The public transport has no credential; the OAuth one waits for its client secret.
  requiresSecret: (config) => config?.transport !== "ee-public",
  configSchema,
  hosts,
  // A session pass reads every configured term in full: only those terms' sessions can be retired.
  retireScope: (config, entity) =>
    entity === "session"
      ? {
          termIds: (config.terms || [])
            .map((t) => config.timetableTermMap?.[String(t.termId)])
            .filter(Number.isInteger),
        }
      : undefined,
  fetchPage,
  normalise,
};
