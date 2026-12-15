// One course in a results list or on a track page (06-spec §4.2). One link
// (code + title) to the course page; attributes on one line; a two-line
// snippet; the ☆ is a separate toggle button. No filled button in a row.

import { Link } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { LANGUAGE_LABELS } from "../../lib/studyguide/courseView.js";
import { courseHref } from "../../lib/studyguide/paths.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { MatchWhy } from "../cards/MatchWhy.jsx";
import { PeriodPips, useGuide } from "./GuideParts.jsx";

function StarButton({ code, pressed, onToggle }) {
  return (
    <button
      type="button"
      className="sg-target"
      aria-pressed={pressed}
      aria-label={t("Shortlist {code}", { code })}
      onClick={() => onToggle(code)}
      style={{
        border: `1px solid ${pressed ? P.cyanDk : P.border}`,
        background: pressed ? P.cyanLt : P.card,
        color: pressed ? P.cyanDk : P.text2,
        borderRadius: T.rBtn,
        fontSize: 18,
        lineHeight: 1,
        cursor: "pointer",
        flexShrink: 0,
      }}
    >
      <span aria-hidden="true">{pressed ? "★" : "☆"}</span>
    </button>
  );
}

// A static label pill (a regulation page's role): the plain brand tint of the
// "Counts toward" pills, never brandFill, never a link (DESIGN.md study guide).
const pillStyle = {
  display: "inline-flex",
  alignItems: "center",
  padding: "1px 8px",
  borderRadius: T.rPill,
  background: P.cyanLt,
  color: P.cyanDk,
  fontWeight: 600,
};

export function GuideResultRow({
  row,
  name,
  snippet,
  lecturerMatch,
  countsToward,
  pill,
  slots,
  shortlisted,
  onToggleShortlist,
}) {
  const { slug } = useGuide();
  const langs = (row.languages || []).map((l) => t(LANGUAGE_LABELS[l] || l)).join(", ");
  return (
    <li
      style={{
        listStyle: "none",
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: "12px 14px",
        marginBottom: 10,
        display: "flex",
        gap: 12,
        alignItems: "flex-start",
        fontFamily: bd,
      }}
    >
      <div style={{ flex: "1 1 auto", minWidth: 0 }}>
        <Link to={courseHref(slug, row.code)} style={{ textDecoration: "none", color: P.ink, display: "block" }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: P.text2, marginRight: 8 }} className="tum-num">
            {row.code}
          </span>
          <span style={{ fontFamily: hd, fontSize: 15, fontWeight: 700 }}>{name}</span>
        </Link>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "4px 10px",
            alignItems: "center",
            marginTop: 6,
            fontSize: 12,
            color: P.text2,
          }}
        >
          <span className="tum-num">{t("{ec} EC", { ec: row.ec })}</span>
          <PeriodPips runsIn={row.runsIn} slots={slots} />
          {langs ? <span>{langs}</span> : null}
          {pill ? <span style={pillStyle}>{pill}</span> : null}
          {countsToward ? (
            <span>
              {t("Counts toward")}: {countsToward}
            </span>
          ) : null}
        </div>
        {lecturerMatch ? (
          <div style={{ marginTop: 4, fontSize: 12, color: P.text3 }}>
            {t("Lecturer: {names}", { names: lecturerMatch })}
          </div>
        ) : snippet ? (
          <MatchWhy snippet={snippet} />
        ) : null}
      </div>
      <StarButton code={row.code} pressed={shortlisted} onToggle={onToggleShortlist} />
    </li>
  );
}
