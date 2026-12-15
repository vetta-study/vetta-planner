// Course page header (06-spec §4.2 CourseHeader): breadcrumb, code, h1,
// academic year, source line, and the meta row (EC pill · period pips ·
// language · "Counts toward" static pills). Pills are never links and never
// brandFill (DESIGN.md: category identity never goes on an interactive fill).

import { Link } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { LANGUAGE_LABELS } from "../../lib/studyguide/courseView.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { countsTowardLabel } from "./facetLabels.js";
import { PeriodPips } from "./GuideParts.jsx";
import { YearControls } from "./YearSwitcher.jsx";

const pillStyle = {
  display: "inline-flex",
  alignItems: "center",
  minHeight: 24,
  padding: "2px 10px",
  borderRadius: T.rPill,
  fontSize: 12,
  fontWeight: 600,
};

export function Breadcrumb({ items }) {
  return (
    <nav aria-label={t("Breadcrumb")} style={{ fontFamily: bd, fontSize: 13, color: P.text2, margin: "4px 0 8px" }}>
      <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: 6 }}>
        {items.map((item, i) => (
          <li key={item.href || item.label} style={{ display: "inline-flex", gap: 6 }}>
            {i > 0 ? <span aria-hidden="true">›</span> : null}
            {item.href ? (
              <Link to={item.href} style={{ color: P.cyanDk }}>
                {item.label}
              </Link>
            ) : (
              <span aria-current="page">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function OfficialLink({ href, onClick }) {
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" onClick={onClick} style={{ color: P.cyanDk }}>
      {t("Official page")} <span aria-hidden="true">↗</span>
    </a>
  );
}

function MetaRow({ view, slots, folded }) {
  const langs = view.meta.languages.map((l) => t(LANGUAGE_LABELS[l] || l)).join(", ");
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "6px 12px",
        margin: "12px 0 0",
        fontFamily: bd,
        fontSize: 13,
        color: P.text2,
      }}
    >
      {Number.isFinite(view.meta.ec) ? (
        <span
          className="tum-num"
          style={{ ...pillStyle, background: P.card, border: `1px solid ${P.border}`, color: P.ink }}
        >
          {t("{ec} EC", { ec: view.meta.ec })}
        </span>
      ) : null}
      {view.meta.runsIn.length ? <PeriodPips runsIn={view.meta.runsIn} slots={slots} /> : null}
      {langs ? <span>{langs}</span> : null}
      {view.countsToward.length ? (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          {t("Counts toward")}:
          {view.countsToward.map((c) => (
            <span key={c.category} style={{ ...pillStyle, background: P.cyanLt, color: P.cyanDk }}>
              {countsTowardLabel(c)}
            </span>
          ))}
        </span>
      ) : null}
      {folded}
    </div>
  );
}

export function CourseHeader({ view, crumbs, slots, onOfficial, folded }) {
  return (
    <header>
      <Breadcrumb items={crumbs} />
      <p className="tum-num" style={{ margin: 0, fontFamily: bd, fontSize: 13, fontWeight: 700, color: P.text2 }}>
        {view.code}
      </p>
      <h1 tabIndex={-1} style={{ margin: "2px 0 0", fontFamily: hd, fontSize: 28, fontWeight: 700, color: P.ink }}>
        {view.title}
      </h1>
      <YearControls asOf={view.asOf} years={view.years} />
      {view.source || view.official ? (
        <p style={{ margin: "6px 0 0", fontFamily: bd, fontSize: 13, color: P.text3 }}>
          {view.source ? view.source.text : null}
          {view.source && view.official ? " · " : null}
          <OfficialLink href={view.official} onClick={onOfficial} />
        </p>
      ) : null}
      <MetaRow view={view} slots={slots} folded={folded} />
    </header>
  );
}
