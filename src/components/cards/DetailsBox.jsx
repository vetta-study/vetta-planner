// DetailsBox: the "Details" disclosure shared by PlanCard and BrowseCard
// (moved out of PlanCard.jsx, docs/studyguide/06-spec.md S-08). It reads the
// course row as /api/courses serves it: assessment, expectedKnowledge and
// regRequired come from the database, not from the static src/data maps.

import React, { useState } from "react";
import { isDiscontinued, mergedParts, replacedCodes, successorOf } from "../../lib/courseLifecycle.js";
import { guideCourseHref, officialHref } from "../../lib/courseLinks.js";
import { saveBrowseState } from "../../lib/guideHandoff.js";
import { t } from "../../lib/i18n.js";
import { trackGuideLink } from "../../lib/studyguide/analytics.js";
import { getActiveTenantSlug } from "../../lib/tenant.js";
import { _isTUDelft } from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";

// Course descriptions are the official study-guide text (median ~900 chars,
// longest 4076), not the one-line summaries this card was built for. Left
// unclamped they push assessment, prerequisites and the action buttons off the
// bottom of a phone screen. Clamp to six lines and offer a toggle for the ones
// that actually overflow. The threshold is character count rather than a
// measured height because it needs no layout pass, and ~320 characters is
// roughly where the sixth line ends at this width and font size.
var DESC_CLAMP_LINES = 6;
var DESC_CLAMP_CHARS = 320;

// ── CurriculumChangeNote ──────────────────────────────────────────────────────
// Why this course is not the one the student expected. Renders nothing at all
// unless the catalogue says something changed, so every tenant and every
// unaffected course is byte-identical to before this existed.
//
// Two facts, both from migration 0039's columns and both worth saying plainly,
// because a curriculum-year reform is the one plan change a student did not
// make themselves:
//   · retired  — "no longer offered", plus the successor when there is one.
//     Read backwards out of the catalogue via successorOf, so the pairing
//     lives in one column and cannot contradict itself.
//   · merged   — "replaces A, B, C", which is the whole answer to "why is my
//     ASM core suddenly one 15 EC box instead of three courses".
// Never a removal prompt. The course stays in the plan and keeps its EC; what
// to do about it is the student's call, and an automatic drop would move their
// total behind their back.
var CurriculumChangeNote = (props) => {
  var c = props.course;
  var retired = isDiscontinued(c);
  var replaces = replacedCodes(c);
  if (!retired && replaces.length === 0) return null;
  var successor = retired ? successorOf(c.code, props.catalogue) : null;
  return React.createElement(
    "div",
    { style: { marginBottom: 8 } },
    React.createElement(
      "div",
      {
        style: {
          fontSize: 9,
          fontWeight: 800,
          color: P.text3,
          fontFamily: bd,
          letterSpacing: 1,
          textTransform: "uppercase",
          marginBottom: 3,
        },
      },
      t("Curriculum change")
    ),
    retired
      ? React.createElement(
          "div",
          {
            "data-testid": "course-discontinued",
            style: {
              fontSize: 11,
              fontWeight: 600,
              color: P.amberDk,
              background: P.amberLt,
              border: "1px solid #FFDA6A",
              borderRadius: T.rSm,
              padding: "5px 9px",
              lineHeight: 1.5,
              marginBottom: replaces.length > 0 ? 6 : 0,
            },
          },
          // Whole sentences with placeholders, not concatenated fragments:
          // German puts the verb where English does not, and a glued
          // "Nicht mehr angeboten. Ersetzt durch" + code cannot be reordered
          // by a translator.
          successor
            ? t("No longer offered. Replaced by {code}, {name}.", { code: successor.code, name: successor.name })
            : t("No longer offered. It still counts in your plan, but it cannot be added again.")
        )
      : null,
    replaces.length > 0
      ? React.createElement(
          "div",
          {
            "data-testid": "course-replaces",
            style: { fontSize: 11, color: P.text, fontFamily: bd, lineHeight: 1.7 },
          },
          t("Replaces {codes}, merged into this course for 2026-2027.", { codes: replaces.join(", ") })
        )
      : null
  );
};

// ── MergedPartsBox ───────────────────────────────────────────────────────────
// What is actually inside a merged course. The 2026-2027 ASM core is 15 EC in
// one quarter — a fifth of the degree behind a single unlabelled box — and the
// founder's question ("why one box instead of the separate courses?") is really
// the complaint that the box says nothing.
//
// So each part gets its own bordered box with its own name and its own
// description, resolved from the predecessor rows still in the catalogue. Real
// text, no new data: the `replaces` column added by migration 0039 is the only
// input, and mergedParts() refuses to render a partial list.
//
// What this deliberately does NOT do is make them separate PLAN boxes, and the
// footnote says why in the student's own terms. AE4ASM010 has one code, one
// Brightspace page, one registration and one combined assessment — a group
// symposium, four digital exams averaged into a single grade, and one pass/fail
// portfolio over the whole thing. Parts cannot be enrolled in, sat, passed,
// moved or failed separately, so drawing them as independently movable cards
// would be inventing three courses that do not exist. No per-part EC is shown
// for the same reason: the predecessors were 3+3+3=9 EC and the merged course
// is 15, so any split would be fabricated.
var MergedPartsBox = (props) => {
  var parts = mergedParts(props.course, props.catalogue);
  if (parts.length === 0) return null;
  return React.createElement(
    "div",
    { style: { marginBottom: 8 }, "data-testid": "course-parts" },
    React.createElement(
      "div",
      {
        style: {
          fontSize: 9,
          fontWeight: 800,
          color: P.text3,
          fontFamily: bd,
          letterSpacing: 1,
          textTransform: "uppercase",
          marginBottom: 3,
        },
      },
      t("What this course is made of")
    ),
    ...parts.map((part) =>
      React.createElement(
        "div",
        {
          key: part.code,
          "data-testid": "course-part",
          style: {
            background: P.card,
            border: `1px solid ${P.borderLt}`,
            borderRadius: T.rSm,
            padding: "7px 9px",
            marginBottom: 5,
          },
        },
        React.createElement(
          "div",
          { style: { display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" } },
          React.createElement(
            "span",
            { style: { fontSize: 11, fontWeight: 700, color: P.ink, fontFamily: hd, lineHeight: 1.4 } },
            part.name
          ),
          React.createElement(
            "span",
            { style: { fontSize: 9, fontWeight: 600, color: P.text3, fontFamily: bd, letterSpacing: 0.4 } },
            part.code
          )
        ),
        part.desc
          ? React.createElement(
              "div",
              {
                style: {
                  fontSize: 11,
                  color: P.text2,
                  fontFamily: bd,
                  lineHeight: 1.6,
                  marginTop: 3,
                  whiteSpace: "pre-line",
                  // The study-guide descriptions run to ~900 characters. Three
                  // of them unclamped would bury the rest of the card, and this
                  // block is an overview, not the course text.
                  display: "-webkit-box",
                  WebkitLineClamp: 3,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                },
              },
              part.desc
            )
          : null
      )
    ),
    React.createElement(
      "div",
      { style: { fontSize: 10, color: P.text3, fontFamily: bd, lineHeight: 1.6, fontStyle: "italic" } },
      t("Taught and assessed together as one course. You register once and get one grade.")
    )
  );
};

function linkStyle() {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 11,
    fontWeight: 700,
    fontFamily: bd,
    color: P.cyanDk,
    textDecoration: "none",
  };
}

// A new-tab link to the university's own page, with the ↗ glyph.
function externalLink(href, label, onClick) {
  return React.createElement(
    "a",
    { href, target: "_blank", rel: "noopener noreferrer", style: linkStyle(), onClick },
    React.createElement(
      "svg",
      { width: 9, height: 9, viewBox: "0 0 10 10", fill: "none", "aria-hidden": "true" },
      React.createElement("path", {
        d: "M1 9L9 1M9 1H4M9 1V6",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      })
    ),
    label
  );
}

// ── DetailsBox ────────────────────────────────────────────────────────────────
// `chips` is the W4 demotion slot
// (docs/design/friction-reduction-plan-2026-09-22.md): PlanCard passes the
// status chips its face no longer has room for, so they stay one Details click
// from the student instead of competing on the card face. Optional and defaults
// to nothing — BrowseCard, the other caller, renders exactly what it rendered
// before. The "Move to:" picker was demoted here too and reverted the same day;
// see the note at its render site.
export var DetailsBox = (props) => {
  var c = props.course;
  // Straight from the catalogue row (/api/courses), no static side maps.
  var a = c.assessment || null;
  var ek = c.expectedKnowledge || null;
  var reg = c.regRequired === true;
  var guideHref = guideCourseHref(c);
  var offHref = officialHref(c);
  var sgHref = guideHref || offHref;
  var chips = (props.chips || []).filter(Boolean);
  var [descOpen, setDescOpen] = useState(false);
  var descLong = (c.desc || "").length > DESC_CLAMP_CHARS;
  return React.createElement(
    "div",
    {
      // Phone type scale lives in index.html (.details-box): the 9-11px
      // desktop sizes below are unreadable at arm's length on a phone.
      className: "details-box",
      style: {
        marginTop: 6,
        background: P.bg,
        borderRadius: T.rMd,
        padding: "10px 12px",
        border: `1px solid ${P.borderLt}`,
      },
    },
    chips.length > 0
      ? React.createElement(
          "div",
          {
            "data-testid": "plan-card-details-chips",
            style: { display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap", marginBottom: 8 },
          },
          ...chips
        )
      : null,
    React.createElement(CurriculumChangeNote, { course: c, catalogue: props.catalogue }),
    React.createElement(MergedPartsBox, { course: c, catalogue: props.catalogue }),
    React.createElement(
      "div",
      { style: { marginBottom: 8 } },
      React.createElement(
        "div",
        {
          style: {
            fontSize: 9,
            fontWeight: 800,
            color: P.text3,
            fontFamily: bd,
            letterSpacing: 1,
            textTransform: "uppercase",
            marginBottom: 3,
          },
        },
        t("Description")
      ),
      c.desc
        ? React.createElement(
            "div",
            null,
            React.createElement(
              "div",
              {
                "data-testid": "course-desc",
                style: {
                  fontSize: 11,
                  color: P.text,
                  fontFamily: bd,
                  lineHeight: 1.7,
                  // Study-guide text carries real paragraph breaks and bullet
                  // lists; without this they collapse into one run-on block.
                  whiteSpace: "pre-line",
                  ...(descLong && !descOpen
                    ? {
                        display: "-webkit-box",
                        WebkitLineClamp: DESC_CLAMP_LINES,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }
                    : {}),
                },
              },
              c.desc
            ),
            descLong &&
              React.createElement(
                "button",
                {
                  type: "button",
                  onClick: () => setDescOpen(!descOpen),
                  style: {
                    marginTop: 4,
                    padding: 0,
                    border: "none",
                    background: "none",
                    cursor: "pointer",
                    fontSize: 10,
                    fontWeight: 700,
                    fontFamily: bd,
                    color: P.cyanDk,
                    textDecoration: "underline",
                  },
                },
                descOpen ? t("Show less") : t("Show more")
              )
          )
        : React.createElement(
            "div",
            { style: { fontSize: 11, color: P.text3, fontFamily: bd, lineHeight: 1.7, fontStyle: "italic" } },
            t("No description available in database.")
          )
    ),
    React.createElement(
      "div",
      { style: { marginBottom: ek || reg || sgHref ? 8 : 0 } },
      React.createElement(
        "div",
        {
          style: {
            fontSize: 9,
            fontWeight: 800,
            color: P.text3,
            fontFamily: bd,
            letterSpacing: 1,
            textTransform: "uppercase",
            marginBottom: 3,
          },
        },
        t("Assessment")
      ),
      React.createElement(
        "div",
        {
          style: {
            fontSize: 11,
            color: a ? P.text : P.text3,
            fontFamily: bd,
            lineHeight: 1.7,
            fontStyle: a ? "normal" : "italic",
          },
        },
        a || t("Not specified in database.")
      )
    ),
    ek
      ? React.createElement(
          "div",
          { style: { marginBottom: reg || sgHref ? 8 : 0 } },
          React.createElement(
            "div",
            {
              style: {
                fontSize: 9,
                fontWeight: 800,
                color: P.text3,
                fontFamily: bd,
                letterSpacing: 1,
                textTransform: "uppercase",
                marginBottom: 3,
              },
            },
            t("Expected Knowledge")
          ),
          React.createElement("div", { style: { fontSize: 11, color: P.text, fontFamily: bd, lineHeight: 1.7 } }, ek)
        )
      : null,
    reg
      ? React.createElement(
          "div",
          { style: { marginBottom: sgHref ? 8 : 0 } },
          React.createElement(
            "div",
            {
              style: {
                fontSize: 9,
                fontWeight: 800,
                color: P.text3,
                fontFamily: bd,
                letterSpacing: 1,
                textTransform: "uppercase",
                marginBottom: 3,
              },
            },
            t("Registration")
          ),
          React.createElement(
            "div",
            {
              style: {
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: 11,
                fontWeight: 700,
                color: P.amberDk,
                background: P.amberLt,
                border: "1px solid #FFDA6A",
                borderRadius: T.rSm,
                padding: "3px 10px",
                fontFamily: bd,
              },
            },
            _isTUDelft ? t("Registration required via Brightspace Groups") : t("Registration required")
          )
        )
      : null,
    // Study Guide link — last row of the details content (moved off the card
    // face, docs/plans/2026-09-18-tudelft-smoothing.md). Deliberately NOT
    // className="sg-btn": that class is display:none!important under 700px
    // (index.html) because the link used to compete for space on the compact
    // card face. Inside Details it's opt-in — a phone student who opened this
    // box still needs to reach it.
    // With the in-app study guide on (06-spec §4.4), "Course info" opens it in
    // the same tab — after saving Browse so "Back to my plan" can restore it —
    // and the university's page becomes the secondary "Official page ↗".
    // With it off, the single "Study Guide ↗" link is exactly as before.
    guideHref
      ? React.createElement(
          "div",
          { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 14px" } },
          React.createElement(
            "a",
            {
              href: guideHref,
              "data-testid": "details-guide-link",
              onClick: () => {
                trackGuideLink("details_box", "guide");
                saveBrowseState(getActiveTenantSlug());
              },
              style: linkStyle(),
            },
            t("Course info")
          ),
          offHref ? externalLink(offHref, t("Official page"), () => trackGuideLink("details_box", "official")) : null
        )
      : offHref
        ? externalLink(offHref, t("Study Guide"))
        : null
  );
};
