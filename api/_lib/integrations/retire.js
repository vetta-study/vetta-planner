// Retirement phase (02-data-model §3.3), run after every entity's fetch pass.
//
// Only entities whose pass COMPLETED in this run (every page processed) are
// considered — an aborted, failed or partial pass never produces candidates.
// Candidates are live links this run did not see (last_seen_run_id < run id;
// dry runs set it too, amendment 2, so a dry run previews its deletes). What
// happens to them is the adapter's call: draft-term sessions/exams deleted,
// published-term ones proposed, courses proposed discontinued, rooms never.
//
// Scope: a timetable row is a candidate only when its term is one this run
// actually fetched. That is the connector's declared scope (`retireScope`,
// e.g. config.timetableTermId or its terms list — intersected over every page
// of the pass, so a config edited mid-run never widens it), else the terms of
// the records the pass delivered. Changing a connection's term therefore never
// retires or deletes the rows of the term it no longer reads.

import { ADAPTERS } from "./entities/index.js";
import { loadTerms, termKey } from "./entities/shared.js";
import { loadUnseenLinks, retireLinksStatement } from "./links.js";
import { addError, addPreview, countsFor } from "./progress.js";

const BATCH = 200;

const scopeOf = (cursor, entity) => {
  cursor.scope ||= {};
  cursor.scope[entity] ||= { seen: [] };
  return cursor.scope[entity];
};

/** Records the terms of a page's canonical records as fetched by this pass. */
export function noteSeenTerms(cursor, entity, records) {
  const keys = records.filter((r) => r.term).map((r) => termKey(r.term));
  if (!keys.length) return;
  const s = scopeOf(cursor, entity);
  for (const k of keys) if (!s.seen.includes(k)) s.seen.push(k);
}

/**
 * Records the connector's declared scope for one fetch page: `termIds`
 * (timetable_terms ids) or undefined when the connector declares none. Every
 * page narrows it (intersection); anything but an id list declares nothing.
 */
export function noteDeclaredScope(cursor, entity, termIds) {
  if (termIds === undefined) return;
  const ids = Array.isArray(termIds) ? termIds.filter(Number.isInteger) : [];
  const s = scopeOf(cursor, entity);
  s.declared = Array.isArray(s.declared) ? s.declared.filter((id) => ids.includes(id)) : ids;
}

/** The timetable term ids this run's pass of `entity` covered. */
export async function scopeTermIds(rctx, cursor, entity) {
  const s = cursor.scope?.[entity];
  if (Array.isArray(s?.declared)) return new Set(s.declared);
  const terms = await loadTerms(rctx);
  return new Set((s?.seen || []).map((k) => terms.get(k)?.id).filter(Number.isInteger));
}

/**
 * A record of `entity` failed without naming its row (no id, or for sessions no
 * course code): any row may be its, so this run retires nothing of that entity.
 */
export function holdRetirement(state, entity, n) {
  state.cursor.retireHeld ||= {};
  if (!state.cursor.retireHeld[entity])
    addError(state, {
      entity,
      code: "retire_held",
      message: `retirement held: ${n} ${entity} record(s) failed without an id`,
    });
  state.cursor.retireHeld[entity] = true;
}

/** The next entity at or after `from` that is complete, not held and retirable, or -1. */
export function nextRetirable(entities, complete, from, held = {}) {
  for (let i = from; i < entities.length; i++) {
    if (complete[entities[i]] && !held[entities[i]] && ADAPTERS[entities[i]]?.retire) return i;
  }
  return -1;
}

/**
 * One retire step (≤ 200 candidates). Mutates state.cursor.
 * @returns {Promise<{statements: object[], done: boolean}>}
 */
export async function retireStep(rctx, state) {
  const cur = state.cursor;
  const i = nextRetirable(rctx.entities, cur.complete, cur.entityIndex, cur.retireHeld);
  if (i < 0) return { statements: [], done: true };
  if (i !== cur.entityIndex) {
    cur.entityIndex = i;
    cur.retireAfter = 0;
  }
  const entity = rctx.entities[i];
  const links = await loadUnseenLinks(rctx.db, {
    tenantId: rctx.tenantId,
    namespace: rctx.namespace,
    entity,
    runId: rctx.runId,
    afterId: cur.retireAfter || 0,
    limit: BATCH,
  });
  if (!links.length) {
    cur.entityIndex = i + 1;
    cur.retireAfter = 0;
    return { statements: [], done: false };
  }
  const r = await ADAPTERS[entity].retire(rctx, links, { termIds: await scopeTermIds(rctx, cur, entity) });
  const c = countsFor(state, entity);
  c.retireCandidates += r.previews.length;
  addPreview(state, r.previews);
  cur.retireAfter = links[links.length - 1].id;
  if (rctx.dryRun || !r.retireLinkIds.length) return { statements: [], done: false };
  c.retired += r.retireLinkIds.length;
  return { statements: [retireLinksStatement(rctx.db, rctx.tenantId, r.retireLinkIds)], done: false };
}
