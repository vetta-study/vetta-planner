// Database access for the personal calendar (integrations spec §I3.2–§I3.3).
// Every student-scoped read and write is keyed by BOTH tenant_id and user_id
// from the session context — never by a client-supplied id. Matching reads
// only this tenant's courses and external_ids. The one cross-tenant statement
// is purgeUnusedSources (the I1 cron's housekeeping), which deletes by age.
//
// url_ciphertext is selected in exactly one place, readSealedUrl().

import { and, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { PERSONAL_CALENDAR_EVENT_COLUMNS, PERSONAL_CALENDAR_SOURCE_COLUMNS } from "../../../db/columns.js";
import { isDivisionByZero, isUndefinedTable } from "../pgErrors.js";

const PCS = () => schema.personalCalendarSources;
const PCE = () => schema.personalCalendarEvents;
const INSERT_CHUNK = 500;
export const PURGE_BATCH = 500;

const own = (T, tenantId, userId) => and(eq(T.tenantId, tenantId), eq(T.userId, userId));

// A source row an in-flight refresh works on: the public columns plus the
// fingerprint of the link it was started for. The fingerprint is what a write
// back compares against — a newly pasted link has another one — and it never
// leaves this module's callers (service.js builds every response by name).
const WORKING_SOURCE = () => ({ ...PERSONAL_CALENDAR_SOURCE_COLUMNS, urlFingerprint: PCS().urlFingerprint });

// The row, but only while it still holds the link the refresh was started for.
const sameLink = (source) =>
  and(
    eq(PCS().id, source.id),
    own(PCS(), source.tenantId, source.userId),
    eq(PCS().urlFingerprint, source.urlFingerprint)
  );

// Placed first in a batch: locks the source row and divides by zero (aborting
// the whole batch, the timetableEditor pattern) when the link was replaced or
// disconnected since the refresh read it.
const pinLink = (db, source) =>
  db.execute(
    sql`SELECT 1 / count(*)::int AS link_unchanged FROM (SELECT 1 FROM personal_calendar_sources WHERE id = ${source.id} AND tenant_id = ${source.tenantId} AND user_id = ${source.userId} AND url_fingerprint = ${source.urlFingerprint} FOR UPDATE) AS pinned`
  );

/** The AAD that binds a sealed URL to its row: a ciphertext copied to another student's row does not open. */
export const personalFeedAad = (tenantId, userId) => `personal_calendar_sources:${tenantId}:${userId}`;

export async function readSource(db, tenantId, userId) {
  const [row] = await db
    .select(PERSONAL_CALENDAR_SOURCE_COLUMNS)
    .from(PCS())
    .where(own(PCS(), tenantId, userId))
    .limit(1);
  return row || null;
}

export async function readSealedUrl(db, tenantId, userId) {
  const [row] = await db
    .select({ urlCiphertext: PCS().urlCiphertext })
    .from(PCS())
    .where(own(PCS(), tenantId, userId))
    .limit(1);
  return row?.urlCiphertext ?? null;
}

/** One source per student per tenant: a new paste replaces the URL and clears the events. */
export async function upsertSource(db, { tenantId, userId, sealed, keyVersion, fingerprint, host }) {
  const fresh = {
    urlCiphertext: sealed,
    urlKeyVersion: keyVersion,
    urlFingerprint: fingerprint,
    host,
    status: "pending",
    lastError: null,
    etag: null,
    lastModified: null,
    eventCount: 0,
    lastFetchedAt: null,
    lastSuccessAt: null,
    lastUsedAt: new Date(),
  };
  const [, rows] = await db.batch([
    db.delete(PCE()).where(own(PCE(), tenantId, userId)),
    db
      .insert(PCS())
      .values({ tenantId, userId, ...fresh })
      .onConflictDoUpdate({ target: [PCS().userId, PCS().tenantId], set: fresh })
      .returning(WORKING_SOURCE()),
  ]);
  return rows[0];
}

/**
 * Takes the refresh: stamps last_fetched_at only when it is older than 15
 * minutes or unset, so two tabs never fetch at once and an erroring link is
 * not re-fetched on every request. → the source, or null.
 */
export async function claimRefresh(db, tenantId, userId) {
  const due = or(isNull(PCS().lastFetchedAt), lt(PCS().lastFetchedAt, sql`now() - interval '15 minutes'`));
  const [row] = await db
    .update(PCS())
    .set({ lastFetchedAt: sql`now()`, lastUsedAt: sql`now()` })
    .where(and(own(PCS(), tenantId, userId), due))
    .returning(WORKING_SOURCE());
  return row || null;
}

/** Any use of the feature keeps the source alive (180-day retention counts from here). */
export function touchUsed(db, tenantId, userId) {
  return db
    .update(PCS())
    .set({ lastUsedAt: sql`now()` })
    .where(own(PCS(), tenantId, userId));
}

/** readSource and touchUsed in one statement (the status read): → the source, or null. */
export async function touchSource(db, tenantId, userId) {
  const [row] = await db
    .update(PCS())
    .set({ lastUsedAt: sql`now()` })
    .where(own(PCS(), tenantId, userId))
    .returning(PERSONAL_CALENDAR_SOURCE_COLUMNS);
  return row || null;
}

function eventRows(source, events) {
  const seen = new Set();
  const rows = [];
  for (const e of events) {
    if (seen.has(e.uidHash)) continue;
    seen.add(e.uidHash);
    rows.push({ ...e, sourceId: source.id, tenantId: source.tenantId, userId: source.userId });
  }
  return rows;
}

/**
 * Replaces the source's events in one transaction and marks it ok — compare and
 * set on the link: → the number of events saved, or null when the student
 * pasted another link (or disconnected) while this refresh was fetching, in
 * which case nothing is written.
 */
export async function saveEvents(db, source, events, { etag, lastModified }) {
  const rows = eventRows(source, events);
  const statements = [
    pinLink(db, source),
    db.delete(PCE()).where(and(eq(PCE().sourceId, source.id), own(PCE(), source.tenantId, source.userId))),
  ];
  for (let i = 0; i < rows.length; i += INSERT_CHUNK)
    statements.push(
      db
        .insert(PCE())
        .values(rows.slice(i, i + INSERT_CHUNK))
        .onConflictDoNothing()
    );
  statements.push(
    db
      .update(PCS())
      .set({
        status: "ok",
        lastError: null,
        eventCount: rows.length,
        etag,
        lastModified,
        lastFetchedAt: sql`now()`,
        lastSuccessAt: sql`now()`,
      })
      .where(sameLink(source))
  );
  try {
    await db.batch(statements);
  } catch (err) {
    if (isDivisionByZero(err)) return null;
    throw err;
  }
  return rows.length;
}

/**
 * 304: keep the events, drop this source's ones that ended more than 180 days
 * ago and recount — compare and set on the link like saveEvents. → the event
 * count after, or null when the link was replaced or disconnected meanwhile
 * (nothing is written).
 */
export async function markNotModified(db, source) {
  const mine = and(eq(PCE().sourceId, source.id), own(PCE(), source.tenantId, source.userId));
  try {
    const results = await db.batch([
      pinLink(db, source),
      db.delete(PCE()).where(and(mine, lt(PCE().endsAt, sql`now() - interval '180 days'`))),
      db
        .update(PCS())
        .set({
          status: "ok",
          lastError: null,
          // Same transaction, after the delete: the count of what is left.
          eventCount: sql`(SELECT count(*)::int FROM personal_calendar_events WHERE source_id = ${source.id})`,
          lastFetchedAt: sql`now()`,
          lastSuccessAt: sql`now()`,
        })
        .where(sameLink(source))
        .returning({ eventCount: PCS().eventCount }),
    ]);
    return results[2]?.[0]?.eventCount ?? null;
  } catch (err) {
    if (isDivisionByZero(err)) return null;
    throw err;
  }
}

/** Records a failed fetch — only while the source still holds the link that failed. */
export function markError(db, source, code) {
  return db.update(PCS()).set({ status: "error", lastError: code, lastFetchedAt: sql`now()` }).where(sameLink(source));
}

/** Disconnect: a hard delete of the source and its events. */
export async function deleteSource(db, tenantId, userId) {
  await db.batch([
    db.delete(PCE()).where(own(PCE(), tenantId, userId)),
    db.delete(PCS()).where(own(PCS(), tenantId, userId)),
  ]);
}

/** Events overlapping [from, to). */
export function listEvents(db, tenantId, userId, from, to) {
  return db
    .select(PERSONAL_CALENDAR_EVENT_COLUMNS)
    .from(PCE())
    .where(and(own(PCE(), tenantId, userId), lt(PCE().startsAt, to), gt(PCE().endsAt, from)))
    .orderBy(PCE().startsAt)
    .limit(5000);
}

export function courseEventRows(db, tenantId, userId) {
  const E = PCE();
  return db
    .select({
      courseCode: E.courseCode,
      matchKind: E.matchKind,
      kind: E.kind,
      startsAt: E.startsAt,
      title: E.title,
      status: E.status,
    })
    .from(E)
    .where(own(E, tenantId, userId))
    .limit(10_000);
}

/** This tenant's course names for matching (the DE name only, not the whole i18n block). */
export function tenantCourseNames(db, tenantId) {
  const C = schema.courses;
  return db
    .select({ code: C.code, name: C.name, deName: sql`${C.i18n}->'de'->>'name'` })
    .from(C)
    .where(eq(C.tenantId, tenantId));
}

export async function tenantCourseFacts(db, tenantId, codes) {
  if (!codes.length) return new Map();
  const C = schema.courses;
  const rows = await db
    .select({ code: C.code, name: C.name, ec: C.ec })
    .from(C)
    .where(and(eq(C.tenantId, tenantId), inArray(C.code, codes)));
  return new Map(rows.map((r) => [r.code, { name: r.name, ec: r.ec }]));
}

/** LV number → course code, from this tenant's TUMonline offering ids (I2a). */
export async function offeringCodes(db, tenantId, lvIds) {
  if (!lvIds.length) return new Map();
  const X = schema.externalIds;
  const rows = await db
    .select({ externalId: X.externalId, localCode: X.localCode })
    .from(X)
    .where(
      and(
        eq(X.tenantId, tenantId),
        eq(X.namespace, "tumonline"),
        eq(X.entity, "offering"),
        inArray(X.externalId, lvIds),
        isNull(X.retiredAt)
      )
    );
  return new Map(rows.filter((r) => r.localCode).map((r) => [r.externalId, r.localCode]));
}

/**
 * F5 retention, run by the integrations cron: sources unused for 180 days
 * (last_used_at) are deleted, at most PURGE_BATCH per tick; their events go
 * with them through the (source_id, tenant_id, user_id) FK cascade. The
 * delete re-checks last_used_at, so a link the student used after the select
 * (touchUsed, claimRefresh) is kept. → the number of sources deleted.
 */
export async function purgeUnusedSources(db) {
  const unused = lt(PCS().lastUsedAt, sql`now() - interval '180 days'`);
  try {
    const stale = await db.select({ id: PCS().id }).from(PCS()).where(unused).limit(PURGE_BATCH);
    const ids = stale.map((r) => r.id);
    if (!ids.length) return 0;
    const deleted = await db
      .delete(PCS())
      .where(and(inArray(PCS().id, ids), unused))
      .returning({ id: PCS().id });
    return deleted.length;
  } catch (err) {
    // Code shipped before migration 0070: no table, so nothing to retain. Not
    // gated on the tenant flag — a link must still age out after a tenant
    // switches the feature off.
    if (isUndefinedTable(err)) return 0;
    throw err;
  }
}
