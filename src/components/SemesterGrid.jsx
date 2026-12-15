// Presentational quarter/semester grid — shared card anatomy (PlanCard/MiniCard,
// EC chip, WS/SS sublabel) between Plan A's main planner, Plan B's Configure
// editor, and the read-only Compare overlay. Driven entirely by `qNums` so the
// same component renders a 2-up (TUM year) or 4-up (non-TUM) layout.

import { t } from "../lib/i18n.js";
import { effectiveSpan } from "../lib/planStructure.js";
import { ecChipLabel, overCapLabel, quarterBands } from "../lib/quarterBands.js";
import { _isTUM, _themeVariant, qLabel, subLabelForPeriod } from "../lib/tenantFlags.js";
import { bd, P, T } from "../lib/theme.js";
import { MiniCard } from "./cards/MiniCard.jsx";
import { PlanCard } from "./cards/PlanCard.jsx";

export function SemesterGrid({
  plan,
  qNums,
  conflicts,
  onRemove,
  onChangeQ,
  accent,
  catalogue,
  readOnly,
  emptyLabel,
  onBrowseClick,
  highlightCodes,
  deltaLabel,
  // periodCount: the PLAN's total period count (n), not qNums.length — a
  // TUM year-row always shows 2 quarters at once regardless of whether the
  // plan itself spans 4 or 8+ semesters, so these must stay independent.
  // Defaults to 4 (today's only value) so every existing call site, none of
  // which pass it, is byte-identical. rules: rulesConfig, for bandFor's scale
  // math — also optional/byte-identical when omitted.
  // The student's intake offset, forwarded to every PlanCard below. Without it
  // each card defaults to 0 and a spring student sees the quarter picker list
  // AUTUMN columns, and never sees the no-legal-column warning, on the Plan B
  // builder and the Compare view. Defaults to 0, so an omitting call site is
  // byte-identical to today.
  offset,
  periodCount,
  rules,
}) {
  var n = periodCount || 4;
  // Cool mist inverts the column: a tinted panel holding white cards, instead
  // of a white panel holding white cards separated only by hairlines
  // (DESIGN.md -> "Period columns").
  var mist = _themeVariant === "mist";
  var gridClass = qNums.length === 2 ? "grid2" : qNums.length === 4 ? "grid4" : "grid-dyn";
  // Same call pattern — and the same pinned-EC floor — the main Plan A grid
  // uses (App.jsx), so a quarter whose compulsory EC alone exceeds the cap is
  // painted identically in Plan B's Configure editor and the Compare overlay.
  // No pinnedEcByQuarter map is passed: App memoized one, this component has
  // no such memo, and quarterBands falls back to the very immovableEcInQuarter
  // call that used to sit inline here.
  var rows = quarterBands({ plan: plan, quarters: qNums, rules: rules, n: n });
  return (
    <div className={gridClass} data-cols={qNums.length} style={{ gap: 14 }}>
      {rows.map((row) => {
        var q = row.q;
        var ec = row.ec;
        var primary = plan.filter((p) => p.assignedQ === q);
        var cont = plan.filter((p) => {
          var span = effectiveSpan(p);
          return span > 1 && p.assignedQ < q && p.assignedQ + span - 1 >= q;
        });
        var band = row.band;
        var ok = band.ok;
        var warn = band.warn;
        var heavy = band.heavy;
        var overCap = band.overCap;
        return (
          <div
            key={q}
            className="q-card"
            style={{
              background: mist ? T.colBg : P.card,
              borderRadius: mist ? T.rCol : T.rCard,
              padding: mist ? 10 : 14,
              border: mist ? "none" : `1px solid ${P.border}`,
              minHeight: 260,
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 10,
                paddingBottom: 8,
                padding: mist ? "2px 4px 8px" : undefined,
                borderBottom: mist ? "none" : `1px solid ${P.borderLt}`,
              }}
            >
              <span
                style={{ fontSize: 16, fontWeight: 800, color: accent || P.navy, fontFamily: bd, letterSpacing: -0.3 }}
              >
                {qLabel(q)}
              </span>
              {/* Offset-aware, like App.jsx's own two grids. `qSubN[q-1]` read
                  the tenant's CALENDAR array by the student's own column
                  number, so a spring-intake student saw one season in Plan A
                  and a different one here and in Compare. periodsPerYear is
                  TUM's 2 — the only value it takes on the year-row path, and
                  unused on the non-TUM branch. */}
              <span style={{ fontSize: 11, color: P.text3, fontFamily: bd }}>
                {subLabelForPeriod(q, n, 2, offset || 0)}
              </span>
              <div
                style={{
                  background: mist ? P.card : P.bg,
                  border: mist ? "none" : `1px solid ${warn ? P.warnBd : ok ? "transparent" : P.border}`,
                  borderRadius: mist ? T.rPill : T.rSm,
                  padding: "3px 10px",
                }}
              >
                <span
                  className="tum-num"
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    fontFamily: bd,
                    color: warn ? P.warn : ok ? P.green : P.text3,
                  }}
                >
                  {ecChipLabel(ec, band)}
                </span>
              </div>
            </div>
            {overCap && (
              <div
                style={{
                  fontSize: 10,
                  color: P.redDk,
                  background: P.redLt,
                  borderRadius: T.rSm,
                  padding: "5px 10px",
                  marginBottom: 8,
                  fontFamily: bd,
                  fontWeight: 600,
                  border: `1px solid ${P.redBd}`,
                }}
              >
                {overCapLabel(band)}
              </div>
            )}
            {!overCap && heavy && (
              <div
                style={{
                  fontSize: 10,
                  color: P.ppd,
                  background: P.warnLt,
                  borderRadius: T.rSm,
                  padding: "5px 10px",
                  marginBottom: 8,
                  fontFamily: bd,
                  fontWeight: 600,
                  border: `1px solid ${P.warnBd}`,
                }}
              >
                {_isTUM ? t("High workload semester") : t("High workload quarter")}
              </div>
            )}
            <div style={{ flex: 1 }}>
              {primary.length === 0 && cont.length === 0 && (
                <div style={{ textAlign: "center", paddingTop: 30 }}>
                  <p style={{ fontSize: 11, color: P.text3, fontFamily: bd, margin: "0 0 10px" }}>
                    {emptyLabel || t("No courses yet")}
                  </p>
                  {!readOnly && onBrowseClick && (
                    <button
                      type="button"
                      onClick={onBrowseClick}
                      style={{
                        background: P.card,
                        border: `1.5px solid ${P.cyanMd}`,
                        borderRadius: T.rSm,
                        padding: "7px 14px",
                        cursor: "pointer",
                        fontSize: 12,
                        fontWeight: 700,
                        color: P.cyanDk,
                        fontFamily: bd,
                      }}
                    >
                      {t("+ Browse electives")}
                    </button>
                  )}
                </div>
              )}
              {primary.map((e) => {
                var delta = deltaLabel ? deltaLabel(e.course.code) : null;
                var highlighted = (highlightCodes || []).indexOf(e.course.code) >= 0;
                var card = readOnly ? (
                  <MiniCard key={e.course.code} entry={e} accent={accent || P.navy} />
                ) : (
                  <PlanCard
                    key={e.course.code}
                    entry={e}
                    conflicts={conflicts}
                    onRemove={() => onRemove(e)}
                    onChangeQ={(nq) => onChangeQ(e.course.code, nq)}
                    accent={accent}
                    catalogue={catalogue}
                    periodCount={n}
                    offset={offset || 0}
                  />
                );
                if (!delta && !highlighted) return card;
                return (
                  <div
                    key={e.course.code}
                    style={{
                      borderRadius: T.rMd,
                      outline: highlighted ? `2px solid ${P.cyanMd}` : "none",
                      outlineOffset: 1,
                    }}
                  >
                    {delta && (
                      <div
                        style={{
                          fontSize: 9,
                          fontWeight: 700,
                          color: P.cyanDk,
                          fontFamily: bd,
                          marginBottom: 2,
                        }}
                      >
                        {delta}
                      </div>
                    )}
                    {card}
                  </div>
                );
              })}
              {cont.map((p) => (
                <div
                  key={`${p.course.code}c`}
                  style={{
                    background: P.cyanLt,
                    border: `1.5px dashed ${P.cyanMd}`,
                    borderRadius: T.rSm,
                    padding: "5px 10px",
                    marginBottom: 6,
                    fontSize: 10,
                    fontWeight: 600,
                    fontFamily: bd,
                    display: "flex",
                    justifyContent: "space-between",
                    color: P.cyanDk,
                  }}
                >
                  <span>{`-> ${p.course.code}`}</span>
                  <span className="tum-num">{t("{ec} EC", { ec: (p.course.ec / effectiveSpan(p)).toFixed(1) })}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
