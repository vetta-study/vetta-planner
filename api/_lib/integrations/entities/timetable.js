// Session and exam adapters (02-data-model §4.3, §4.4).
//
// Contract with connectors: one page carries EVERY session (or exam) record of
// each (term, course) it touches — pairing is per course-term.
//
// Writes go through saveCourseTimetable (api/_lib/admin/timetableEditor.js,
// amendment 1): the admin editor's own validation, update-preserving diff,
// term lock and term-date check, and the timetable cache bust. A connector can
// therefore never write a row the editor would refuse, and ids (calendar UIDs)
// stay stable across syncs. The admin's `note` is never written.

import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../../../db/client.js";
import { TIMETABLE_EXAM_COLUMNS, TIMETABLE_SESSION_COLUMNS } from "../../../../db/columns.js";
import { KINDS } from "../../../../src/lib/timetable/attended.js";
import { isIsoDate } from "../../../../src/lib/timetable/dates.js";
import { examKey, slotKey, timesOk } from "../../../../src/lib/timetable/rows.js";
import { saveCourseTimetable } from "../../admin/timetableEditor.js";
import { bustTimetableCache } from "../../timetableData.js";
import { loadLinks, movedExternalId } from "../links.js";
import { hashValue } from "../policy.js";
import { pairExams, pairSessions } from "./pairing.js";
import {
  groupBy,
  isInt,
  liveCourseCodes,
  loadTerms,
  normCode,
  resolveCourseCodes,
  splitMissingTerms,
  strOrNull,
  termKey,
  termsById,
} from "./shared.js";

const SESSION_FIELDS = ["kind", "groupLabel", "weekday", "startMin", "endMin", "weeks", "room"];
const EXAM_FIELDS = ["date", "startMin", "endMin", "room", "label"];
const pick = (o, fields) => Object.fromEntries(fields.map((f) => [f, o[f] ?? null]));
const times = (r) => ({ startMin: r.startMin, endMin: r.endMin });

function base(r) {
  const externalId = strOrNull(r.externalId, 128);
  const term = { year: r.term?.year, slot: r.term?.slot };
  if (!externalId) return { reason: "missing_external_id" };
  if (!isInt(term.year, 2000, 2100) || !isInt(term.slot, 1, 12)) return { reason: "bad_term" };
  const courseCode = normCode(r.courseCode);
  if (!courseCode) return { reason: "missing_course_code" };
  return { externalId, term, courseCode };
}

/** Canonical session record, or { reason }. */
export function checkSession(r) {
  const b = base(r);
  if (b.reason) return b;
  if (!KINDS.includes(r.kind)) return { reason: "bad_kind" };
  if (!isInt(r.weekday, 1, 6) || !timesOk(r.startMin, r.endMin)) return { reason: "bad_time" };
  const weeks = Array.isArray(r.weeks) && r.weeks.length ? [...new Set(r.weeks)].sort((x, y) => x - y) : null;
  if (weeks && !weeks.every((w) => isInt(w, 1, 60))) return { reason: "bad_weeks" };
  const room = strOrNull(r.room, 128);
  return { ...b, kind: r.kind, groupLabel: strOrNull(r.groupLabel, 16), weekday: r.weekday, ...times(r), weeks, room };
}

/** Canonical exam record, or { reason }. */
export function checkExam(r) {
  const b = base(r);
  if (b.reason) return b;
  if (!isIsoDate(r.date) || !timesOk(r.startMin, r.endMin)) return { reason: "bad_time" };
  return { ...b, date: r.date, ...times(r), room: strOrNull(r.room, 128), label: strOrNull(r.label, 64) };
}

const KIND = {
  session: { table: "timetable_sessions", fields: SESSION_FIELDS, schemaKey: "timetableSessions" },
  exam: { table: "timetable_exams", fields: EXAM_FIELDS, schemaKey: "timetableExams" },
};

async function loadRows(rctx, entity, termIds, codes) {
  const t = schema[KIND[entity].schemaKey];
  const cols = entity === "session" ? TIMETABLE_SESSION_COLUMNS : TIMETABLE_EXAM_COLUMNS;
  if (!termIds.length || !codes.length) return [];
  return rctx.db
    .select(cols)
    .from(t)
    .where(and(eq(t.tenantId, rctx.tenantId), inArray(t.termId, termIds), inArray(t.courseCode, codes)));
}

// Resolves terms + codes; returns { records (with group), skipped, warnings }.
async function resolve(rctx, input) {
  const terms = await loadTerms(rctx);
  const { kept: records, skipped, warnings } = splitMissingTerms(input, terms);
  const codes = await resolveCourseCodes(
    rctx,
    records.map((r) => r.courseCode)
  );
  const ok = [];
  for (const r of records) {
    const code = codes.get(r.courseCode);
    if (!code) skipped.push({ record: r, reason: "unknown_course" });
    else ok.push({ ...r, courseCode: code, termId: terms.get(termKey(r.term)).id });
  }
  return { records: ok, skipped, warnings, terms };
}

const groupKeyOf = (termId, code) => `${termId}|${code}`;

// A row an earlier page of THIS run already claimed is out of reach: if a
// connector splits one course-term over two pages, the second page's series
// must become creates, never "moved slot" updates of the first page's rows.
function toPairs(entity, runId, groupRecs, rowsByGroup, allLinks) {
  const seen = allLinks.filter((l) => l.lastSeenRunId === runId);
  const claimed = new Set(seen.map((l) => l.localId));
  const reserved = seen.map((l) => l.externalId);
  const links = allLinks.filter((l) => l.lastSeenRunId !== runId);
  const linkByRowId = new Map(links.filter((l) => l.localId != null).map((l) => [l.localId, l]));
  const linkByExt = new Map(links.map((l) => [l.externalId, l]));
  const pairs = [];
  const skipped = [];
  for (const [key, all] of groupRecs) {
    const rows = (rowsByGroup.get(key) || []).filter((r) => !claimed.has(r.id));
    // An exam id an earlier page already delivered is a duplicate, not a new exam.
    const recs = entity === "exam" ? all.filter((r) => !reserved.includes(r.externalId)) : all;
    for (const r of all) if (!recs.includes(r)) skipped.push({ record: r, reason: "duplicate" });
    const raw =
      entity === "session"
        ? pairSessions(recs, rows, linkByRowId, reserved)
        : pairExams(recs, rows, linkByRowId, linkByExt);
    for (const p of raw) {
      const ref = p.row ? { table: KIND[entity].table, id: p.row.id, code: p.row.courseCode } : null;
      const local = p.row ? pick(p.row, KIND[entity].fields) : null;
      pairs.push({ record: p.record, local, ref, link: p.link, movedLink: p.movedLink, row: p.row, groupKey: key });
    }
  }
  return { pairs, skipped };
}

async function match(entity, rctx, input) {
  const r = await resolve(rctx, input);
  const termIds = [...new Set(r.records.map((x) => x.termId))];
  const codes = [...new Set(r.records.map((x) => x.courseCode))];
  const rows = await loadRows(rctx, entity, termIds, codes);
  const links = await loadLinks(rctx.db, {
    tenantId: rctx.tenantId,
    namespace: rctx.namespace,
    entity,
    externalIds: r.records.map((x) => x.externalId),
    localTable: KIND[entity].table,
    localIds: rows.map((x) => x.id),
  });
  const groupRecs = groupBy(r.records, (x) => groupKeyOf(x.termId, x.courseCode));
  const rowsByGroup = groupBy(rows, (x) => groupKeyOf(x.termId, x.courseCode));
  const paired = toPairs(entity, rctx.runId, groupRecs, rowsByGroup, links);
  return { pairs: paired.pairs, skipped: [...r.skipped, ...paired.skipped], warnings: r.warnings };
}

const sessionInput = (s) => ({ id: s.id, ...pick(s, SESSION_FIELDS), note: s.note ?? null });
const examInput = (x) => ({ id: x.id, ...pick(x, EXAM_FIELDS) });

// The desired lists for one course-term after this entity's changes.
function desiredLists(entity, fresh, { updates, creates, deleteIds }) {
  const sessions = fresh.sessions.map(sessionInput);
  const exams = fresh.exams.map(examInput);
  const list = entity === "session" ? sessions : exams;
  const gone = [];
  for (const u of updates) {
    const row = list.find((x) => x.id === u.ref.id);
    if (row) Object.assign(row, u.writes);
    else gone.push(u);
  }
  const kept = list.filter((x) => !deleteIds.has(x.id));
  for (const c of creates)
    kept.push({ ...pick(c.writes, KIND[entity].fields), ...(entity === "session" ? { note: null } : {}) });
  return { sessions: entity === "session" ? kept : sessions, exams: entity === "exam" ? kept : exams, gone };
}

// After a save: the id of each created record (first unclaimed new row with the same slot).
function createdIds(entity, before, after, creates) {
  const keyOf = entity === "session" ? slotKey : examKey;
  const beforeIds = new Set(before.map((r) => r.id));
  const fresh = after.filter((r) => !beforeIds.has(r.id));
  const out = new Map();
  for (const c of creates) {
    const i = fresh.findIndex((r) => keyOf(r) === keyOf(c.writes));
    if (i >= 0) out.set(c, fresh.splice(i, 1)[0]);
  }
  return out;
}

const parseGroupKey = (key) => ({ termId: Number(key.split("|")[0]), code: key.slice(key.indexOf("|") + 1) });

// The stored sessions and exams of many course-terms in two reads (a superset
// of term × code, split back per group).
async function loadGroupRows(rctx, keys) {
  const parsed = keys.map(parseGroupKey);
  const termIds = [...new Set(parsed.map((g) => g.termId))];
  const codes = [...new Set(parsed.map((g) => g.code))];
  const sessions = groupBy(await loadRows(rctx, "session", termIds, codes), (r) => groupKeyOf(r.termId, r.courseCode));
  const exams = groupBy(await loadRows(rctx, "exam", termIds, codes), (r) => groupKeyOf(r.termId, r.courseCode));
  return new Map(keys.map((k) => [k, { sessions: sessions.get(k) || [], exams: exams.get(k) || [] }]));
}

/**
 * Saves many course-terms of one page through saveCourseTimetable with the
 * reads batched: the stored rows of every group (two reads), the catalogue
 * check of every code (one), one read-back for the groups that created rows,
 * and ONE timetable cache bust — even when a later group throws.
 * @param {Map<string, {updates: object[], creates: object[], deleteIds: Set<number>}>} changesByKey
 * @returns {Promise<Map<string, {error: string} | {createdRows: Map<object, object>, gone: object[]}>>}
 */
export async function saveGroups(entity, rctx, changesByKey) {
  const out = new Map();
  const keys = [...changesByKey.keys()];
  if (!keys.length) return out;
  const terms = await termsById(rctx);
  const current = await loadGroupRows(rctx, keys);
  const known = await liveCourseCodes(
    rctx,
    keys.map((k) => parseGroupKey(k).code)
  );
  const created = [];
  let wrote = false;
  try {
    for (const [key, changes] of changesByKey) {
      const { termId, code } = parseGroupKey(key);
      const term = terms.get(termId);
      if (!term) {
        out.set(key, { error: "term_missing" });
        continue;
      }
      const rows = current.get(key);
      const want = desiredLists(entity, rows, changes);
      const saved = await saveCourseTimetable(rctx.db, rctx.tenantId, term, code, want.sessions, want.exams, {
        current: rows,
        courseKnown: known.has(code),
        bust: false,
        reload: false,
        tenant: rctx.tenant,
      });
      if (saved.error) {
        out.set(key, { error: saved.error });
        continue;
      }
      wrote ||= saved.wrote;
      out.set(key, { createdRows: new Map(), gone: want.gone });
      if (changes.creates.length) created.push(key);
    }
  } finally {
    if (wrote) await bustTimetableCache(rctx.tenantId);
  }
  if (created.length) {
    const after = await loadGroupRows(rctx, created);
    const list = (rows) => (entity === "session" ? rows.sessions : rows.exams);
    for (const key of created) {
      const before = list(current.get(key));
      out.get(key).createdRows = createdIds(entity, before, list(after.get(key)), changesByKey.get(key).creates);
    }
  }
  return out;
}

const linkOf = (entity, item, row) => ({
  externalId: item.record.externalId,
  localTable: KIND[entity].table,
  localId: row.id,
  localCode: row.courseCode,
  applied: item.applied,
});

const isChange = (i) => i.action === "update" || i.action === "create";

// Applying run: every changed course-term saved once; links for every pair with
// a row. When a save is refused, its changed items get no link upsert (their
// `applied` would claim writes that never happened) and are reported as
// errors — but they are still in the source, so their existing links are
// returned as `seen`: the retire phase of the same run must never delete the
// rows of a course-term whose save was merely refused.
async function apply(entity, rctx, items) {
  const links = [];
  const errors = [];
  const seen = [];
  const rekeys = [];
  const groups = groupBy(items, (i) => i.groupKey);
  const changesByKey = new Map();
  for (const [key, list] of groups) {
    const updates = list.filter((i) => i.action === "update");
    const creates = list.filter((i) => i.action === "create");
    if (updates.length || creates.length) changesByKey.set(key, { updates, creates, deleteIds: new Set() });
  }
  const saved = await saveGroups(entity, rctx, changesByKey);
  for (const [key, list] of groups) {
    const r = saved.get(key) || {};
    const gone = new Set(r.gone || []);
    if (r.error) {
      for (const i of list.filter(isChange)) {
        errors.push({ item: i, code: "timetable_refused", message: r.error });
        seen.push(i.record.externalId);
      }
    }
    for (const g of gone) errors.push({ item: g, code: "row_gone", message: "row deleted meanwhile" });
    for (const i of list) {
      const row = (r.error && isChange(i)) || gone.has(i) ? null : i.row || r.createdRows?.get(i);
      if (!row) continue;
      if (i.movedLink) rekeys.push({ id: i.movedLink.id, externalId: movedExternalId(i.movedLink) });
      links.push(linkOf(entity, i, row));
    }
  }
  return { links, errors, seen, rekeys };
}

/** The preview row of a retirement candidate (02 §3.3). */
export function retirePreview(entity, link, row, draft) {
  const local = pick(row, KIND[entity].fields);
  const field = { local, remote: null, policy: draft ? "delete" : "propose", outcome: draft ? "write" : "propose" };
  return {
    entity,
    externalId: link.externalId,
    local: { table: KIND[entity].table, id: row.id, code: row.courseCode },
    action: "retire",
    fields: { "*": { ...field, localHash: hashValue(local) } },
  };
}

async function loadRowsById(rctx, entity, ids) {
  const t = schema[KIND[entity].schemaKey];
  const cols = entity === "session" ? TIMETABLE_SESSION_COLUMNS : TIMETABLE_EXAM_COLUMNS;
  if (!ids.length) return [];
  return rctx.db
    .select(cols)
    .from(t)
    .where(and(eq(t.tenantId, rctx.tenantId), inArray(t.id, ids)));
}

/** Deletes rows (grouped per course-term) through saveCourseTimetable; ids of the rows really deleted. */
export async function deleteRows(entity, rctx, rows) {
  const changesByKey = new Map();
  for (const [key, list] of groupBy(rows, (r) => groupKeyOf(r.termId, r.courseCode)))
    changesByKey.set(key, { updates: [], creates: [], deleteIds: new Set(list.map((r) => r.id)) });
  const saved = await saveGroups(entity, rctx, changesByKey);
  const done = [];
  for (const [key, changes] of changesByKey) if (!saved.get(key)?.error) done.push(...changes.deleteIds);
  return done;
}

// Retirement: on a draft term an unseen row is deleted; on a published term the
// delete is only proposed (students may be subscribed to it). A link whose row
// an admin already deleted is simply retired. A row of a term outside the run's
// scope (scope.termIds: the terms this run fetched) is left alone entirely.
async function retire(entity, rctx, links, scope) {
  const rows = await loadRowsById(rctx, entity, links.map((l) => l.localId).filter(Number.isInteger));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const terms = await termsById(rctx);
  const previews = [];
  const retireLinkIds = [];
  const drafts = [];
  for (const link of links) {
    const row = byId.get(link.localId);
    if (!row) {
      retireLinkIds.push(link.id);
      continue;
    }
    if (!scope?.termIds?.has(row.termId)) continue;
    const draft = terms.get(row.termId)?.status !== "published";
    previews.push(retirePreview(entity, link, row, draft));
    if (draft) drafts.push({ link, row });
  }
  if (!rctx.dryRun && drafts.length) {
    const deleted = new Set(
      await deleteRows(
        entity,
        rctx,
        drafts.map((d) => d.row)
      )
    );
    retireLinkIds.push(...drafts.filter((d) => deleted.has(d.row.id)).map((d) => d.link.id));
  }
  return { previews, retireLinkIds };
}

// Re-reads each accepted row: an entry applies only while every accepted
// field (or, for a retirement, the whole row) still hashes to what the preview
// showed; otherwise it is stale and the admin re-runs the dry run.
function sortAccepted(entity, entries, byId) {
  const stale = [];
  const retires = [];
  const updates = [];
  for (const e of entries) {
    const row = byId.get(e.preview.local?.id);
    const local = row ? pick(row, KIND[entity].fields) : null;
    if (!row) stale.push(e);
    else if (e.retire) (hashValue(local) === e.preview.fields["*"].localHash ? retires : stale).push({ e, row });
    else if (e.fields.some((f) => hashValue(local[f]) !== e.preview.fields[f].localHash)) stale.push(e);
    else {
      const writes = Object.fromEntries(e.fields.map((f) => [f, e.preview.fields[f].remote]));
      updates.push({ e, row, item: { ref: { id: row.id }, writes } });
    }
  }
  return { stale: stale.map((x) => x.e || x), retires, updates };
}

// Accepted proposals/conflicts (field writes) and published-term deletes.
async function accept(entity, rctx, entries) {
  const rows = await loadRowsById(rctx, entity, entries.map((e) => e.preview.local?.id).filter(Number.isInteger));
  const sorted = sortAccepted(entity, entries, new Map(rows.map((r) => [r.id, r])));
  const applied = [];
  const groups = groupBy(sorted.updates, (u) => groupKeyOf(u.row.termId, u.row.courseCode));
  const changesByKey = new Map(
    [...groups].map(([key, list]) => [key, { updates: list.map((u) => u.item), creates: [], deleteIds: new Set() }])
  );
  const saved = await saveGroups(entity, rctx, changesByKey);
  for (const [key, list] of groups) (saved.get(key)?.error ? sorted.stale : applied).push(...list.map((u) => u.e));
  if (sorted.retires.length) {
    const deleted = new Set(
      await deleteRows(
        entity,
        rctx,
        sorted.retires.map((x) => x.row)
      )
    );
    for (const x of sorted.retires) (deleted.has(x.row.id) ? applied : sorted.stale).push(x.e);
  }
  return { applied, stale: sorted.stale };
}

export const sessionAdapter = {
  entity: "session",
  localTable: "timetable_sessions",
  check: checkSession,
  match: (rctx, records) => match("session", rctx, records),
  apply: (rctx, items) => apply("session", rctx, items),
  retire: (rctx, links, scope) => retire("session", rctx, links, scope),
  accept: (rctx, entries) => accept("session", rctx, entries),
};

export const examAdapter = {
  entity: "exam",
  localTable: "timetable_exams",
  check: checkExam,
  match: (rctx, records) => match("exam", rctx, records),
  apply: (rctx, items) => apply("exam", rctx, items),
  retire: (rctx, links, scope) => retire("exam", rctx, links, scope),
  accept: (rctx, entries) => accept("exam", rctx, entries),
};
