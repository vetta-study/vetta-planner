// NavigaTUM room enrichment (docs/integrations/03-spec.md §I2b). Public, no
// credential, serverSafe. Input set = the distinct room codes of the tenant's
// PUBLISHED timetable sessions and exams; each is looked up once at
// https://nav.tum.de/api/<endpoint>/<code>, ≥ 1 s apart (safeHttp pacing,
// polite User-Agent). There is no bulk mirror and no second cache:
// campus_rooms.fetched_at is the cache — a room fetched less than
// `maxAgeDays` ago is skipped without a request. Rooms NavigaTUM does not know
// (404, a building, a rejected 4xx) are cached the same way, as a row holding
// only the code, so they are not re-asked every run; a failed request
// (timeout, 5xx) is not cached.
//
// NavigaTUM data is ODbL 1.0: every record carries the attribution string
// (the campus_rooms CHECK refuses a navigatum row without one).
//
// config (all optional): { minIntervalMs 1000..10000, maxAgeDays 1..90,
//   lang "de"|"en", endpoint "locations"|"get" }
// `endpoint` exists because the exact path is unverified from the build
// sandbox (no network): current docs say /api/locations/<id>, older ones
// /api/get/<id>. Check https://nav.tum.de/api/openapi.json before the first run.

import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { schema } from "../../../../db/client.js";
import { normaliseRoomCode } from "../roomCode.js";

export const ATTRIBUTION = "NavigaTUM contributors, ODbL 1.0";
const HOST = "nav.tum.de";
const BATCH = 8; // rooms per page: ~8 s at the 1 s pacing, well inside an admin slice
const DEFAULT_MAX_AGE_DAYS = 7;
const DAY_MS = 86_400_000;
const REQUEST_MARGIN_MS = 1500; // what a request may take beyond the pacing gap
const ROOM_TYPES = new Set(["room", "virtual_room"]);
const ENDPOINTS = { locations: "/api/locations/", get: "/api/get/" };
const KEYS = new Set(["minIntervalMs", "maxAgeDays", "lang", "endpoint"]);

function configSchema(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return "config must be an object";
  const unknown = Object.keys(config).find((k) => !KEYS.has(k));
  if (unknown) return `unknown config key ${unknown}`;
  const { minIntervalMs, maxAgeDays, lang, endpoint } = config;
  if (
    minIntervalMs !== undefined &&
    !(Number.isInteger(minIntervalMs) && minIntervalMs >= 1000 && minIntervalMs <= 10000)
  )
    return "minIntervalMs must be an integer 1000..10000 (be polite to a public service)";
  if (maxAgeDays !== undefined && !(Number.isInteger(maxAgeDays) && maxAgeDays >= 1 && maxAgeDays <= 90))
    return "maxAgeDays must be an integer 1..90";
  if (lang !== undefined && lang !== "de" && lang !== "en") return 'lang must be "de" or "en"';
  if (endpoint !== undefined && !Object.hasOwn(ENDPOINTS, endpoint)) return 'endpoint must be "locations" or "get"';
  return null;
}

// ---- input set -----------------------------------------------------------

const inputSets = new WeakMap(); // ctx → { codes, unparseable } (one build per slice)

async function publishedRooms(db, tenantId, table) {
  const T = schema.timetableTerms;
  return db
    .select({ room: table.room })
    .from(table)
    .innerJoin(T, eq(table.termId, T.id))
    .where(
      and(eq(table.tenantId, tenantId), eq(T.tenantId, tenantId), eq(T.status, "published"), isNotNull(table.room))
    )
    .groupBy(table.room);
}

/** Sorted distinct room codes of the tenant's published sessions/exams, and how many room texts have none. */
export async function roomInputSet(ctx) {
  if (inputSets.has(ctx)) return inputSets.get(ctx);
  const rows = [
    ...(await publishedRooms(ctx.db, ctx.tenant.id, schema.timetableSessions)),
    ...(await publishedRooms(ctx.db, ctx.tenant.id, schema.timetableExams)),
  ];
  const codes = new Set();
  const unparseable = new Set();
  for (const { room } of rows) {
    const code = normaliseRoomCode(room);
    if (code) codes.add(code);
    else if (String(room).trim()) unparseable.add(String(room).trim().toUpperCase());
  }
  const out = { codes: [...codes].sort(), unparseable: unparseable.size };
  inputSets.set(ctx, out);
  return out;
}

/** The subset of `codes` with no campus_rooms row, or one fetched longer ago than maxAgeDays. */
async function needFetch(ctx, codes) {
  const CR = schema.campusRooms;
  const rows = await ctx.db
    .select({ code: CR.code, fetchedAt: CR.fetchedAt })
    .from(CR)
    .where(and(eq(CR.tenantId, ctx.tenant.id), inArray(CR.code, codes)));
  const maxAge = (ctx.config.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS) * DAY_MS;
  const fresh = new Set(
    rows.filter((r) => r.fetchedAt && ctx.now() - new Date(r.fetchedAt).getTime() < maxAge).map((r) => r.code)
  );
  return new Set(codes.filter((c) => !fresh.has(c)));
}

// ---- fetching ------------------------------------------------------------

const locationUrl = (config, code) =>
  `https://${HOST}${ENDPOINTS[config.endpoint || "locations"]}${encodeURIComponent(code)}?lang=${config.lang || "de"}`;

/** Why a request failed without saying anything about the room (never cached as a miss). */
const failReason = (err) => (err?.code === "http_status" ? "unavailable" : err?.code || "request_failed");

/**
 * One room's JSON → { raw } | { miss } | { fail }.
 *  - miss: NavigaTUM answered and the room is not usable (404, a 4xx it rejects, a non-room).
 *    Misses are recorded (see normalise) so the room is not asked again before maxAgeDays.
 *  - fail: the request itself failed (timeout, network, bad body, a persistent 5xx/429 after
 *    safeHttp's retries). One room's trouble must not fail the page; nothing is recorded.
 * A 401/403 is an access problem for the whole connector, and a `deadline` is the slice
 * running out: both throw to the runner.
 */
async function fetchRoom(ctx, code) {
  let data;
  try {
    data = await ctx.http.getJson(locationUrl(ctx.config, code));
  } catch (err) {
    if (err?.code === "deadline") throw err;
    if (err?.code !== "http_status") return { fail: err };
    if (err.status === 401 || err.status === 403) throw err;
    if (err.status === 404) return { miss: "not_found" };
    if (err.status >= 400 && err.status < 500 && err.status !== 429) return { miss: "rejected" };
    return { fail: err };
  }
  if (!data || typeof data !== "object" || (data.type && !ROOM_TYPES.has(data.type))) return { miss: "not_a_room" };
  return { raw: { code, data } };
}

// A request the slice could not finish is not started: pacing + a typical answer must fit.
const outOfTime = (ctx) =>
  Number.isFinite(ctx.deadline) && ctx.now() + (ctx.config.minIntervalMs ?? 1000) + REQUEST_MARGIN_MS > ctx.deadline;

async function fetchPage(ctx, entity, cursor) {
  if (entity !== "room") return { records: [], next: null };
  const { codes, unparseable } = await roomInputSet(ctx);
  const rest = codes.filter((c) => c > (cursor?.after ?? ""));
  const batch = rest.slice(0, BATCH);
  const skipped = {};
  const bump = (reason) => {
    skipped[reason] = (skipped[reason] || 0) + 1;
  };
  if (!cursor && unparseable) skipped.unparseable_room = unparseable;
  const wanted = batch.length ? await needFetch(ctx, batch) : new Set();
  const records = [];
  let done = 0; // rooms of the batch handled (cached, fetched, missed or failed)
  let attempted = 0;
  let failed = 0;
  let failure = null;
  for (const code of batch) {
    if (!wanted.has(code)) {
      bump("cached");
      done += 1;
      continue;
    }
    // Always make progress on one request; after that, stop before the deadline.
    if (attempted > 0 && outOfTime(ctx)) break;
    attempted += 1;
    let r;
    try {
      r = await fetchRoom(ctx, code);
    } catch (err) {
      if (err?.code === "deadline" && done > 0) break; // resume here in the next slice
      throw err;
    }
    done += 1;
    if (r.raw) records.push(r.raw);
    else if (r.miss) {
      bump(r.miss);
      records.push({ code, miss: r.miss });
    } else {
      failure = r.fail;
      failed += 1;
      bump(failReason(r.fail));
    }
  }
  // Every room asked for failed: that is the service (or our access), not the rooms.
  if (failed > 0 && failed === attempted && !records.length) throw failure;
  const next = rest.length > done ? { after: batch[done - 1] } : null;
  return { records, next, skipped };
}

// ---- normalising ---------------------------------------------------------

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const round6 = (n) => Math.round(n * 1e6) / 1e6;

function computedText(data, pattern) {
  const list = Array.isArray(data.props?.computed) ? data.props.computed : [];
  return str(list.find((c) => c && pattern.test(String(c.name)))?.text);
}

function buildingNameOf(data, buildingCode) {
  const names = data.parent_names;
  if (!Array.isArray(names) || !names.length) return null;
  const at = Array.isArray(data.parents) ? data.parents.indexOf(buildingCode) : -1;
  return str(at >= 0 ? names[at] : names[names.length - 1]);
}

function geoOf(data) {
  const { lat, lon } = data.coords || {};
  const ok = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  return ok ? { lat: round6(lat), lng: round6(lon) } : {};
}

// "1.200", "1,200" and "1 200" (narrow no-break space) are twelve hundred, not one.
const SEAT_COUNT = /\d{1,3}(?:[.,'   ]\d{3})+|\d+/;
function seatsOf(data) {
  const text = computedText(data, /sitzpl|seats/i)?.match(SEAT_COUNT)?.[0];
  const n = text ? Number(text.replace(/\D/g, "")) : Number.NaN;
  return Number.isInteger(n) ? { seats: n } : {};
}

// Only fields NavigaTUM actually gave: an omitted field is never a write, so a
// sparse answer cannot blank what an earlier one filled.
function normalise(_ctx, entity, raw) {
  if (entity !== "room") return { ok: false, reason: "unsupported_entity" };
  const code = str(raw?.code);
  const data = raw?.data;
  // A miss (404, not a room, rejected) is stored as a row holding only the code and the
  // licence string: its fetched_at is the negative cache. It writes no field, so it never
  // blanks a room we have, and carries no name/navUrl/building, so students see nothing of it.
  if (code && raw?.miss) return { ok: true, record: { externalId: code, code, attribution: ATTRIBUTION } };
  if (!code || !data || typeof data !== "object") return { ok: false, reason: "not_an_object" };
  const [buildingCode, floor] = code.split(".");
  const fields = {
    name: str(data.name),
    usage: str(data.type_common_name),
    address: computedText(data, /adresse|address/i),
    buildingCode,
    floor,
    buildingName: buildingNameOf(data, buildingCode),
    ...geoOf(data),
    ...seatsOf(data),
  };
  const record = { externalId: code, code, navUrl: `https://${HOST}/room/${code}`, attribution: ATTRIBUTION };
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined) record[k] = v;
  return { ok: true, record };
}

export default {
  provider: "navigatum",
  namespace: "navigatum",
  entities: ["room"],
  serverSafe: true,
  requiresSecret: false,
  configSchema,
  hosts: () => [HOST],
  fetchPage,
  normalise,
};
