// "At a glance" (06-spec §4.2): lecturers, assessment type, contact hours,
// registration, prerequisites, exclusions — only the rows that exist
// (courseView drops nulls). Prerequisite codes link to their course page when
// they are in this catalogue. With fewer than two rows the course page folds
// them into the meta row instead (AtAGlanceInline).

import { Link } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { courseHref } from "../../lib/studyguide/paths.js";
import { bd, hd, P, T } from "../../lib/theme.js";

function RowValue({ row, slug }) {
  if (row.key !== "prereqs") return row.value || null;
  return row.codes.map((p, i) => (
    <span key={p.code} className="tum-num">
      {i > 0 ? ", " : null}
      {p.inCatalogue ? <Link to={courseHref(slug, p.code)}>{p.code}</Link> : p.code}
    </span>
  ));
}

export function AtAGlance({ rows, slug }) {
  if (!rows.length) return null;
  return (
    <section
      aria-labelledby="sg-glance"
      style={{
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: "14px 16px",
        fontFamily: bd,
      }}
    >
      <h2 id="sg-glance" style={{ margin: "0 0 8px", fontFamily: hd, fontSize: 15, fontWeight: 700, color: P.ink }}>
        {t("At a glance")}
      </h2>
      <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "minmax(0,auto) minmax(0,1fr)", gap: "6px 12px" }}>
        {rows.map((row) => (
          <div key={row.key} style={{ display: "contents" }}>
            <dt style={{ fontSize: 13, color: P.text3 }}>{row.label}</dt>
            <dd style={{ margin: 0, fontSize: 14, color: P.text }}>
              <RowValue row={row} slug={slug} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The folded form: "Label value" spans for the meta row. */
export function AtAGlanceInline({ rows, slug }) {
  return rows.map((row) => (
    <span key={row.key}>
      {row.label}
      {row.value || row.codes ? " " : null}
      <RowValue row={row} slug={slug} />
    </span>
  ));
}
