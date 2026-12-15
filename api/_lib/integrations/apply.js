// Accepting held-back changes from a run's preview (docs/integrations/03-spec.md
// §I1.5 `accept`). Each item is re-read and applied only while the local value
// still hashes to the preview's `localHash` — otherwise it is `stale` and the
// admin re-runs the dry run. Writes go through the same adapters as a run
// (timetable rows through saveCourseTimetable), with the policy forced to
// overwrite for exactly the accepted fields, and the link's `applied` base is
// moved to the accepted value so the next run sees our own write, not an
// admin edit.
//
// Course items are REFUSED in I1 (amendment 3): course writes wait for
// archive A3's applyCourseEdit.

import { ADAPTERS } from "./entities/index.js";
import { groupBy } from "./entities/shared.js";
import { loadLinks, retireLinksStatement, setAppliedStatement } from "./links.js";
import { hashValue, PROPOSE_ONLY_ENTITIES } from "./policy.js";

export const MAX_ACCEPT = 200;
const HELD = new Set(["propose", "conflict"]);

function entryFor(entries, preview) {
  const key = `${preview.entity}|${preview.externalId}`;
  if (!entries.has(key)) entries.set(key, { preview, fields: new Set(), retire: false });
  return entries.get(key);
}

// Requested items → entries per preview row, plus the refusals.
export function collectEntries(previewItems, items) {
  const entries = new Map();
  const refused = [];
  for (const { entity, externalId, field } of items) {
    const preview = previewItems.find((p) => p.entity === entity && p.externalId === externalId);
    const reason = !preview
      ? "not_in_preview"
      : PROPOSE_ONLY_ENTITIES.has(entity)
        ? "course_writes_pending_a3"
        : !ADAPTERS[entity]?.accept
          ? "not_acceptable"
          : null;
    if (reason) {
      refused.push({ entity, externalId, field, reason });
      continue;
    }
    const entry = entryFor(entries, preview);
    // A value the preview clipped for display is not the source's value.
    const take = (f) =>
      preview.fields[f].clipped
        ? refused.push({ entity, externalId, field: f, reason: "value_clipped" })
        : entry.fields.add(f);
    if (preview.action === "retire") entry.retire = true;
    else if (field === "*") {
      for (const [f, v] of Object.entries(preview.fields)) if (HELD.has(v.outcome)) take(f);
    } else if (HELD.has(preview.fields[field]?.outcome)) take(field);
    else refused.push({ entity, externalId, field, reason: "not_held" });
  }
  const list = [...entries.values()]
    .filter((e) => e.retire || e.fields.size)
    .map((e) => ({ ...e, fields: [...e.fields] }));
  return { entries: list, refused };
}

async function linkStatements(rctx, entity, applied) {
  const links = await loadLinks(rctx.db, {
    tenantId: rctx.tenantId,
    namespace: rctx.namespace,
    entity,
    externalIds: applied.map((e) => e.preview.externalId),
  });
  const byExt = new Map(links.map((l) => [l.externalId, l]));
  const out = [];
  const retired = applied.filter((e) => e.retire && byExt.has(e.preview.externalId));
  if (retired.length)
    out.push(
      retireLinksStatement(
        rctx.db,
        rctx.tenantId,
        retired.map((e) => byExt.get(e.preview.externalId).id)
      )
    );
  for (const e of applied.filter((x) => !x.retire && byExt.has(x.preview.externalId))) {
    const link = byExt.get(e.preview.externalId);
    const moved = Object.fromEntries(e.fields.map((f) => [f, hashValue(e.preview.fields[f].remote)]));
    out.push(setAppliedStatement(rctx.db, rctx.tenantId, link.id, { ...(link.applied || {}), ...moved }));
  }
  return out;
}

/**
 * @param {object} rctx  { db, tenantId, namespace, provider, cache }
 * @param {object} run   the run whose preview is accepted (same tenant)
 * @param {{entity: string, externalId: string, field: string}[]} items
 */
export async function acceptPreview(rctx, run, items) {
  const { entries, refused } = collectEntries(run.preview?.items || [], items);
  let applied = 0;
  const stale = [];
  const statements = [];
  for (const [entity, list] of groupBy(entries, (e) => e.preview.entity)) {
    const r = await ADAPTERS[entity].accept(rctx, list);
    applied += r.applied.length;
    stale.push(...r.stale.map((e) => ({ entity, externalId: e.preview.externalId })));
    statements.push(...(await linkStatements(rctx, entity, r.applied)));
  }
  if (statements.length) await rctx.db.batch(statements);
  return { applied, stale, refused };
}
