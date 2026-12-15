// Which sessions of ONE course (in ONE term) a student attends.
// Ungrouped sessions: everyone. A kind with groups: only the chosen group.
// A kind with exactly one group label is attended automatically. A kind with
// several groups and no valid choice is "pending": shown as "choose a
// group", excluded from clashes, stats and export.

export const KINDS = ["lecture", "tutorial", "lab"];

export function groupsByKind(sessions) {
  const out = {};
  for (const kind of KINDS) {
    const labels = new Set(sessions.filter((s) => s.kind === kind && s.groupLabel).map((s) => s.groupLabel));
    if (labels.size) out[kind] = [...labels].sort();
  }
  return out;
}

export function attendedSessions(sessions, choice) {
  const groups = groupsByKind(sessions);
  const chosen = {};
  const needsGroup = [];
  for (const kind of KINDS) {
    const labels = groups[kind];
    if (!labels) continue;
    if (labels.length === 1) chosen[kind] = labels[0];
    else if (choice && labels.includes(choice[kind])) chosen[kind] = choice[kind];
    else needsGroup.push(kind);
  }
  const attended = [];
  const pending = [];
  for (const s of sessions) {
    if (!s.groupLabel || chosen[s.kind] === s.groupLabel) attended.push(s);
    else if (needsGroup.includes(s.kind)) pending.push(s);
  }
  return { attended, pending, needsGroup, groups };
}
