// Room adapter (02-data-model §4.5). Rooms are matched by link, else by code;
// never deleted by a connector (fetched_at ages instead). NavigaTUM rows are
// licensed (ODbL): the CHECK refuses a navigatum row without attribution.

import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../../../db/client.js";
import { CAMPUS_ROOM_COLUMNS } from "../../../../db/columns.js";
import { loadLinks } from "../links.js";
import { hashValue } from "../policy.js";
import { isInt, strOrNull } from "./shared.js";

const FIELDS = [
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
  "attribution",
];
const MAX = { buildingCode: 32, floor: 16, usage: 64, attribution: 128 };
const SOURCE = { navigatum: "navigatum", campusonline: "campusonline" };
const coord = (v, lim) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= lim ? v : null);

/**
 * Canonical room record, or { reason }. A NavigaTUM record must carry its
 * attribution (ODbL; campus_rooms_attribution_check): without it the record is
 * skipped here, as one record — at the database the CHECK would fail the whole
 * page's batch.
 */
export function checkRoom(r, rctx = {}) {
  const code = strOrNull(r.code ?? r.externalId, 64);
  if (!code) return { reason: "missing_code" };
  const out = { externalId: strOrNull(r.externalId, 128) || code, code };
  for (const f of ["name", "buildingName", "address"]) if (f in r) out[f] = strOrNull(r[f], 500);
  for (const f of ["buildingCode", "floor", "usage", "attribution"]) if (f in r) out[f] = strOrNull(r[f], MAX[f]);
  if ("lat" in r || "lng" in r) {
    out.lat = coord(r.lat, 90);
    out.lng = coord(r.lng, 180);
    if ((out.lat === null) !== (out.lng === null)) return { reason: "bad_geo" };
  }
  if ("seats" in r) out.seats = isInt(r.seats, 0, 100000) ? r.seats : null;
  if ("navUrl" in r) out.navUrl = typeof r.navUrl === "string" && r.navUrl.startsWith("https://") ? r.navUrl : null;
  if (rctx.provider === "navigatum" && !out.attribution) return { reason: "missing_attribution" };
  return out;
}

const canonical = (row) => {
  const out = Object.fromEntries(FIELDS.map((f) => [f, row[f] ?? null]));
  out.lat = row.lat == null ? null : Number(row.lat);
  out.lng = row.lng == null ? null : Number(row.lng);
  return out;
};

async function match(rctx, records) {
  const CR = schema.campusRooms;
  const codes = [...new Set(records.map((r) => r.code))];
  const rows = await rctx.db
    .select(CAMPUS_ROOM_COLUMNS)
    .from(CR)
    .where(and(eq(CR.tenantId, rctx.tenantId), inArray(CR.code, codes)));
  const links = await loadLinks(rctx.db, {
    tenantId: rctx.tenantId,
    namespace: rctx.namespace,
    entity: "room",
    externalIds: records.map((r) => r.externalId),
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const linkByExt = new Map(links.map((l) => [l.externalId, l]));
  const pairs = records.map((record) => {
    const link = linkByExt.get(record.externalId) || null;
    const row = (link && byId.get(link.localId)) || byCode.get(record.code) || null;
    const ref = row ? { table: "campus_rooms", id: row.id, code: row.code } : null;
    return { record, row, link, ref, local: row ? canonical(row) : null };
  });
  return { pairs, skipped: [] };
}

function writeStatement(rctx, item, now) {
  const CR = schema.campusRooms;
  const source = SOURCE[rctx.provider] || "manual";
  if (item.action === "create") {
    return rctx.db
      .insert(CR)
      .values({ tenantId: rctx.tenantId, code: item.record.code, ...item.writes, source, fetchedAt: now })
      .onConflictDoNothing()
      .returning({ id: CR.id, code: CR.code });
  }
  return rctx.db
    .update(CR)
    .set({ ...item.writes, fetchedAt: now, updatedAt: now })
    .where(and(eq(CR.id, item.ref.id), eq(CR.tenantId, rctx.tenantId)))
    .returning({ id: CR.id, code: CR.code });
}

// A looked-up room that needed no write (unchanged, or held back) still ages
// from now: fetched_at is the connector's cache (NavigaTUM skips fresh rooms).
function touchStatement(rctx, item, now) {
  const CR = schema.campusRooms;
  return rctx.db
    .update(CR)
    .set({ fetchedAt: now })
    .where(and(eq(CR.id, item.row.id), eq(CR.tenantId, rctx.tenantId)));
}

async function apply(rctx, items) {
  const now = new Date();
  const changed = items.filter((i) => i.action === "create" || i.action === "update");
  const touched = items.filter((i) => !changed.includes(i) && i.row);
  const statements = [
    ...changed.map((i) => writeStatement(rctx, i, now)),
    ...touched.map((i) => touchStatement(rctx, i, now)),
  ];
  const results = statements.length ? await rctx.db.batch(statements) : [];
  const rowOf = new Map(changed.map((i, n) => [i, results[n]?.[0] || null]));
  const links = [];
  const errors = [];
  for (const i of items) {
    const row = rowOf.has(i) ? rowOf.get(i) : i.row;
    if (!row) errors.push({ item: i, code: "room_conflict", message: "room code written meanwhile" });
    else
      links.push({
        externalId: i.record.externalId,
        localTable: "campus_rooms",
        localId: row.id,
        localCode: row.code,
        applied: i.applied,
      });
  }
  return { links, errors };
}

// Accepted held fields (admin-edited rooms the admin now lets the source win).
async function accept(rctx, entries) {
  const CR = schema.campusRooms;
  const ids = entries.map((e) => e.preview.local?.id).filter(Number.isInteger);
  const rows = ids.length
    ? await rctx.db
        .select(CAMPUS_ROOM_COLUMNS)
        .from(CR)
        .where(and(eq(CR.tenantId, rctx.tenantId), inArray(CR.id, ids)))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const applied = [];
  const stale = [];
  for (const e of entries) {
    const row = byId.get(e.preview.local?.id);
    const local = row ? canonical(row) : null;
    if (!row || e.retire || e.fields.some((f) => hashValue(local[f]) !== e.preview.fields[f].localHash)) {
      stale.push(e);
      continue;
    }
    const set = Object.fromEntries(e.fields.map((f) => [f, e.preview.fields[f].remote]));
    await rctx.db
      .update(CR)
      .set({ ...set, updatedAt: new Date() })
      .where(and(eq(CR.id, row.id), eq(CR.tenantId, rctx.tenantId)));
    applied.push(e);
  }
  return { applied, stale };
}

export const roomAdapter = { entity: "room", localTable: "campus_rooms", check: checkRoom, match, apply, accept };
