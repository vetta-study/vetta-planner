// Helpers the entity adapters share: canonical scalars, timetable terms and
// course-code resolution (02-data-model §1.4 — never by name, never fuzzy).
// Every read is tenant-scoped and names its columns.

import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../../../db/client.js";
import { TIMETABLE_TERM_COLUMNS } from "../../../../db/columns.js";

// The admin editor's own scalar rules (src/lib/timetable/rows.js), so a
// connector's record is trimmed and range-checked exactly like a typed one.
export { isInt, str as strOrNull } from "../../../../src/lib/timetable/rows.js";

/** Module code rule: trimmed, upper-cased. */
export const normCode = (v) => (typeof v === "string" ? v.trim().toUpperCase().slice(0, 64) : "");

export const termKey = (t) => `${t?.year}:${t?.slot}`;

export function groupBy(list, keyFn) {
  const out = new Map();
  for (const x of list) {
    const k = keyFn(x);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(x);
  }
  return out;
}

/** The tenant's timetable terms keyed "year:slot" (cached on the run context). */
export async function loadTerms(rctx) {
  if (rctx.cache.terms) return rctx.cache.terms;
  const T = schema.timetableTerms;
  const rows = await rctx.db.select(TIMETABLE_TERM_COLUMNS).from(T).where(eq(T.tenantId, rctx.tenantId));
  rctx.cache.terms = new Map(rows.map((t) => [`${t.academicYear}:${t.catalogueSlot}`, t]));
  return rctx.cache.terms;
}

/** The tenant's timetable terms by id. */
export async function termsById(rctx) {
  if (!rctx.cache.termById) rctx.cache.termById = new Map([...(await loadTerms(rctx)).values()].map((t) => [t.id, t]));
  return rctx.cache.termById;
}

/**
 * Splits off the records whose term has no timetable term: they are skipped
 * (reason term_missing) with one warning per missing term, and the rest of the
 * page imports. A missing term holds no rows, so skipping it loses nothing.
 */
export function splitMissingTerms(records, terms) {
  const kept = [];
  const skipped = [];
  const missing = new Map();
  for (const r of records) {
    if (terms.has(termKey(r.term))) kept.push(r);
    else {
      skipped.push({ record: r, reason: "term_missing" });
      missing.set(termKey(r.term), r.term);
    }
  }
  // A connector never creates a term: its lecture dates would be invented (02 §4.8).
  const warnings = [...missing.values()].map((t) => ({
    code: "term_missing",
    message: `No timetable term for ${t.year} slot ${t.slot}: its records were skipped. Add the term and its dates; the next run imports them.`,
  }));
  return { kept, skipped, warnings };
}

/**
 * Codes → the live course code of this tenant: exact match, else through
 * course_code_aliases (old → new). Unknown codes map to null.
 */
/** The subset of `codes` that are live course codes of this tenant (one read). */
export async function liveCourseCodes(rctx, codes) {
  const C = schema.courses;
  const wanted = [...new Set(codes.filter(Boolean))];
  if (!wanted.length) return new Set();
  const rows = await rctx.db
    .select({ code: C.code })
    .from(C)
    .where(and(eq(C.tenantId, rctx.tenantId), inArray(C.code, wanted)));
  return new Set(rows.map((r) => r.code));
}

export async function resolveCourseCodes(rctx, codes) {
  const A = schema.courseCodeAliases;
  const wanted = [...new Set(codes.filter(Boolean))];
  const out = new Map(wanted.map((c) => [c, null]));
  if (!wanted.length) return out;
  for (const code of await liveCourseCodes(rctx, wanted)) out.set(code, code);
  const rest = wanted.filter((c) => out.get(c) === null);
  if (!rest.length) return out;
  const aliases = await rctx.db
    .select({ oldCode: A.oldCode, newCode: A.newCode })
    .from(A)
    .where(and(eq(A.tenantId, rctx.tenantId), inArray(A.oldCode, rest)));
  for (const a of aliases) out.set(a.oldCode, a.newCode);
  return out;
}
