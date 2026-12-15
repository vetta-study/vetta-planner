// external_ids reads and write statements (02-data-model §1). Every statement
// carries tenant_id; the upsert's conflict target starts with tenant_id, so it
// can only ever meet a row of the same tenant.

import { and, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { EXTERNAL_ID_COLUMNS } from "../../../db/columns.js";

const EI = () => schema.externalIds;

/** Links of one (namespace, entity) by external id and/or by local row id. */
export async function loadLinks(db, { tenantId, namespace, entity, externalIds = [], localTable, localIds = [] }) {
  const by = [];
  if (externalIds.length) by.push(inArray(EI().externalId, externalIds));
  if (localIds.length && localTable) by.push(and(eq(EI().localTable, localTable), inArray(EI().localId, localIds)));
  if (!by.length) return [];
  return db
    .select(EXTERNAL_ID_COLUMNS)
    .from(EI())
    .where(and(eq(EI().tenantId, tenantId), eq(EI().namespace, namespace), eq(EI().entity, entity), or(...by)));
}

/**
 * Upsert one link as seen by `runId` (applying runs). `applied` replaces the
 * stored map; retired_at is cleared (a record that reappears is live again).
 */
export function upsertLinkStatement(db, { tenantId, namespace, entity, runId }, link) {
  const now = new Date();
  const values = {
    tenantId,
    namespace,
    entity,
    externalId: link.externalId,
    localTable: link.localTable,
    localId: link.localId ?? null,
    localCode: link.localCode ?? null,
    remoteHash: link.remoteHash ?? null,
    applied: link.applied || {},
    lastSeenAt: now,
    lastSeenRunId: runId,
    retiredAt: null,
  };
  const { tenantId: _t, namespace: _n, entity: _e, externalId: _x, ...set } = values;
  return db
    .insert(EI())
    .values(values)
    .onConflictDoUpdate({ target: [EI().tenantId, EI().namespace, EI().entity, EI().externalId], set });
}

/**
 * Dry runs touch nothing but this: the existing links they saw get
 * last_seen_run_id = run id (amendment 2), so the retire phase of the same dry
 * run can show what an applying run would delete or retire.
 */
export function bumpSeenStatement(db, tenantId, runId, linkIds) {
  return db
    .update(EI())
    .set({ lastSeenRunId: runId })
    .where(and(eq(EI().tenantId, tenantId), inArray(EI().id, linkIds)));
}

/** Marks links retired (their local row was deleted, or retirement accepted). */
export function retireLinksStatement(db, tenantId, linkIds) {
  return db
    .update(EI())
    .set({ retiredAt: new Date() })
    .where(and(eq(EI().tenantId, tenantId), inArray(EI().id, linkIds)));
}

/** Updates one link's applied map (after an accepted proposal). */
export function setAppliedStatement(db, tenantId, linkId, applied) {
  return db
    .update(EI())
    .set({ applied })
    .where(and(eq(EI().tenantId, tenantId), eq(EI().id, linkId)));
}

/** Retirement candidates: live links this run did not see, id-ordered from `afterId`. */
export async function loadUnseenLinks(db, { tenantId, namespace, entity, runId, afterId = 0, limit = 200 }) {
  return db
    .select(EXTERNAL_ID_COLUMNS)
    .from(EI())
    .where(
      and(
        eq(EI().tenantId, tenantId),
        eq(EI().namespace, namespace),
        eq(EI().entity, entity),
        isNull(EI().retiredAt),
        or(isNull(EI().lastSeenRunId), lt(EI().lastSeenRunId, runId)),
        gt(EI().id, afterId)
      )
    )
    .orderBy(EI().id)
    .limit(limit);
}

/**
 * Records whose target could not be resolved this page (unknown course, …)
 * still count as seen, so a transient skip never turns their rows into
 * retirement candidates.
 */
export function markSeenStatement(db, { tenantId, namespace, entity, runId }, externalIds) {
  return db
    .update(EI())
    .set({ lastSeenRunId: runId })
    .where(
      and(
        eq(EI().tenantId, tenantId),
        eq(EI().namespace, namespace),
        eq(EI().entity, entity),
        inArray(EI().externalId, externalIds)
      )
    );
}

/**
 * Session records skipped this page, by course code (their series ordinal may
 * differ from their links' after pairing): every link of those courses counts
 * as seen, so no row of theirs becomes a retirement candidate.
 */
export function markSeenByCodeStatement(db, { tenantId, namespace, entity, runId }, codes) {
  return db
    .update(EI())
    .set({ lastSeenRunId: runId })
    .where(
      and(
        eq(EI().tenantId, tenantId),
        eq(EI().namespace, namespace),
        eq(EI().entity, entity),
        inArray(EI().localCode, codes)
      )
    );
}

/** The id an old link is re-keyed to when its external id moved to another row (≤ 128 chars, unique by link id). */
export const movedExternalId = (link) => `${String(link.externalId).slice(0, 100)}#moved:${link.id}`;

/** Re-keys one link to `externalId` (its record now belongs to another local row). */
export function rekeyLinkStatement(db, tenantId, { id, externalId }) {
  return db
    .update(EI())
    .set({ externalId })
    .where(and(eq(EI().tenantId, tenantId), eq(EI().id, id)));
}
