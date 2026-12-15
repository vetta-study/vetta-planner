// A regulation page's groups (studyguide-next spec §6.2). Pure; the server's
// `regulation` action builds its response with it. Same engine as the track
// page (trackGroups.js groupByMinimums), so a regulation that stands for an
// old IDE track (rules.legacyTrackCode) groups exactly like that track page:
//
//   1. one group per rules.categoryMinimums entry that applies (no `tracks`
//      list, or it names the regulation's legacyTrackCode), keyed by category;
//   2. a row joins the group of its regulation_courses.category; otherwise
//      role "core" → "core" (Compulsory courses), anything else → "free";
//   3. `kind` is "compulsory" when every member has role "core";
//   4. order: core, then rule order, then free. Empty groups are dropped.
//
// `rules` are the regulation's resolved rules (regulations.rules over the
// tenant's rules_config); rows are GuideIndexRow-shaped plus { role,
// category, groups } from regulation_courses.

import { appliesToTrack } from "../scopeRules.js";
import { groupByMinimums } from "./trackGroups.js";

export function groupRegulationCourses(regulation, rows, rules) {
  const minimums = Array.isArray(rules?.categoryMinimums) ? rules.categoryMinimums : [];
  const trackCode = regulation?.legacyTrackCode ?? rules?.legacyTrackCode ?? null;
  const applies = trackCode ? minimums.filter((m) => appliesToTrack(m, trackCode)) : minimums;
  return groupByMinimums(rows, applies, (row) => row.role === "core");
}
