// TUMonline PUBLIC course REST ("ee-public"): the pure parts of reading it, shared by
// scripts/tum-timetable-fetch.mjs (founder-run, resumable) and the `campusonline`
// connector's `ee-public` transport (CLI only, docs/integrations/03-spec.md §I2a).
// One definition: the script imports everything below.
//
// Shapes verified 2026-10-03 (docs/integrations/02-data-model.md, "[V]"): course list,
// courseGroups (first/remaining), curriculum positions, appointments. Not an official
// third-party API: it is read at most one request per PAUSE_MS, only on ALLOWED_HOSTS,
// and never from a Vercel function (the connector is not serverSafe on this transport).

// The single definition: scripts/lib/tumPublic.mjs re-exports these. NAT is the fetch script's
// second source; the connector reads TUMonline only (its allowlist is TUMONLINE's host alone).
export const TUMONLINE = "https://campus.tum.de/tumonline/ee/rest";
export const NAT = "https://api.srv.nat.tum.de/api/v1";
export const ALLOWED_HOSTS = ["campus.tum.de", "api.srv.nat.tum.de"];
export const PAUSE_MS = 1500;
const LIST_PAGE = 100;

/** The public REST answered in a way no retry fixes (an unknown curriculum or term): fails the run. */
export class EeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "EeError";
    this.code = code;
    this.fatal = true;
  }
}

const mapAppt = (a) => ({
  from: a.timestampFrom?.value,
  to: a.timestampTo?.value,
  type: a.appointmentEventTypeDto?.key,
  typeName: a.appointmentEventTypeDto?.name?.value,
  status: a.appointmentStatusType,
  room: a.resourceName || "",
});
const mapGroups = (dtos) => (dtos || []).map((g) => ({ name: g.name, appts: (g.appointmentDtos || []).map(mapAppt) }));

// Course lists of several curricula -> one list, unioned by TUMonline course id
// (first curriculum wins the entry; order is otherwise preserved).
export function unionCourseLists(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const c of list) {
      const key = String(c.id);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    }
  }
  return out;
}

// Module nodes of a course's public curriculum positions, restricted to the
// configured curricula (any of them, not one constant).
export function modulesFromPositions(pos, curricula) {
  const set = new Set();
  for (const r of pos?.resource || []) {
    const d = r.content?.coCurriculumPositionDto;
    if (!curricula.includes(d?.studyNameInfoDto?.curriculumVersionId)) continue;
    for (const p of d.curriculumPositionPathDto?.path || []) {
      if (/Module node/.test(p.description?.value || "") && p.designation) set.add(p.designation);
    }
  }
  return [...set];
}

// ---- URLs of the public REST --------------------------------------------------

export const courseListUrl = (curriculum, termId, skip) =>
  `${TUMONLINE}/slc.tm.cp/student/courses?$filter=courseNormKey-eq=LVEAB;curriculumVersionId-eq=${curriculum};orgId-eq=1;termId-eq=${termId}&$orderBy=title=ascnf&$skip=${skip}&$top=${LIST_PAGE}&$language=EN`;
export const positionsUrl = (courseId) =>
  `${TUMONLINE}/slc.cm.curriculumposition/positions/${courseId}/course/allCurriculumPositions`;
export const firstGroupsUrl = (courseId) =>
  `${TUMONLINE}/slc.tm.cp/student/courseGroups/firstGroups/${courseId}?$language=EN`;
export const remainingGroupsUrl = (courseId) =>
  `${TUMONLINE}/slc.tm.cp/student/courseGroups/remainingGroups/${courseId}?$language=EN`;

// ---- the sweep ---------------------------------------------------------------

async function listCurriculum(get, termId, curriculum) {
  const list = [];
  for (let skip = 0; ; skip += LIST_PAGE) {
    const p = await get(courseListUrl(curriculum, termId, skip));
    // get() answers a 404 with null: TUMonline knows no such curriculum version in that term.
    if (!p)
      throw new EeError(
        "unknown_curriculum",
        `TUMonline has no course list for curriculum ${curriculum} in term ${termId}: check config.curricula and terms`
      );
    if (!Array.isArray(p.courses))
      throw new EeError("source_invalid", `The course list of curriculum ${curriculum} holds no courses array`);
    list.push(...p.courses.map((c) => ({ id: c.id, type: c.courseTypeDto?.key, title: c.courseTitle?.value })));
    if (list.length >= p.totalCount || !p.courses.length) break;
  }
  return list;
}

// Module codes of one listed course: from its title "(MW1420)", else from its public curriculum positions.
async function modulesOf(get, course, curricula) {
  const fromTitle = [...new Set([...(course.title || "").matchAll(/\b([A-Z]{2,4}\d{4,6})\b/g)].map((m) => m[1]))];
  if (fromTitle.length) return fromTitle;
  return modulesFromPositions(await get(positionsUrl(course.id)), curricula);
}

async function groupsOf(get, courseId) {
  const first = await get(firstGroupsUrl(courseId));
  const groups = mapGroups(first?.courseGroupDtos);
  if ((first?.totalCount || 0) > groups.length) {
    const rest = await get(remainingGroupsUrl(courseId));
    const have = new Set(groups.map((g) => g.name));
    groups.push(...mapGroups(rest?.courseGroupDtos).filter((g) => !have.has(g.name)));
  }
  return groups;
}

/** The term's course list (all curricula, unioned by course id) into `state.list`, once. */
export async function listEe(get, cfg, state, { save = () => {}, log = () => {} } = {}) {
  if (state.list) return state;
  const lists = [];
  for (const curriculum of cfg.curricula) lists.push(await listCurriculum(get, cfg.termId, curriculum));
  state.list = unionCourseLists(lists);
  save();
  log(`[tumonline] ${state.list.length} courses listed (${cfg.curricula.length} curriculum/curricula)`);
  return state;
}

/**
 * Reads the term's course list (all curricula, unioned) and every course's modules and groups.
 * `state` is { list, courses } and is filled in place, so a caller that persists it between
 * calls (the script's cache) resumes where it stopped; `save` is called after the list and
 * every 25 courses. `get(url)` returns the parsed JSON or null (404).
 * @param {(url: string) => Promise<object|null>} get
 * @param {{ termId: number, curricula: number[] }} cfg
 * @param {{ list: object[]|null, courses: Record<string, object> }} state
 * @param {{ save?: () => void, log?: (msg: string) => void }} [hooks]
 */
export async function sweepEe(get, cfg, state, hooks = {}) {
  const { save = () => {}, log = () => {} } = hooks;
  await listEe(get, cfg, state, hooks);
  let n = 0;
  for (const c of state.list) {
    if (state.courses[c.id]) continue;
    const modules = await modulesOf(get, c, cfg.curricula);
    state.courses[c.id] = { modules, groups: await groupsOf(get, c.id) };
    if (++n % 25 === 0) {
      save();
      log(`[tumonline] ${Object.keys(state.courses).length}/${state.list.length}`);
    }
  }
  save();
  return state;
}

// ---- reading what the sweep found ---------------------------------------------

export const KIND_BY_TYPE = {
  VO: "lecture",
  VI: "lecture",
  SE: "lecture",
  HS: "lecture",
  PS: "lecture",
  UE: "tutorial",
  TT: "tutorial",
  PR: "lab",
  PA: "lab",
};
export const kindFromTitle = (t) =>
  /(praktikum|\blab\b|laboratory)/i.test(t) ? "lab" : /(übung|uebung|exercise|tutor)/i.test(t) ? "tutorial" : "lecture";
// NAT events have no type field, so an exam can only be told apart by its
// title. "Prüfung"/"Klausur" count as a whole word or with an exam prefix or
// suffix (Modulprüfung, Nachklausur, Klausuren, Prüfungstermine); any other
// compound is a module name ("Zerstörungsfreie Werkstoffprüfung" =
// non-destructive testing, "Prüfungsvorbereitung", "Klausurenkurs"), and so is
// "Zerstörungsfreie Prüfung". TUMonline course titles go through it too.
const EXAM_PREFIX = "(?:modul|wiederholungs|teil|nach|zwischen|probe|abschluss|end)?";
const EXAM_WORD = new RegExp(
  `(?<![a-zäöüß])(?:(?<!zerstörungsfreie\\s)${EXAM_PREFIX}prüfung(?:en|stermine?|seinsicht)?|${EXAM_PREFIX}klausur(?:en|termine?|einsicht)?)(?![a-zäöüß])|(?<![a-zäöüß])(?:staats)?examen(?![a-zäöüß])|(?<![a-zäöüß])(?<!(?<![a-zäöüß])(?:non-destructive|physical)\\s)(?:re-?)?(?:exams?|examinations?)(?![a-zäöüß])(?!\\s+(?:prep|preparation|office|info\\s+session|regulations?)\\b)|(?<![a-zäöüß])(?:mid|end)-?\\s?terms?(?![a-zäöüß])`,
  "iu"
);
export const isExamish = (t) => EXAM_WORD.test(t || "");
export const isDefault = (name) => /standardgruppe|default/i.test(name || "");
export const groupLabel = (name) =>
  (name || "")
    .replace(/^gruppe\s*/i, "G")
    .replace(/^group\s*/i, "G")
    .slice(0, 16);
// Inside the lecture period lectureStart..lectureEnd (both inclusive). The one bound for
// event coverage, CSV events and teaching days alike; takes a date or a timestamp.
export const inTerm = (iso, term) => {
  if (typeof iso !== "string") return false; // an appointment without a start is never in term
  const day = iso.slice(0, 10);
  return day >= term.lectureStart && day <= term.lectureEnd;
};

// Raw sources -> { code, kind, group, from, to, room } events. TUMonline wins; NAT fills gaps.
export function collectEvents(tum, nat, wise, term) {
  const events = [];
  const covered = new Set();
  const skipped = [];
  const listById = new Map(tum.list.map((l) => [String(l.id), l]));
  for (const [id, c] of Object.entries(tum.courses)) {
    const meta = listById.get(id);
    const codes = c.modules.filter((m) => wise.has(m));
    if (!codes.length || isExamish(meta?.title)) continue;
    const kind = KIND_BY_TYPE[meta?.type] || kindFromTitle(meta?.title || "");
    const numbered = c.groups.some((g) => !isDefault(g.name));
    for (const g of c.groups) {
      // A kick-off date in the default group beside numbered groups cannot be
      // represented (a kind is all-grouped or all-ungrouped), so it is dropped.
      if (numbered && isDefault(g.name)) {
        if (g.appts.length)
          skipped.push(`${codes[0]} ${meta?.title}: ${g.appts.length} default-group dates beside numbered groups`);
        continue;
      }
      for (const a of g.appts) {
        if (a.status && a.status !== "CONFIRMED") continue;
        if (a.type && a.type !== "A") {
          skipped.push(`${codes[0]} ${meta?.title}: ${a.typeName} ${a.from}`);
          continue;
        }
        for (const code of codes) {
          events.push({ code, kind, group: numbered ? groupLabel(g.name) : "", from: a.from, to: a.to, room: a.room });
          if (inTerm(a.from, term)) covered.add(code);
        }
      }
    }
  }
  for (const [code, body] of Object.entries(nat)) {
    if (covered.has(code) || !wise.has(code)) continue;
    for (const ev of body) {
      if (ev.allDay || isExamish(ev.title)) continue;
      const gm = /\(([^()]*)\)\s*$/.exec(ev.title || "");
      const group = !gm || isDefault(gm[1]) ? "" : groupLabel(gm[1]);
      events.push({
        code,
        kind: kindFromTitle(ev.title || ""),
        group,
        from: ev.start.slice(0, 16),
        to: ev.end.slice(0, 16),
        room: "",
      });
    }
  }
  return { events, skipped };
}
