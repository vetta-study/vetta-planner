// Pure diff of canonical records against their matched local rows
// (docs/integrations/03-spec.md §I1.3, 02-data-model.md §3.1). No I/O: the
// entity adapters (entities.js) do the matching and hand in pairs.
//
// A pair is { record, local, ref, link, locked }:
//   record  the incoming canonical record (02-data-model §4)
//   local   the matched row in canonical form, or null (no row yet)
//   ref     { table, id, code } of that row, or null
//   link    its external_ids row ({ applied, retiredAt }), or null
//   locked  Set of fields an admin locked (field_sources manual), optional

import { FIELD_POLICIES, hashValue, mergeField, PROPOSE_ONLY_ENTITIES } from "./policy.js";

const fieldsOf = (entity, record) => Object.keys(FIELD_POLICIES[entity]).filter((f) => f in record);

function createItem(entity, record) {
  const writes = {};
  const applied = {};
  for (const f of fieldsOf(entity, record)) {
    writes[f] = record[f];
    applied[f] = hashValue(record[f]);
  }
  // A course is never created by a connector: a new module needs a curricular
  // decision (category, tracks) no external system gives us (02 §1.4).
  if (PROPOSE_ONLY_ENTITIES.has(entity))
    return { action: "propose", writes: {}, held: heldAll(entity, writes), applied };
  return { action: "create", writes, held: {}, applied };
}

function heldAll(entity, values) {
  const held = {};
  for (const [f, remote] of Object.entries(values))
    held[f] = {
      local: null,
      remote,
      policy: FIELD_POLICIES[entity][f],
      outcome: "propose",
      localHash: hashValue(null),
    };
  return held;
}

function actionOf(writes, held) {
  if (Object.keys(writes).length) return "update";
  const outcomes = Object.values(held).map((h) => h.outcome);
  if (outcomes.includes("conflict")) return "conflict";
  if (outcomes.includes("propose")) return "propose";
  return "unchanged";
}

/** One record against its local row → { action, writes, held, applied, undoRetire }. */
export function diffItem(entity, { record, local, link, locked }) {
  if (!local) return { ...createItem(entity, record), undoRetire: !!link?.retiredAt };
  const base = link?.applied || {};
  const writes = {};
  const held = {};
  const applied = { ...base };
  for (const f of fieldsOf(entity, record)) {
    const policy = FIELD_POLICIES[entity][f];
    let outcome = mergeField({ policy, local: local[f], remote: record[f], base: base[f], locked: locked?.has(f) });
    if (outcome === "write" && PROPOSE_ONLY_ENTITIES.has(entity)) outcome = "propose";
    if (outcome === "skip") continue;
    if (outcome === "unchanged" || outcome === "write") applied[f] = hashValue(record[f]);
    if (outcome === "write") writes[f] = record[f];
    else if (outcome !== "unchanged")
      held[f] = { local: local[f], remote: record[f], policy, outcome, localHash: hashValue(local[f]) };
  }
  return { action: actionOf(writes, held), writes, held, applied, undoRetire: !!link?.retiredAt };
}

const emptyBuckets = () => ({ creates: [], updates: [], unchanged: [], proposals: [], conflicts: [] });
const BUCKET = {
  create: "creates",
  update: "updates",
  unchanged: "unchanged",
  propose: "proposals",
  conflict: "conflicts",
};

/** Every pair → items sorted into buckets, each item carrying its pair. */
export function diffEntity(entity, pairs) {
  const out = emptyBuckets();
  for (const pair of pairs) {
    const item = { ...pair, ...diffItem(entity, pair) };
    out[BUCKET[item.action]].push(item);
  }
  return out;
}

/** Count of fields held back as stale (fill policy, local already ours). */
export const staleCount = (items) =>
  items.reduce((n, it) => n + Object.values(it.held || {}).filter((h) => h.outcome === "stale").length, 0);

const MAX_TEXT = 500;
const tooLong = (v) => typeof v === "string" && v.length > MAX_TEXT;
const clip = (v) => (tooLong(v) ? `${v.slice(0, MAX_TEXT)}…` : v);

// A preview field. A remote value clipped for display is marked `clipped`: an
// accept writes `remote` back as it stands, so it refuses a clipped one
// (apply.js) rather than store the shortened text.
function previewField(field, local, remote) {
  return { ...field, local: clip(local), remote: clip(remote), ...(tooLong(remote) ? { clipped: true } : {}) };
}

/** The preview row for one item, or null for an unchanged one (02 §I1.4 "Preview"). */
export function previewItem(entity, item) {
  if (item.action === "unchanged" && !item.undoRetire) return null;
  const fields = {};
  for (const [f, remote] of Object.entries(item.writes)) {
    const local = item.local ? item.local[f] : null;
    const policy = FIELD_POLICIES[entity][f];
    fields[f] = previewField({ policy, outcome: "write", localHash: hashValue(local) }, local, remote);
  }
  for (const [f, h] of Object.entries(item.held))
    if (h.outcome !== "stale") fields[f] = previewField(h, h.local, h.remote);
  const action = item.undoRetire && item.action !== "conflict" ? "undo_retire" : item.action;
  return { entity, externalId: item.record.externalId, local: item.ref || null, action, fields };
}
