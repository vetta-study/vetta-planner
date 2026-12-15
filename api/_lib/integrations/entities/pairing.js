// Pure pairing of incoming timetable records with one course-term's rows
// (architecture-review amendment 4).
//
// Session identity is "LV|group|kind|n" — n is only the series' ordinal, and it
// shifts when a slot moves. So inside one family (LV|group|kind) records pair
// with linked rows by slot first, then by order: a moved slot is an UPDATE of
// the same row (its id, and so the calendar UID, stays), never delete+insert.
// A record with no linked partner adopts an unlinked row with the identical
// slot (data entered before the connection existed, or a crash between a save
// and its link upsert); only then is it a create.

import { examKey, slotKey } from "../../../../src/lib/timetable/rows.js";

/** "LV|group|kind|n" → { family: "LV|group|kind", n }; other shapes are their own family. */
export function sessionFamily(externalId) {
  const parts = String(externalId).split("|");
  const n = Number(parts[parts.length - 1]);
  if (parts.length < 2 || !Number.isInteger(n)) return { family: String(externalId), n: 0 };
  return { family: parts.slice(0, -1).join("|"), n };
}

const byN = (idOf) => (a, b) => sessionFamily(idOf(a)).n - sessionFamily(idOf(b)).n;

function takeWhere(list, pred) {
  const i = list.findIndex(pred);
  return i < 0 ? null : list.splice(i, 1)[0];
}

// Pairs one family's records with that family's linked rows.
function pairFamily(recs, avail, linkByRowId, pairs) {
  const rest = [];
  for (const rec of recs) {
    const row = takeWhere(avail, (r) => slotKey(r) === slotKey(rec));
    if (row) pairs.push({ record: rec, row, link: linkByRowId.get(row.id) });
    else rest.push(rec);
  }
  rest.sort(byN((r) => r.externalId));
  avail.sort(byN((r) => linkByRowId.get(r.id).externalId));
  while (rest.length && avail.length) {
    const row = avail.shift();
    pairs.push({ record: rest.shift(), row, link: linkByRowId.get(row.id) });
  }
  return rest;
}

// A leftover (an adoption or a create) must not reuse an external id a linked
// pair, an earlier page or another leftover holds: give it the next free n.
function freshIds(leftovers, taken) {
  for (const c of leftovers) {
    if (!taken.has(c.record.externalId)) {
      taken.add(c.record.externalId);
      continue;
    }
    const { family } = sessionFamily(c.record.externalId);
    let n = 1;
    while (taken.has(`${family}|${n}`)) n++;
    c.record = { ...c.record, externalId: `${family}|${n}` };
    taken.add(c.record.externalId);
  }
}

/**
 * @param {object[]} records  canonical session records of ONE (term, course)
 * @param {object[]} rows     that course-term's stored sessions
 * @param {Map<number, object>} linkByRowId  external_ids rows of those sessions
 * @param {string[]} reserved  external ids already taken this run (never reused by a create)
 * @returns {{record, row: object|null, link: object|null}[]} with paired records
 *   carrying their partner link's external id
 */
export function pairSessions(records, rows, linkByRowId, reserved = []) {
  const famRows = new Map();
  for (const r of rows.filter((x) => linkByRowId.has(x.id))) {
    const { family } = sessionFamily(linkByRowId.get(r.id).externalId);
    if (!famRows.has(family)) famRows.set(family, []);
    famRows.get(family).push(r);
  }
  const unlinked = rows.filter((x) => !linkByRowId.has(x.id));
  const pairs = [];
  const leftovers = [];
  const families = new Map();
  for (const rec of records) {
    const { family } = sessionFamily(rec.externalId);
    if (!families.has(family)) families.set(family, []);
    families.get(family).push(rec);
  }
  for (const [family, recs] of families)
    leftovers.push(...pairFamily(recs, famRows.get(family) || [], linkByRowId, pairs));
  for (const p of pairs) p.record = { ...p.record, externalId: p.link.externalId };
  const adopted = [];
  const creates = [];
  for (const rec of leftovers) {
    const row = takeWhere(unlinked, (r) => slotKey(r) === slotKey(rec));
    (row ? adopted : creates).push({ record: rec, row: row || null, link: null });
  }
  freshIds([...adopted, ...creates], new Set([...[...linkByRowId.values()].map((l) => l.externalId), ...reserved]));
  return [...pairs, ...adopted, ...creates];
}

/**
 * Exams keep the connector's id: link first, else an unlinked row with the
 * identical exam, else create. A link whose row is not in this course-term
 * (the exam moved to another course or term) is returned as `movedLink`, not
 * as the pair's link: the adapter re-keys it so it retires the old row, and the
 * new row gets a link of its own — otherwise the upsert would re-point the
 * link and leave the old row unlinked, a duplicate nothing ever retires.
 */
export function pairExams(records, rows, linkByRowId, linkByExternalId) {
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const unlinked = rows.filter((x) => !linkByRowId.has(x.id));
  return records.map((record) => {
    const link = linkByExternalId.get(record.externalId) || null;
    const linked = link ? rowById.get(link.localId) : null;
    if (linked) return { record, row: linked, link };
    const row = takeWhere(unlinked, (r) => examKey(r) === examKey(record));
    const moved = link && link.localId != null && !link.retiredAt;
    return moved ? { record, row: row || null, link: null, movedLink: link } : { record, row: row || null, link };
  });
}
