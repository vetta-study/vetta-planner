// Scheduling-office export (docs/integrations/03-spec.md §I4.5, privacy class
// C5): aggregate planned demand per programme term, JSON or CSV. Never a
// per-student row, a user/plan id or cohort code, or a cell under
// MIN_COHORT_K distinct students — getDemandForecast drops those in SQL and
// serialize.enforceFloor drops them again.
//
// Cost: getDemandForecast aggregates every current plan of the tenant. The
// result is cached per tenant (Redis, and a small per-instance memo for when
// Redis is absent) for DEMAND_TTL_S, so a key polling at its full rate costs one
// aggregation per tenant per ten minutes, not one per request.

import { demandTermLabeller, demandToCsv, getDemandForecast } from "../admin/institutionDemand.js";
import { cacheGet, cacheSet } from "../cache.js";
import { courseIdIndex } from "./courseIds.js";
import { demandOut, enforceFloor } from "./serialize.js";

const DEMAND_TTL_S = 600;
const MEMO_MAX = 50;
const memo = new Map(); // tenantId -> { at, value }
// v2: the shared entry is { at, value }, so a memo copied from it can keep its age.
const cacheKey = (tenantId) => `oeapi:demand:v2:${tenantId}`;

/** Test seam only. */
export function _resetDemandMemo() {
  memo.clear();
}

function memoGet(tenantId, now) {
  const hit = memo.get(tenantId);
  return hit && now - hit.at < DEMAND_TTL_S * 1000 ? hit.value : null;
}

function memoSet(tenantId, value, now) {
  if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value);
  memo.set(tenantId, { at: now, value });
}

/** The tenant's full, floored forecast (all programme terms), cached. */
export async function cachedForecast(db, tenantId, now = Date.now()) {
  const local = memoGet(tenantId, now);
  if (local) return local;
  const shared = await cacheGet(cacheKey(tenantId));
  if (shared?.value && Number.isFinite(shared.at)) {
    // The memo dies with the shared entry it was copied from, not a TTL after the copy.
    memoSet(tenantId, shared.value, shared.at);
    return shared.value;
  }
  const raw = await getDemandForecast(db, tenantId, { topN: Number.POSITIVE_INFINITY });
  // `electives` duplicates the same cells; the API does not serve it.
  const value = enforceFloor({ terms: raw.terms.map(({ electives: _e, truncated: _t, ...t }) => t) });
  await cacheSet(cacheKey(tenantId), { at: now, value }, DEMAND_TTL_S);
  memoSet(tenantId, value, now);
  return value;
}

const PROGRAMME_TERM = /^(?:[1-9]|1[0-2])$/;

/** Query → { programmeTerm } or { error: [status, code, detail] }. */
export function demandParams(query) {
  if (query.academicSession !== undefined)
    return { error: [400, "unsupported_parameter", "academicSession is not available yet; use programmeTerm"] };
  if (query.programmeTerm === undefined) return { programmeTerm: null };
  if (typeof query.programmeTerm !== "string" || !PROGRAMME_TERM.test(query.programmeTerm))
    return { error: [400, "bad_parameter", "programmeTerm must be an integer 1..12"] };
  return { programmeTerm: Number(query.programmeTerm) };
}

/** GET /scheduling/demand → { json } or { csv, filename } (format decided by the router). */
export async function demand({ db, tenant, query, csv }) {
  const params = demandParams(query);
  if (params.error) return { problem: params.error };
  const [full, index] = await Promise.all([cachedForecast(db, tenant.id), csv ? null : courseIdIndex(db, tenant)]);
  const floored = {
    ...full,
    terms: params.programmeTerm ? full.terms.filter((t) => t.term === params.programmeTerm) : full.terms,
  };
  if (csv) {
    const day = new Date().toISOString().slice(0, 10);
    return { csv: demandToCsv(floored, demandTermLabeller(tenant)), filename: `demand-${tenant.slug}-${day}.csv` };
  }
  return { json: demandOut(floored, index.byCode) };
}
