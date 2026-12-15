// Outbound course ids → local course, without a full catalogue read and a
// uuidv5 per course on every request. The table (id → { id, code } and
// code → id) is built once per tenant per warm instance and kept for TTL_MS.
//
// Like tenantCatalogueCache's per-instance Map it is out of reach of
// bustCatalogue (which only drops Redis keys), so the short TTL is the bound
// on how long a brand-new course 404s by id; a rename never matters, since the
// id is derived from courses.id, not the code. Keyed by tenant id and built
// from that tenant's rows with its slug, so tenants cannot see each other.

import { ids } from "./ids.js";
import { loadCourseIndex } from "./store.js";

const TTL_MS = 60_000;
const MAX_TENANTS = 50;
const memo = new Map(); // tenantId -> { at, built: Promise<{ byUuid, byCode }> }

/** Test seam only. */
export function _resetCourseIdIndex() {
  memo.clear();
}

async function build(db, tenant) {
  const byUuid = new Map();
  const byCode = new Map();
  for (const c of await loadCourseIndex(db, tenant.id)) {
    const uuid = ids.course(tenant.slug, c.id);
    byUuid.set(uuid, c);
    byCode.set(c.code, uuid);
  }
  return { byUuid, byCode };
}

/** The tenant's { byUuid: Map<uuid, { id, code }>, byCode: Map<code, uuid> }. */
export function courseIdIndex(db, tenant, now = Date.now()) {
  const hit = memo.get(tenant.id);
  if (hit && now - hit.at < TTL_MS) return hit.built;
  if (memo.size >= MAX_TENANTS) memo.delete(memo.keys().next().value);
  const built = build(db, tenant);
  memo.set(tenant.id, { at: now, built });
  // A failed build must not be served for a minute.
  built.catch(() => {
    if (memo.get(tenant.id)?.built === built) memo.delete(tenant.id);
  });
  return built;
}
