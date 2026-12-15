// Planner side of the study guide hand-off (docs/studyguide/06-spec.md §4.4,
// S-16). The guide links back into the planner with a few query params; this
// module parses them, strips them once consumed, and keeps the two pieces of
// sessionStorage the round trip needs:
//   - aePlanner.browseState.<slug>  { search, filters, scrollY } — written by
//     DetailsBox before it leaves for the guide, read back on ?restoreBrowse=1
//     (the guide's BackToPlanLink reads the same key to decide it has a plan
//     to go back to);
//   - aePlanner.browseFilters.<slug> Browse's filters when it last closed,
//     restored when it reopens (browse-relevance P2.4)
//   - aePlanner.pendingAdd.<slug>   a ?add= code that arrived before the
//     student reached the planner step.
// Every storage access is in try/catch: a private window or blocked site data
// must degrade to "nothing restored", never a crash.

import { SHORTLIST_MAX } from "./studyguide/shortlist.js";

const CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;
const CONSUMED = ["add", "shortlist", "course", "restoreBrowse"];

const isGuideCode = (code) => typeof code === "string" && CODE_RE.test(code);

/**
 * @param {string} search  window.location.search
 * @returns {{ add: string|null, shortlist: string[], timetable: boolean, timetableCourse: string|null, restoreBrowse: boolean, any: boolean }}
 */
export function readGuideParams(search) {
  const p = new URLSearchParams(search || "");
  const add = isGuideCode(p.get("add")) ? p.get("add") : null;
  const raw = p.get("shortlist");
  // >20 codes or one malformed code: the whole list is ignored rather than
  // silently trimmed, so a tampered link never half-applies.
  const parts = raw ? raw.split(",") : [];
  const shortlist = parts.length <= SHORTLIST_MAX && parts.every(isGuideCode) ? [...new Set(parts)] : [];
  // view=timetable alone opens the timetable (an LTI "timetable" launch); with a course it rings that course too.
  const timetable = p.get("view") === "timetable";
  const timetableCourse = timetable && isGuideCode(p.get("course")) ? p.get("course") : null;
  const restoreBrowse = p.get("restoreBrowse") === "1";
  const any = CONSUMED.some((k) => p.has(k)) || timetable;
  return { add, shortlist, timetable, timetableCourse, restoreBrowse, any };
}

/** A copy of `params` minus the hand-off params (every other param survives). */
export function stripGuideParams(params) {
  const out = new URLSearchParams(params);
  for (const k of CONSUMED) out.delete(k);
  if (out.get("view") === "timetable") out.delete("view");
  return out;
}

const browseKey = (slug) => `aePlanner.browseState.${slug}`;
const pendingKey = (slug) => `aePlanner.pendingAdd.${slug}`;
const store = () => globalThis.sessionStorage;

// The Browse panel publishes what the student is looking at; DetailsBox saves
// it at the moment of leaving. A module-level slot rather than a prop chain:
// DetailsBox sits four components below BrowseElectives.
let liveBrowse = null;
export function publishBrowseState(state) {
  liveBrowse = state;
}

export function saveBrowseState(slug) {
  try {
    store().setItem(browseKey(slug), JSON.stringify({ ...(liveBrowse || {}), scrollY: globalThis.scrollY || 0 }));
  } catch {
    /* storage unavailable: the back link simply reopens an empty Browse */
  }
}

const FILTER_TYPES = {
  fQ: "number",
  fEC: "number",
  fCat: "string",
  fCol: "string",
  fAssess: "string",
  filterPPD: "boolean",
  filterME: "boolean",
  filterAerospace: "boolean",
};

// Only the known filter keys, each of the type Browse expects.
function cleanFilters(raw) {
  const filters = {};
  for (const [k, type] of Object.entries(FILTER_TYPES)) {
    if (typeof raw?.[k] === type) filters[k] = raw[k];
  }
  // The "Project/Assignment" pill became "No exam" on 2026-10-01
  // (browse-relevance P0.1). A tab saved before that deploy would otherwise
  // restore a value no pill shows and nothing filters on.
  if (filters.fAssess === "project") filters.fAssess = "noexam";
  return filters;
}

// Browse's filters across closing and reopening Browse in the same tab
// (browse-relevance P2.4). On TU Delft Browse is a panel the student opens
// and closes; closing it used to reset every filter. Not cleared on read: it
// is the panel's memory, not a one-shot hand-off like browseState above.
const filtersKey = (slug) => `aePlanner.browseFilters.${slug}`;

export function rememberBrowseFilters(slug, filters) {
  try {
    store().setItem(filtersKey(slug), JSON.stringify(cleanFilters(filters)));
  } catch {
    /* storage unavailable: Browse simply reopens with no filters, as before */
  }
}

/** The filters Browse had when it last closed in this tab; null when none. */
export function recallBrowseFilters(slug) {
  try {
    const raw = store().getItem(filtersKey(slug));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? cleanFilters(parsed) : null;
  } catch {
    return null;
  }
}

/** Reads and clears the saved Browse state; null when absent or malformed. */
export function takeBrowseState(slug) {
  let raw = null;
  try {
    raw = store().getItem(browseKey(slug));
    store().removeItem(browseKey(slug));
  } catch {
    return null;
  }
  try {
    const s = JSON.parse(raw);
    if (!s || typeof s !== "object") return null;
    return {
      search: typeof s.search === "string" ? s.search.slice(0, 200) : "",
      filters: cleanFilters(s.filters),
      scrollY: Number.isFinite(s.scrollY) && s.scrollY > 0 ? s.scrollY : 0,
    };
  } catch {
    return null;
  }
}

export function savePendingAdd(slug, code) {
  try {
    store().setItem(pendingKey(slug), code);
  } catch {
    /* in-memory copy in App still applies it this session */
  }
}

export function takePendingAdd(slug) {
  try {
    const code = store().getItem(pendingKey(slug));
    store().removeItem(pendingKey(slug));
    return isGuideCode(code) ? code : null;
  } catch {
    return null;
  }
}
