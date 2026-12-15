// The one title normaliser of the personal TUMonline calendar (integrations
// spec §I3.3 "Matching"): the server's event → course matcher
// (api/_lib/personalCalendar/match.js) and the client's "this event IS the
// planned course" clash exemption (personal.js) must read a title the same
// way, so both import this. Pure.

const TYPE_SUFFIX = /\s+(?:vo|ue|pr|se|vi|zu|ku|pj|ws|ex|hs|ps|vu|ab)$/;
// A whole word ("gr", "gr.", "grp", "group", "gruppe") after whitespace or a
// separator, then a number or one letter: "Graphs", "Program" and a bare
// trailing "Group" are part of the title and stay.
const GROUP_SUFFIX = /(?:\s+|\s*[,;:–-]\s*)(?:gruppe|group|grp\.?|gr\.?)\s*(?:\d{1,3}|[a-z])$/;

/**
 * Lower case, accents/umlauts folded, brackets dropped, a trailing type suffix
 * and group suffix stripped: "Strömungsmechanik I (MW1420) VO, Gruppe 3" →
 * "stromungsmechanik i".
 */
export function normaliseTitle(text) {
  let t = String(text || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 3; i++) t = t.replace(GROUP_SUFFIX, "").replace(TYPE_SUFFIX, "").trim();
  return t.replace(/[^a-z0-9]+/g, " ").trim();
}
