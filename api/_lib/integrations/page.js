// One page = the unit of work (docs/integrations/03-spec.md §I1.4): normalise
// → match the local rows → diff → (applying run) write through the entity
// adapter → return the external_ids statements the runner batches together
// with the run's cursor/counts update. A dry run writes only its own run row
// plus last_seen_run_id on links it saw (amendment 2).

import { diffEntity } from "./diff.js";
import { ADAPTERS } from "./entities/index.js";
import { normCode } from "./entities/shared.js";
import {
  bumpSeenStatement,
  markSeenByCodeStatement,
  markSeenStatement,
  rekeyLinkStatement,
  upsertLinkStatement,
} from "./links.js";
import { hashValue } from "./policy.js";
import { addError, addPreview, countsFor, diffPreviews, skip, tally } from "./progress.js";
import { holdRetirement, noteSeenTerms } from "./retire.js";

const MAX_NORMALISE_FAILURE = 0.2;

const scope = (rctx, entity) => ({
  tenantId: rctx.tenantId,
  namespace: rctx.namespace,
  entity,
  runId: rctx.runId,
});

// The external id a record that failed normalise/check still names (the
// record's own, or one a failing normalise reports), trimmed like the checks.
function failedId(out) {
  const id = out?.ok ? out.record?.externalId : out?.externalId;
  if (typeof id !== "string" && typeof id !== "number") return null;
  return String(id).trim().slice(0, 128) || null;
}

const failedCode = (out) => normCode(out?.ok ? out.record?.courseCode : out?.courseCode) || null;

// A failed record must still count as seen, or its row becomes a retirement
// candidate — deleted on a draft term by this very run. Sessions are marked by
// course code: pairing may have renamed a series' ordinal, so the record's own
// id need not be its link's. Everything else is marked by its id. A record
// that names neither cannot be found at all: it holds the entity's retirement
// for this run (`unidentified`).
function noteFailed(entity, out, ids) {
  const code = entity === "session" ? failedCode(out) : null;
  const id = failedId(out);
  if (code) ids.codes.push(code);
  else if (id && entity !== "session") ids.ids.push(id);
  else ids.unidentified += 1;
}

// connector.normalise, then the core's canonical check; duplicates dropped.
// `failed` names the records that failed (noteFailed), so one transient bad
// record never makes its row a retirement candidate.
function normalisePage(rctx, entity, adapter, raw, c) {
  const records = [];
  const failedIds = { ids: [], codes: [], unidentified: 0 };
  const seen = new Set();
  let failed = 0;
  for (const item of raw) {
    let out;
    try {
      out = rctx.connector.normalise(rctx.connectorCtx, entity, item);
    } catch {
      out = { ok: false, reason: "normalise_threw" };
    }
    const checked = out?.ok ? adapter.check(out.record, rctx) : { reason: out?.reason || "normalise_failed" };
    if (checked.reason) {
      failed += 1;
      skip(c, checked.reason);
      noteFailed(entity, out, failedIds);
    } else if (seen.has(checked.externalId)) skip(c, "duplicate");
    else {
      seen.add(checked.externalId);
      records.push(checked);
    }
  }
  c.normalised += records.length;
  return { records, failed, failedIds };
}

function linkStatements(rctx, entity, items, links) {
  const recordOf = new Map(items.map((i) => [i.record.externalId, i.record]));
  return links.map((l) =>
    upsertLinkStatement(rctx.db, scope(rctx, entity), { ...l, remoteHash: hashValue(recordOf.get(l.externalId)) })
  );
}

async function writeStatements(rctx, state, entity, adapter, items) {
  if (rctx.dryRun) {
    const ids = items.map((i) => i.link?.id).filter(Number.isInteger);
    return ids.length ? [bumpSeenStatement(rctx.db, rctx.tenantId, rctx.runId, ids)] : [];
  }
  const applied = await adapter.apply(rctx, items);
  for (const e of applied.errors)
    addError(state, { entity, externalId: e.item?.record?.externalId, code: e.code, message: e.message });
  // A record that moved to another row (an exam now under another course)
  // first frees its id: the old link is re-keyed, stays unseen and retires
  // the old row in this run's retire phase.
  const statements = (applied.rekeys || []).map((r) => rekeyLinkStatement(rctx.db, rctx.tenantId, r));
  statements.push(...linkStatements(rctx, entity, items, applied.links));
  // Records the adapter could not write (a refused save) are still in the source.
  if (applied.seen?.length) statements.push(markSeenStatement(rctx.db, scope(rctx, entity), applied.seen));
  return statements;
}

/**
 * @returns {Promise<{statements: object[]} | {fatal: {code: string, message: string}}>}
 */
export async function processPage(rctx, state, entity, raw) {
  const c = countsFor(state, entity);
  c.fetched += raw.length;
  const adapter = ADAPTERS[entity];
  if (!adapter) {
    skip(c, "unsupported_target", raw.length);
    return { statements: [] };
  }
  const { records, failed, failedIds } = normalisePage(rctx, entity, adapter, raw, c);
  if (raw.length && failed / raw.length > MAX_NORMALISE_FAILURE) {
    return { fatal: { code: "normalise_failed", message: `${failed} of ${raw.length} ${entity} records failed` } };
  }
  noteSeenTerms(state.cursor, entity, records);
  const m = records.length ? await adapter.match(rctx, records) : { pairs: [], skipped: [] };
  if (m.fatal) return { fatal: m.fatal };
  for (const s of m.skipped) skip(c, s.reason);
  // A warning repeats on every page that hits it; the admin needs it once.
  for (const w of m.warnings || [])
    if (!state.errors.some((e) => e.entity === entity && e.code === w.code && e.message === w.message))
      addError(state, { entity, ...w });
  const d = diffEntity(entity, m.pairs);
  tally(c, d);
  addPreview(state, diffPreviews(entity, d));
  const items = [...d.creates, ...d.updates, ...d.unchanged, ...d.proposals, ...d.conflicts];
  const statements = await writeStatements(rctx, state, entity, adapter, items);
  // A missing term's records hold nothing back: their ids and codes are not
  // marked seen, so their rows in the fetched terms still retire.
  const held = m.skipped.filter((s) => s.reason !== "term_missing");
  const skippedIds = [...failedIds.ids, ...held.map((s) => s.record.externalId)];
  const skippedCodes = [...failedIds.codes];
  if (entity === "session") skippedCodes.push(...held.map((s) => s.record.courseCode).filter(Boolean));
  if (skippedIds.length) statements.push(markSeenStatement(rctx.db, scope(rctx, entity), skippedIds));
  if (skippedCodes.length)
    statements.push(markSeenByCodeStatement(rctx.db, scope(rctx, entity), [...new Set(skippedCodes)]));
  // Only an entity that retires anything (rooms never do) needs holding.
  if (failedIds.unidentified && adapter.retire) holdRetirement(state, entity, failedIds.unidentified);
  return { statements };
}
