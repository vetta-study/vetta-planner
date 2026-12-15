// Run bookkeeping (docs/integrations/03-spec.md §I1.4 "Counts", "Errors",
// "Preview"). Pure: mutates the in-memory run state only; the runner persists.

import { previewItem, staleCount } from "./diff.js";

export const MAX_ERRORS = 50;
export const MAX_PREVIEW = 200;
const MAX_PREVIEW_BYTES = 256 * 1024;

const blankCounts = () => ({
  fetched: 0,
  normalised: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  stale: 0,
  conflicts: 0,
  proposed: 0,
  retireCandidates: 0,
  retired: 0,
  skipped: {},
  errors: 0,
});

/** The run's per-entity counters, created on first use. */
export function countsFor(state, entity) {
  if (!state.counts[entity] || typeof state.counts[entity] !== "object") state.counts[entity] = blankCounts();
  return state.counts[entity];
}

export function skip(c, reason, n = 1) {
  c.skipped[reason] = (c.skipped[reason] || 0) + n;
}

// No URLs (a feed URL's path can be its credential), no newlines, ≤ 200 chars.
export const sanitize = (msg) =>
  String(msg ?? "")
    .replace(/\bhttps?:\/\/[^\s"']+/g, (u) => u.match(/^https?:\/\/[^/?#\s"']+/)?.[0] ?? "[url]")
    .replace(/\s+/g, " ")
    .slice(0, 200);

export function addError(state, { entity, externalId = null, code, message }) {
  if (entity) countsFor(state, entity).errors += 1;
  if (state.errors.length >= MAX_ERRORS) return;
  state.errors.push({ at: new Date().toISOString(), entity, externalId, code, message: sanitize(message) });
}

/** Counts a diff's buckets into the entity counters. */
export function tally(c, d) {
  c.created += d.creates.length;
  c.updated += d.updates.length;
  c.unchanged += d.unchanged.length;
  c.proposed += d.proposals.length;
  c.conflicts += d.conflicts.length;
  c.stale += staleCount([...d.updates, ...d.unchanged, ...d.proposals, ...d.conflicts]);
}

const rowSize = (row) => JSON.stringify(row).length;

/** The size the 256 KB preview cap counts, for rows already stored (a resumed slice starts from it). */
export const previewSize = (items) => items.reduce((n, row) => n + (row ? rowSize(row) : 0), 0);

/** Appends preview rows until the item or size cap, then marks the preview truncated. */
export function addPreview(state, rows) {
  for (const row of rows) {
    if (!row) continue;
    if (state.preview.items.length >= MAX_PREVIEW) {
      state.preview.truncated = true;
      return;
    }
    const size = rowSize(row);
    if ((state.previewBytes || 0) + size > MAX_PREVIEW_BYTES) {
      state.preview.truncated = true;
      return;
    }
    state.previewBytes = (state.previewBytes || 0) + size;
    state.preview.items.push(row);
  }
}

/** Preview rows of a diff, changed items only. */
export const diffPreviews = (entity, d) =>
  [...d.creates, ...d.updates, ...d.proposals, ...d.conflicts, ...d.unchanged].map((i) => previewItem(entity, i));
