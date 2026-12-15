// Course adapter (02-data-model §4.1). PROPOSE-ONLY in I1 (amendment 3): every
// difference is shown as a proposal and nothing here writes courses or
// course_details — that waits for archive A3's applyCourseEdit, which also
// logs course_changes. The adapter still links matched courses (courses.id),
// so identity and retirement candidates work from the first run.
//
// Resolution (02 §1.4): link → courses.id; else exact code; else
// course_code_aliases; else a new-code proposal (never auto-created).

import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../../../db/client.js";
import { loadLinks } from "../links.js";
import { hashValue } from "../policy.js";
import { normCode, resolveCourseCodes, strOrNull } from "./shared.js";

// course_details.field_sources key of each course column we diff.
const SOURCE_KEY = { desc: "description", assessment: "assessment", expectedKnowledge: "priorKnowledge" };

/** Canonical course record, or { reason }. */
export function checkCourse(r) {
  const code = normCode(r.code);
  if (!code) return { reason: "missing_code" };
  const out = { externalId: strOrNull(r.externalId, 128) || code, code };
  if ("name" in r) out.name = strOrNull(r.name, 500);
  if ("nameDe" in r) out.nameDe = strOrNull(r.nameDe, 500);
  if ("ec" in r) out.ec = typeof r.ec === "number" && r.ec >= 0 && r.ec <= 120 ? r.ec : null;
  if ("quarters" in r)
    out.quarters = Array.isArray(r.quarters) ? r.quarters.filter(Number.isInteger).sort((a, b) => a - b) : null;
  if ("span" in r) out.span = Number.isInteger(r.span) ? r.span : null;
  for (const f of ["desc", "assessment", "expectedKnowledge"]) if (f in r) out[f] = strOrNull(r[f], 20000);
  return out;
}

const C = () => schema.courses;
const courseCols = () => ({
  id: C().id,
  code: C().code,
  name: C().name,
  ec: C().ec,
  quarters: C().quarters,
  span: C().span,
  desc: C().desc,
  assessment: C().assessment,
  expectedKnowledge: C().expectedKnowledge,
  i18n: C().i18n,
});

const canonical = (row) => ({
  name: row.name ?? null,
  nameDe: row.i18n?.de?.name ?? null,
  ec: row.ec ?? null,
  quarters: row.quarters ?? null,
  span: row.span ?? null,
  desc: row.desc ?? null,
  assessment: row.assessment ?? null,
  expectedKnowledge: row.expectedKnowledge ?? null,
});

async function loadRows(rctx, { ids, codes }) {
  const by = [];
  if (ids.length) by.push(inArray(C().id, ids));
  if (codes.length) by.push(inArray(C().code, codes));
  if (!by.length) return [];
  const rows = [];
  for (const cond of by)
    rows.push(
      ...(await rctx.db
        .select(courseCols())
        .from(C())
        .where(and(eq(C().tenantId, rctx.tenantId), cond)))
    );
  return rows;
}

// Fields an admin wrote by hand in the study-guide editor are locked.
async function manualLocks(rctx, courseIds) {
  if (!courseIds.length) return new Map();
  const D = schema.courseDetails;
  const rows = await rctx.db
    .select({ courseId: D.courseId, fieldSources: D.fieldSources })
    .from(D)
    .where(and(eq(D.tenantId, rctx.tenantId), inArray(D.courseId, courseIds)));
  const out = new Map();
  for (const r of rows) {
    const locked = Object.entries(SOURCE_KEY).filter(([, k]) => r.fieldSources?.[k]?.kind === "manual");
    out.set(r.courseId, new Set(locked.map(([f]) => f)));
  }
  return out;
}

async function match(rctx, records) {
  const links = await loadLinks(rctx.db, {
    tenantId: rctx.tenantId,
    namespace: rctx.namespace,
    entity: "course",
    externalIds: records.map((r) => r.externalId),
  });
  const linkByExt = new Map(links.map((l) => [l.externalId, l]));
  const codes = await resolveCourseCodes(
    rctx,
    records.map((r) => r.code)
  );
  const rows = await loadRows(rctx, {
    ids: links.map((l) => l.localId).filter(Boolean),
    codes: [...codes.values()].filter(Boolean),
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const locks = await manualLocks(rctx, [...byId.keys()]);
  const pairs = records.map((record) => {
    const link = linkByExt.get(record.externalId) || null;
    const row = (link && byId.get(link.localId)) || byCode.get(codes.get(record.code)) || null;
    const ref = row ? { table: "courses", id: row.id, code: row.code } : null;
    return { record, row, link, ref, local: row ? canonical(row) : null, locked: row ? locks.get(row.id) : undefined };
  });
  return { pairs, skipped: [] };
}

// Never writes a course: only links matched rows (the applied map keeps the
// base of every held field, so a later accept still sees admin edits).
async function apply(_rctx, items) {
  const links = items
    .filter((i) => i.row)
    .map((i) => ({
      externalId: i.record.externalId,
      localTable: "courses",
      localId: i.row.id,
      localCode: i.row.code,
      applied: i.applied,
    }));
  return { links, errors: [] };
}

// A course missing from a complete pass is only ever PROPOSED discontinued
// (plans still resolve it; 02 §3.3). Never deleted, never written in I1.
async function retire(rctx, links) {
  const ids = links.map((l) => l.localId).filter(Number.isInteger);
  const rows = ids.length
    ? await rctx.db
        .select({ id: C().id, code: C().code, discontinued: C().discontinued })
        .from(C())
        .where(and(eq(C().tenantId, rctx.tenantId), inArray(C().id, ids)))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const previews = [];
  const retireLinkIds = [];
  for (const link of links) {
    const row = byId.get(link.localId);
    if (!row) retireLinkIds.push(link.id);
    else if (row.discontinued !== true) previews.push(retirePreview(link, row));
  }
  return { previews, retireLinkIds };
}

function retirePreview(link, row) {
  const local = row.discontinued === true;
  return {
    entity: "course",
    externalId: link.externalId,
    local: { table: "courses", id: row.id, code: row.code },
    action: "retire",
    fields: {
      discontinued: { local, remote: true, policy: "propose", outcome: "propose", localHash: hashValue(local) },
    },
  };
}

export const courseAdapter = { entity: "course", localTable: "courses", check: checkCourse, match, apply, retire };
