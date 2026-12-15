// Pure view model: plan entries + published data -> what the timetable shows.
// Used by the React hook (client) and by the Phase 2 feed (server).

import { termsInPlan } from "./anchor.js";
import { attendedSessions } from "./attended.js";
import { findExamClashes, findSessionClashes } from "./clash.js";
import { sessionDates } from "./occurrences.js";
import { termStats } from "./stats.js";
import { weekCount } from "./weeks.js";

function occupies(planEntry, period) {
  const span = planEntry.course.span || 1;
  return period >= planEntry.assignedQ && period <= planEntry.assignedQ + span - 1;
}

// One session as a drawable block with its concrete dates. Also used by the
// "All courses" view (catalogueView.js), so both draw the same blocks.
export function toEntry(s, name, term) {
  return {
    id: s.id,
    code: s.courseCode,
    name,
    kind: s.kind,
    groupLabel: s.groupLabel,
    weekday: s.weekday,
    startMin: s.startMin,
    endMin: s.endMin,
    room: s.room,
    // Only present when the room is looked up (campus_rooms): a map link and building.
    ...(s.roomInfo ? { roomInfo: s.roomInfo } : {}),
    weeks: s.weeks,
    revision: s.revision,
    dates: sessionDates(s, term),
  };
}

export function buildTermView({ term, period, planEntries, sessions, exams, groups }) {
  const inColumn = [];
  const seen = new Set();
  for (const p of planEntries) {
    if (!occupies(p, period) || seen.has(p.course.code)) continue;
    seen.add(p.course.code);
    inColumn.push(p);
  }
  const byCode = new Map();
  for (const s of sessions) {
    if (s.termId !== term.id) continue;
    if (!byCode.has(s.courseCode)) byCode.set(s.courseCode, []);
    byCode.get(s.courseCode).push(s);
  }
  const entries = [];
  const pending = [];
  const needsGroup = {};
  const groupOptions = {};
  const missing = [];
  let ec = 0;
  for (const p of inColumn) {
    const { code, name } = p.course;
    ec += (p.course.ec || 0) / (p.course.span || 1);
    const list = byCode.get(code) || [];
    if (!list.length) {
      missing.push(code);
      continue;
    }
    const r = attendedSessions(list, groups?.[code]);
    if (r.needsGroup.length) needsGroup[code] = r.needsGroup;
    if (Object.keys(r.groups).length) groupOptions[code] = r.groups;
    for (const s of r.attended) entries.push(toEntry(s, name, term));
    for (const s of r.pending) pending.push(toEntry(s, name, term));
  }
  const names = new Map(inColumn.map((p) => [p.course.code, p.course.name]));
  const termExams = exams
    .filter((x) => x.termId === term.id && names.has(x.courseCode))
    .map((x) => ({
      id: x.id,
      code: x.courseCode,
      name: names.get(x.courseCode),
      date: x.date,
      startMin: x.startMin,
      endMin: x.endMin,
      room: x.room,
      ...(x.roomInfo ? { roomInfo: x.roomInfo } : {}),
      label: x.label,
      revision: x.revision,
    }));
  const clashes = findSessionClashes(entries);
  const examClashes = findExamClashes(termExams);
  return {
    term,
    period,
    entries,
    pending,
    exams: termExams,
    clashes,
    examClashes,
    needsGroup,
    groupOptions,
    missing,
    stats: termStats({ entries, weekCount: weekCount(term), clashCount: clashes.length + examClashes.length, ec }),
  };
}

export function buildTimetableModel({ data, anchor, groups, planEntries, slotsPerYear, periodCount }) {
  const views = termsInPlan(data.terms, anchor, slotsPerYear, periodCount).map(({ term, period }) =>
    buildTermView({ term, period, planEntries, sessions: data.sessions, exams: data.exams, groups })
  );
  return { views, ...collectClashes(views) };
}

/** The plan-wide clash list and the courseCode → clashes map of a set of term views. */
export function collectClashes(views) {
  const clashCodes = new Map();
  const clashList = [];
  for (const v of views) {
    for (const c of [...v.clashes, ...v.examClashes]) {
      clashList.push({ ...c, termLabel: v.term.label });
      for (const code of [c.a, c.b]) {
        if (!clashCodes.has(code)) clashCodes.set(code, []);
        clashCodes.get(code).push(c);
      }
    }
  }
  return { clashCodes, clashList };
}
