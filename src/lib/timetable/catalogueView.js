// Pure model of the student "All courses" view (timetable spec 2026-10-04
// §6.6 student part, §8 T6): every catalogue course with published sessions
// in one term, filtered by column/category, day, and "fits my timetable".
// Data is what GET /api/timetable already returns (every session of every
// published term); nothing here reads module state.

import { groupsByKind } from "./attended.js";
import { findExamClashes, findSessionClashes } from "./clash.js";
import { toEntry } from "./view.js";

// Clash-free against the attended timetable: the course's ungrouped sessions
// clash with nothing attended, and each grouped kind has at least one group
// whose sessions clash with nothing attended. Clashes are pairwise, so
// checking kinds one by one is exact; the course's own sessions never clash
// with each other (findSessionClashes skips same-code pairs). The course's
// exams must also clear the exams already in the plan (`exams` and
// `attendedExams`, both optional).
export function fitsTimetable(code, blocks, attended, exams = [], attendedExams = []) {
  if (exams.length && findExamClashes([...attendedExams, ...exams]).some((c) => c.a === code || c.b === code)) {
    return false;
  }
  const clashFree = (list) =>
    !list.length || findSessionClashes([...attended, ...list]).every((c) => c.a !== code && c.b !== code);
  if (!clashFree(blocks.filter((b) => !b.groupLabel))) return false;
  for (const [kind, labels] of Object.entries(groupsByKind(blocks))) {
    const ok = labels.some((g) => clashFree(blocks.filter((b) => b.kind === kind && b.groupLabel === g)));
    if (!ok) return false;
  }
  return true;
}

const blockOrder = (a, b) =>
  a.weekday - b.weekday || a.startMin - b.startMin || (a.groupLabel || "").localeCompare(b.groupLabel || "");

// The expensive half: every course of the term with its sorted blocks, exams
// and "fits" flag. Independent of the filters, so a caller memoises it and a
// filter change only re-runs applyCatalogueFilters.
// `groupOf(course)` -> { key, label } | null decides the column/category
// filter; `attended` are the plan's attended blocks in this term (the
// "My timetable" view's entries) and `attendedExams` its exams, [] when the
// term is not in the plan.
export function buildCatalogueItems({ term, data, courses, planCodes, attended, attendedExams = [], groupOf }) {
  const catalogue = new Map(courses.map((c) => [c.code, c]));
  const byCode = new Map();
  for (const s of data.sessions) {
    if (s.termId !== term.id || !catalogue.has(s.courseCode)) continue;
    if (!byCode.has(s.courseCode)) byCode.set(s.courseCode, []);
    byCode.get(s.courseCode).push(s);
  }
  const examsByCode = new Map();
  for (const x of data.exams) {
    if (x.termId !== term.id) continue;
    if (!examsByCode.has(x.courseCode)) examsByCode.set(x.courseCode, []);
    examsByCode.get(x.courseCode).push(x);
  }
  return [...byCode]
    .map(([code, list]) => {
      const course = catalogue.get(code);
      const blocks = list.map((s) => toEntry(s, course.name, term)).sort(blockOrder);
      const inPlan = planCodes.has(code);
      const exams = (examsByCode.get(code) || []).map((x) => ({ ...x, code, name: course.name }));
      return {
        code,
        name: course.name,
        group: groupOf(course),
        blocks,
        exams,
        inPlan,
        fits: inPlan ? null : fitsTimetable(code, blocks, attended, exams, attendedExams),
      };
    })
    .sort((a, b) => (a.code < b.code ? -1 : 1));
}

// The cheap half: the filter dropdown options and the filtered list.
export function applyCatalogueFilters(all, filters = {}) {
  const groups = new Map();
  for (const it of all) if (it.group && !groups.has(it.group.key)) groups.set(it.group.key, it.group);

  const items = all.filter(
    (it) =>
      (!filters.group || it.group?.key === filters.group) &&
      (!filters.weekday || it.blocks.some((b) => b.weekday === filters.weekday)) &&
      (!filters.fits || it.fits === true)
  );
  return {
    items,
    total: all.length,
    groups: [...groups.values()].sort((a, b) => String(a.label).localeCompare(String(b.label))),
  };
}

export function buildCatalogueView({ filters, ...args }) {
  return applyCatalogueFilters(buildCatalogueItems(args), filters);
}
