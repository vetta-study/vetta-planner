// A track/programme page's groups (06-spec §2.6). Pure; the server builds the
// `track` response with it and the tests pin it against the IDE config. The
// engine (groupByMinimums) also groups a regulation page (regulationGroups.js).
//
//   1. one group per rulesConfig.categoryMinimums entry that applies to the
//      track (no `tracks` list, or the list includes it), keyed by category;
//   2. `kind` is "compulsory" when every member course is type "core";
//   3. a course joins the first group whose category matches; otherwise core
//      → "core" (Compulsory courses), anything else → "free" (Free electives);
//   4. order: core, then config order, then free. Empty groups are dropped.
//
// "Applies to the track" is ONE predicate everywhere (src/lib/scopeRules.js
// appliesToTrack, also used by regulationGroups.js and validation): no
// `tracks` list, an empty one, or one naming the track.
//
// Rows are GuideIndexRow-shaped ({ code, type, category, … }). Labels for the
// two synthetic groups are English keys the client passes through t().

import { appliesToTrack } from "../scopeRules.js";

// The categories whose minimums apply to a track. A course in one of them
// belongs on the track page even with an empty `tracks` list: tudelft-ide's
// theme courses are tagged only by category (theme_dfi, …).
export function trackCategories(trackCode, rulesConfig) {
  const minimums = Array.isArray(rulesConfig?.categoryMinimums) ? rulesConfig.categoryMinimums : [];
  const out = new Set();
  for (const m of minimums) {
    if (!m?.category) continue;
    if (!appliesToTrack(m, trackCode)) continue;
    out.add(m.category);
  }
  return [...out];
}

/**
 * The one grouping engine (track pages here, regulation pages in
 * regulationGroups.js). `minimums` are the rule entries that apply to the
 * page, in config order; `isCore(row)` decides the compulsory fallback group
 * and a group's kind.
 */
export function groupByMinimums(rows, minimums, isCore) {
  const configured = [];
  const byCategory = new Map();
  for (const m of minimums) {
    if (!m?.category) continue;
    if (byCategory.has(m.category)) continue; // first entry for a category wins
    const group = {
      key: m.category,
      label: m.label || m.category,
      minEc: Number.isFinite(m.min) ? m.min : null,
      maxEc: Number.isFinite(m.max) ? m.max : null,
      courses: [],
    };
    configured.push(group);
    byCategory.set(m.category, group);
  }
  const core = { key: "core", label: "Compulsory courses", minEc: null, maxEc: null, courses: [] };
  const free = { key: "free", label: "Free electives", minEc: null, maxEc: null, courses: [] };
  for (const row of Array.isArray(rows) ? rows : []) {
    const target = (row.category && byCategory.get(row.category)) || (isCore(row) ? core : free);
    target.courses.push(row);
  }
  return [core, ...configured, free]
    .filter((g) => g.courses.length > 0)
    .map((g) => ({ ...g, kind: g.courses.every(isCore) ? "compulsory" : "elective" }));
}

export function groupTrackCourses(track, rows, rulesConfig) {
  const code = track?.code;
  const minimums = Array.isArray(rulesConfig?.categoryMinimums) ? rulesConfig.categoryMinimums : [];
  const applies = minimums.filter((m) => appliesToTrack(m, code));
  return groupByMinimums(rows, applies, (row) => row.type === "core");
}
