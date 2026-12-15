// Timetable side of archive A3 — reads only (timetable-next spec §6.5 "T5";
// archive spec §6 A3 assigns the editor's `offered` marker to T5). The links
// and their writers are A3's (./timetableLinks.js); nothing here writes.
//
// Behind featureFlags.archiveOfferings (absent = off). Off: no query and the
// editor's term list is byte-identical. On: each timetable term in the admin
// editor's list carries `offerings`, read through its archive link
// (timetable_terms.academic_term_id → course_offerings, migration 0062):
//   { "<code>": "planned" | "confirmed" | "cancelled", … }  linked term
//   {}                                                       linked, no offering yet
//   null                                                     not linked, or the link is
//                                                            stale (coverage gap)
// Codes are the courses' live codes (via course_id), as in the catalogue list.
// A link counts only while it matches the term's CURRENT (academic_year,
// catalogue_slot) — A3's writers derive links from that and never trust a
// stored one (a year/slot change while the flag was off leaves it pointing at
// the old academic term until 0062 --relink), so a stale link reads as null
// instead of showing another term's offerings. Offerings A3 demoted show as
// `planned`; removed ones are simply absent ("Not offered").
//
// Raw SQL on purpose: course_offerings and the link column are not declared
// in db/schema.js ("migrate first, declare second"). Flip the flag only after
// migrations 0060–0062 ran on that database (same order as the writers).
//
// TENANT SCOPING: the timetable term is filtered on tenant_id; every join
// matches tenant_id to it (the composite FKs make a cross-tenant link
// unrepresentable anyway).

import { sql } from "drizzle-orm";
import { toRows } from "../admin/shared.js";
import { archiveOfferingsOn, currentAcademicTerm } from "./timetableLinks.js";

/**
 * course_offerings of every timetable term of one tenant, by timetable term id.
 * @returns {Promise<Map<number, Record<string, string> | null>>}
 */
export async function loadTermOfferings(db, tenantId) {
  if (!Number.isInteger(tenantId)) throw new Error("loadTermOfferings: tenantId required");
  const res = await db.execute(sql`
    select tt.id as term_id, at.id as academic_term_id, c.code, o.status
    from timetable_terms tt
    left join academic_terms at on at.id = tt.academic_term_id and ${currentAcademicTerm()}
    left join course_offerings o on o.tenant_id = tt.tenant_id and o.academic_term_id = at.id
    left join courses c on c.tenant_id = o.tenant_id and c.id = o.course_id
    where tt.tenant_id = ${tenantId}
    order by tt.id, c.code`);
  const byTerm = new Map();
  for (const r of toRows(res)) {
    const termId = Number(r.term_id);
    if (r.academic_term_id == null) {
      byTerm.set(termId, null);
      continue;
    }
    const map = byTerm.get(termId) ?? {};
    if (r.code != null) map[r.code] = r.status;
    byTerm.set(termId, map);
  }
  return byTerm;
}

/**
 * The editor's term list with `offerings` on each term when the tenant has
 * archiveOfferings on — and the very same array (no query) when it is off.
 * A failed read (flag flipped before 0060–0062 ran) reports through `onError`
 * and returns the list without markers: the marker is optional, the term list
 * is not.
 */
export async function withTermOfferings(db, tenant, terms, onError) {
  if (!archiveOfferingsOn(tenant)) return terms;
  try {
    const byTerm = await loadTermOfferings(db, tenant.id);
    return terms.map((t) => ({ ...t, offerings: byTerm.get(t.id) ?? null }));
  } catch (err) {
    try {
      await onError?.(err);
    } catch {
      // reporting is best-effort; the term list still goes out
    }
    return terms;
  }
}
