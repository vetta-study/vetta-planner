// One muted line under a search result saying WHY the course matched
// (docs/course-search-plan.md §8, §10, §11).
//
//     "…design of unmanned aerial vehicles for urban…"
//
// No leading field-label prefix ("Description · ") on the quoted case: the
// line sits directly under a course card the student is already reading, so
// naming the field it came from was measurable noise, not information (W9
// friction pass, 2026-09-22). The label is still shown ALONE for the
// cross-language fallback below, where there is no quote to sit next to —
// there it is the only content, not a duplicate of anything self-evident.
//
// It renders what `matchSnippet()` in src/lib/search/rank.js already worked
// out and decides nothing about relevance itself. Three of that helper's
// behaviours are load-bearing here and must not be re-implemented:
//
//   - It returns null for a title-only or code-only match. A title match is
//     self-evident and this line would be noise on most results, so "render
//     nothing" arrives as a null snippet rather than as a branch here.
//   - It returns `{ field, text: null }` when the index matched the OTHER
//     language and the term is absent from the text the student is reading.
//     That renders as the field label with no quote — never German prose to
//     an English reader (§8).
//   - Its `ranges` are offsets into `snippet.text` exactly as given, leading
//     ellipsis included. They are used verbatim.
//
// HIGHLIGHTING IS SIBLING <span> ELEMENTS, never dangerouslySetInnerHTML
// (§8). The highlighted substring comes from course text, which is tenant
// data rather than student input, but building HTML from it would put a
// catalogue row one bad character away from injecting markup into the
// planner — and there is no upside, because a span per range renders the
// same thing.
//
// DESIGN.md: border-radius 0, no shadow, flat fill, 12px, the `bd` body
// stack (IBM Plex Mono is reserved for credits and codes — this is prose),
// P.text3 for the line and P.blueLL as the flat highlight background, 4px
// top gap on the 8px spacing base. One line, ellipsis-truncated at 390px.
// ONE highlight treatment only — a subtle P.blueLL background tint. An
// earlier version also swapped the highlighted span's ink from the line's
// ambient P.text3 to P.text, which made every hit read as bold-and-tinted
// rather than just tinted; that second, visually distinct treatment is gone.

import { t } from "../../lib/i18n.js";
import { bd, P, T } from "../../lib/theme.js";

// rank.js hands back the base field KEY, never English copy, so the label
// lives here where t() does. A field with no entry renders no label rather
// than its raw key — a tenant-three field arriving before its translation
// must not print "expectedOutcomes" at a student.
const FIELD_LABELS = {
  desc: "Description",
  tags: "Tags",
  assessment: "Assessment",
  expectedKnowledge: "Expected Knowledge",
};

// A dense snippet can carry far more matches than a one-line, ellipsis-
// truncated row should light up — capped so the eye still lands somewhere.
// Later matches still render (the quoted text stays verbatim), just as
// plain text rather than another highlight.
const MAX_HIGHLIGHTS = 3;

// text + [start, end) ranges -> alternating plain/highlighted pieces.
//
// Defensive about the ranges rather than trusting them: they are consumed as
// slice bounds, so a malformed pair must degrade to plain text instead of
// producing an empty or duplicated line. Overlapping and out-of-order pairs
// are skipped, and every end is clamped to the string.
function toSegments(text, ranges) {
  const out = [];
  let at = 0;
  let highlighted = 0;
  for (const range of Array.isArray(ranges) ? ranges : []) {
    if (!Array.isArray(range)) continue;
    const start = range[0];
    const end = Math.min(text.length, range[1]);
    if (!Number.isInteger(start) || !Number.isInteger(range[1])) continue;
    if (start < at || end <= start) continue;
    if (start > at) out.push({ text: text.slice(at, start), hit: false });
    const hit = highlighted < MAX_HIGHLIGHTS;
    if (hit) highlighted++;
    out.push({ text: text.slice(start, end), hit });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

/**
 * @param {{snippet: {field: string, text: string|null, ranges: number[][]}|null}} props
 *   `snippet` is `matchSnippet()`'s return value, passed straight through —
 *   typically `snippetFor(course)` from useCourseSearch. Null renders null.
 */
export function MatchWhy({ snippet }) {
  if (!snippet) return null;
  const label = FIELD_LABELS[snippet.field];
  if (!label) return null;

  const text = typeof snippet.text === "string" ? snippet.text : "";
  const segments = text ? toSegments(text, snippet.ranges) : null;

  return (
    <div
      className="match-why"
      style={{
        fontFamily: bd,
        fontSize: 12,
        lineHeight: 1.4,
        color: P.text3,
        marginTop: 4,
        borderRadius: T.rSm,
        // One line at any width. The overflow container is this element, so
        // the highlight spans inside it clip with the text rather than
        // forcing the card wider at 390px.
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
    >
      {segments ? (
        <>
          {'"'}
          {segments.map((segment, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional slices of one immutable string — the index IS their identity, and there is no stable alternative.
              key={i}
              style={segment.hit ? { background: P.blueLL, borderRadius: T.rSm } : undefined}
            >
              {segment.text}
            </span>
          ))}
          {'"'}
        </>
      ) : (
        t(label)
      )}
    </div>
  );
}
