// Small shared pieces of the study guide (docs/studyguide/06-spec.md §4.2):
// the context every page reads, the brand spinner, the white state cards, the
// period pips and the academic-year line. Cool mist tokens only (DESIGN.md).

import { createContext, useContext } from "react";
import { Link, useLocation } from "react-router-dom";
import { t } from "../../lib/i18n.js";
import { guideAcademicYear } from "../../lib/studyguide/academicYear.js";
import { withYearParam } from "../../lib/studyguide/urlState.js";
import { _hydratedDisplayConfig, qLabel } from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";

/** { slug, tenant, index, shortlist, showToast } — provided by pages/Studyguide.jsx. */
export const GuideContext = createContext(null);

export function useGuide() {
  return useContext(GuideContext);
}

// DESIGN.md "States": spinner in brand colour. No spinner primitive existed
// in src/ (06-spec §4.2), so this is new. The keyframes live in index.html;
// the global prefers-reduced-motion rule there stops the ring.
export function GuideSpinner({ label }) {
  return (
    <div role="status" style={{ display: "flex", alignItems: "center", gap: 10, padding: "24px 0", color: P.text2 }}>
      <span
        aria-hidden="true"
        className="sg-spinner"
        style={{
          width: 20,
          height: 20,
          borderRadius: T.rPill,
          border: `2.5px solid ${P.sand}`,
          borderTopColor: P.cyan,
          display: "inline-block",
          animation: "sg-spin .8s linear infinite",
        }}
      />
      <span style={{ fontSize: 13, fontFamily: bd }}>{label || t("Loading study guide")}</span>
    </div>
  );
}

const cardStyle = {
  background: P.card,
  borderRadius: T.rCard,
  boxShadow: T.shadowCard,
  padding: "20px 20px 18px",
  maxWidth: 520,
  margin: "24px auto",
  textAlign: "center",
  fontFamily: bd,
};

export function ghostButtonStyle() {
  return {
    minHeight: 44,
    padding: "0 16px",
    borderRadius: T.rBtn,
    border: `1px solid ${P.border}`,
    background: P.card,
    color: P.text,
    fontFamily: bd,
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
  };
}

export function filledButtonStyle() {
  return {
    minHeight: 44,
    padding: "0 18px",
    borderRadius: T.rBtn,
    border: "none",
    background: P.brandFill,
    color: "#fff",
    boxShadow: T.shadowPrimary,
    fontFamily: bd,
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
  };
}

/** A centred white card: errors, 404s, the session-expired and non-member states. */
export function StateCard({ title, children, action }) {
  return (
    <section style={cardStyle}>
      {title ? (
        <h2 style={{ margin: "0 0 8px", fontFamily: hd, fontSize: 18, fontWeight: 700, color: P.ink }}>{title}</h2>
      ) : null}
      {children ? <div style={{ fontSize: 14, color: P.text2, lineHeight: 1.55 }}>{children}</div> : null}
      {action ? <div style={{ marginTop: 14 }}>{action}</div> : null}
    </section>
  );
}

// A ?year= the server rejects (400 invalid_year, e.g. a shared link from a
// later year): the way back to the current year, never a dead end.
function BadYearCard() {
  const { pathname, search } = useLocation();
  return (
    <StateCard
      title={t("That academic year is not available.")}
      action={
        <Link
          to={{ pathname, search: withYearParam(search, null) }}
          style={{ display: "inline-flex", alignItems: "center", minHeight: 44, color: P.cyanDk, fontWeight: 600 }}
        >
          {t("Show {year} (current)", { year: guideAcademicYear(_hydratedDisplayConfig) })}
        </Link>
      }
    />
  );
}

/** The error states every page shares (§4.2 state matrix). */
export function GuideErrorState({ status, onRetry, what = "list" }) {
  if (status === "session_expired") {
    return (
      <StateCard
        title={t("Your session has expired. Reload the page.")}
        action={
          <button type="button" style={ghostButtonStyle()} onClick={() => window.location.reload()}>
            {t("Reload")}
          </button>
        }
      />
    );
  }
  if (status === "bad_year") return <BadYearCard />;
  if (status === "too_many") return <StateCard title={t("Too many requests. Try again in a minute.")} />;
  return (
    <StateCard
      title={what === "course" ? t("The course could not load.") : t("The course list could not load.")}
      action={
        onRetry ? (
          <button type="button" style={ghostButtonStyle()} onClick={onRetry}>
            {t("Retry")}
          </button>
        ) : null
      }
    />
  );
}

/** "Academic year 2026-27" (D5): muted, under the h1 of every page. */
export function AcademicYearLine() {
  return (
    <p style={{ margin: "4px 0 0", fontSize: 13, color: P.text3, fontFamily: bd }}>
      {t("Academic year {year}", { year: guideAcademicYear(_hydratedDisplayConfig) })}
    </p>
  );
}

/** Joins labels as "A, B and C". */
function joinAnd(items) {
  if (items.length <= 1) return items.join("");
  return t("{a} and {b}", { a: items.slice(0, -1).join(", "), b: items[items.length - 1] });
}

/**
 * Filled pip per period the course runs in. Colour is never the only signal:
 * the visually hidden sentence says it (WCAG 1.4.1), and the inactive pip uses
 * the interactive-border ink (≥3:1, WCAG 1.4.11).
 */
export function PeriodPips({ runsIn, slots = 4 }) {
  const active = new Set(runsIn || []);
  const labels = (runsIn || []).map((q) => qLabel(q));
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span aria-hidden="true" style={{ display: "inline-flex", gap: 3 }}>
        {Array.from({ length: slots }, (_, k) => k + 1).map((q) => (
          <span
            key={q}
            style={{
              width: 9,
              height: 9,
              borderRadius: 2,
              background: active.has(q) ? P.brandFill : "transparent",
              border: `1.5px solid ${active.has(q) ? P.brandFill : P.border}`,
              boxSizing: "border-box",
            }}
          />
        ))}
      </span>
      <span aria-hidden="true" style={{ fontSize: 12, color: P.text2 }}>
        {labels.join(" · ")}
      </span>
      <span className="sr-only">{t("Runs in {periods}", { periods: joinAnd(labels) })}</span>
    </span>
  );
}
