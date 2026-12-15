// CAMPUSonline Public REST ("co-oauth") — the ONE place its field names live
// (docs/integrations/03-spec.md §I2a). Every name below is [U]nverified: TUM has not
// granted a client yet (docs/integrations/04-tum-access-request.md), so the shapes
// come from the research notes (00-api-landscape-research.md §1: Connectum rooms
// carry a room code, seats, floor, address, `arch_name`, usage) and CAMPUSonline
// community naming. Each logical field lists the response keys tried in order, so
// a real recording needs a change in THIS file and its fixtures — nowhere else.
//
// Pure: raw JSON in, canonical records (02-data-model.md §4) or { reason } out.

import { utcToWall } from "../../../../../src/lib/timetable/icsParse.js";
import { groupLabel, isDefault, KIND_BY_TYPE, kindFromTitle } from "./ee.js";

/** Default resource paths, relative to config.baseUrl. Rooms are [D] (NavigaTUM's scraper), the rest [U]. */
export const DEFAULT_PATHS = {
  courses: "/co/public/api/courses",
  appointments: "/co/public/api/appointments",
  rooms: "/co/connectum/api/rooms",
  organisations: "/co/public/api/organisations",
};

/** Query parameter that selects the term on the appointments endpoint [U]. */
export const TERM_PARAM = "termId";

/**
 * Query parameter that narrows the appointments endpoint to one module [U]. The session pass
 * asks for one catalogue module at a time (index.js), so it never has to hold a whole term.
 */
export const MODULE_PARAM = "moduleCode";

const TRY = {
  course: {
    id: ["id", "courseId", "moduleId"],
    code: ["moduleCode", "code", "identifier"],
    name: ["title.en", "name.en", "title", "name"],
    nameDe: ["title.de", "name.de"],
    ec: ["ects", "credits", "ec"],
  },
  appointment: {
    courseId: ["courseId", "course.id"],
    code: ["moduleCode", "courseCode", "course.moduleCode"],
    start: ["start", "startDateTime", "from"],
    end: ["end", "endDateTime", "to"],
    status: ["status"],
    type: ["type", "appointmentType"],
    courseType: ["courseType", "course.type"],
    title: ["courseTitle", "course.title", "title"],
    group: ["group.name", "group", "groupName"],
    room: ["roomCode", "room.code", "room.name", "resourceName"],
  },
  room: {
    code: ["room_code", "roomCode", "code"],
    name: ["name", "room_name"],
    buildingCode: ["building_code", "buildingCode"],
    buildingName: ["building_name", "buildingName", "building.name"],
    address: ["address"],
    floor: ["floor"],
    seats: ["seats_sitting", "seatsSitting", "seats"],
    usage: ["usage", "usage_type", "usageType"],
  },
  organisation: {
    id: ["id", "organisationId"],
    code: ["code", "designation"],
    name: ["name.en", "name", "name.de"],
    nameDe: ["name.de"],
  },
};

const at = (obj, path) => path.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);

function pick(raw, entity, field) {
  for (const path of TRY[entity][field]) {
    const v = at(raw, path);
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return null;
}

const text = (v) => {
  if (v && typeof v === "object") return text(v.en ?? v.de ?? null);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};
const num = (v) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

/** The records of one list response: an array, or the usual wrapper keys. */
export function listOf(body) {
  if (Array.isArray(body)) return body;
  for (const key of ["items", "content", "data", "results", "resource"])
    if (Array.isArray(body?.[key])) return body[key];
  return [];
}

// Paging metadata of a list response [U], as key paths (a key may itself hold a dot).
const TOTAL_KEYS = [["total"], ["totalCount"], ["totalElements"], ["totalItems"], ["page", "totalElements"]];
const NEXT_KEYS = [["next"], ["nextLink"], ["links", "next"], ["_links", "next"], ["@odata.nextLink"]];
const atPath = (obj, keys) => keys.reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), obj);

/**
 * What a list response says about the pages after it: { total } when it carries a record total,
 * { more } when it names its next link (null/absent link value = no more), else {}: nothing known.
 */
export function listPaging(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  for (const keys of TOTAL_KEYS) {
    const n = atPath(body, keys);
    if (Number.isInteger(n) && n >= 0) return { total: n };
  }
  for (const keys of NEXT_KEYS) {
    const parent = atPath(body, keys.slice(0, -1));
    if (parent && typeof parent === "object" && Object.hasOwn(parent, keys.at(-1)))
      return { more: Boolean(parent[keys.at(-1)]) };
  }
  return {};
}

// ---- entities ------------------------------------------------------------

const set = (out, key, value) => {
  if (value !== null && value !== undefined) out[key] = value;
};

export function normaliseCourse(raw) {
  const code = text(pick(raw, "course", "code"));
  if (!code) return { ok: false, reason: "missing_code" };
  const record = { externalId: String(pick(raw, "course", "id") ?? code), code };
  set(record, "name", text(pick(raw, "course", "name")));
  set(record, "nameDe", text(pick(raw, "course", "nameDe")));
  set(record, "ec", num(pick(raw, "course", "ec")));
  return { ok: true, record };
}

export function normaliseRoom(raw) {
  const code = text(pick(raw, "room", "code"));
  if (!code) return { ok: false, reason: "missing_code" };
  const record = { externalId: code, code };
  for (const f of ["name", "buildingCode", "buildingName", "address", "floor", "usage"])
    set(record, f, text(pick(raw, "room", f)));
  const seats = num(pick(raw, "room", "seats"));
  set(record, "seats", seats !== null && Number.isInteger(seats) && seats >= 0 ? seats : null);
  return { ok: true, record };
}

/** An organisation unit. The core has no adapter for it yet: it is fetched and counted `unsupported_target`. */
export function normaliseOrganisation(raw) {
  const id = pick(raw, "organisation", "id");
  const code = text(pick(raw, "organisation", "code"));
  if (id === null && !code) return { ok: false, reason: "missing_id" };
  const record = { externalId: String(id ?? code), code };
  set(record, "name", text(pick(raw, "organisation", "name")));
  set(record, "nameDe", text(pick(raw, "organisation", "nameDe")));
  return { ok: true, record };
}

// ---- appointments -> dated events -----------------------------------------

const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

/** "YYYY-MM-DDTHH:MM" wall time in `tz`: an instant (with offset) is converted, a floating time is taken as wall time. */
export function wallTime(iso, tz) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso)) return null;
  if (!HAS_OFFSET.test(iso)) return iso.slice(0, 16);
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : utcToWall(ms, tz);
}

function kindOf(raw) {
  const type = text(pick(raw, "appointment", "courseType"));
  return (type && KIND_BY_TYPE[type.toUpperCase()]) || kindFromTitle(text(pick(raw, "appointment", "title")) || "");
}

/**
 * One appointment → { event } (code, kind, group, from, to, room in `tz` wall time) or { skip: reason }.
 * Only confirmed class dates ("A", Abhaltung) count, like the public path. An appointment that
 * names no module code takes `fallbackCode` — the module the listing was asked for (MODULE_PARAM).
 */
export function appointmentToEvent(raw, { tz, fallbackCode = "" }) {
  const status = text(pick(raw, "appointment", "status"));
  if (status && status.toUpperCase() !== "CONFIRMED") return { skip: "not_confirmed" };
  const type = text(pick(raw, "appointment", "type"));
  if (type && type.toUpperCase() !== "A") return { skip: "not_a_class_date" };
  const code = (text(pick(raw, "appointment", "code")) || fallbackCode || "").toUpperCase();
  if (!code) return { skip: "no_module_code" };
  const from = wallTime(pick(raw, "appointment", "start"), tz);
  const to = wallTime(pick(raw, "appointment", "end"), tz);
  if (!from || !to || from.slice(0, 10) !== to.slice(0, 10) || to <= from) return { skip: "bad_time" };
  const name = text(pick(raw, "appointment", "group"));
  const group = !name || isDefault(name) ? "" : groupLabel(name);
  const room = text(pick(raw, "appointment", "room")) || "";
  return { event: { code, kind: kindOf(raw), group, from, to, room } };
}
