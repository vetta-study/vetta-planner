import { memo } from "react";
import { columnDeadlineText, columnOverMaxText, columnRangeText } from "../lib/findingText.js";
import { getLocale, t } from "../lib/i18n.js";
import { ecBuckets, ecRangeLabel } from "../lib/planHelpers.js";
import { _fixedExtraEC, _prereqsEnforced, isYearLayout, periodDisplayLabel, qLabel } from "../lib/tenantFlags.js";
import { bd, P, T } from "../lib/theme.js";
import { fmtDayMonth, fmtMin, WEEKDAYS } from "../lib/timetable/dates.js";

// Every total-EC row counts the whole degree, not the plannable part. On a
// tenant whose later years are fixed (TU Delft: a 60 EC Year 2 nobody plans)
// validation works in Year-1 numbers, so the raw finding says 48.0 / 60 while
// the stats tile two rows below says 108.0 / 120 — two different totals under
// nearly the same label. Offsetting both sides keeps the pass/fail identical
// and makes the two agree. _fixedExtraEC is 0 everywhere else.
const wholeDegree = (n) => (typeof n === "number" ? n + _fixedExtraEC : null);

// A period with no year tab around it: "Y2 Q3" under the year layout.
const periodText = (p) => (isYearLayout() ? periodDisplayLabel(p) : qLabel(p));

// A column over its max is a warning, not a blocker: the FPSO caps what the
// column counts, it does not forbid taking more (founder, 2026-10-09). Amber,
// and fix:false like every other advisory row, so it never arms the AI fix
// button on its own.
const columnOverMax = (c) => c.max != null && c.ec > c.max;
const columnOverMaxRow = (c) => ({
  columnKey: c.id,
  icon: "⚠",
  color: P.warn,
  bg: P.warnLt,
  border: P.warnBd,
  text: columnOverMaxText(c),
  fix: false,
});

// Timetable clashes (useTimetable) as rows: amber and fix:false — a warning,
// never blocking, so they can't arm "Fix conflicts" or the submit gate. Up to
// three, then "+n more". An exam clash always names its term (a bare date is
// ambiguous across a two-year plan); a weekly clash does only when the list
// spans more than one term.
function timetableClashRows(clashes) {
  const multiTerm = new Set(clashes.map((c) => c.termLabel).filter(Boolean)).size > 1;
  const warn = { icon: "⚠", color: P.warn, bg: P.warnLt, border: P.warnBd, fix: false };
  const out = clashes.slice(0, 3).map((c, i) => {
    const exam = c.kind === "exam";
    let when = exam ? fmtDayMonth(c.date, getLocale()) : `${t(WEEKDAYS[c.weekday])} ${fmtMin(c.startMin)}`;
    if (c.termLabel && (exam || multiTerm)) when = `${when}, ${c.termLabel}`;
    return { ...warn, key: `tt-clash-${i}`, text: t("Time clash: {a} & {b} ({when})", { a: c.a, b: c.b, when }) };
  });
  if (clashes.length > 3) out.push({ ...warn, key: "tt-clash-more", text: t("+{n} more", { n: clashes.length - 3 }) });
  return out;
}

export const PlanChecklist = memo(function PlanChecklist({
  liveValidation,
  loading,
  onFixConflicts,
  onFocusCourse,
  ppdEc,
  vertical,
  columnsOnly,
  timetableClashes = [],
  // Optional. When set, per-column rows render as buttons that call it with
  // the column key (Columns page: tap a row to open that column). Absent, the
  // rows stay static. Vertical layout only.
  onSelectColumn,
  // Optional, with onSelectColumn: the open column's row gets aria-current.
  selectedColumnKey,
}) {
  const findings = liveValidation?.findings || [];
  const hasECRange = findings.some(
    (f) => f.type === "total_ec_low" || f.type === "total_ec_high" || f.type === "total_ec_over_soft"
  );

  const rows = [];

  if (ppdEc != null) {
    const under = ppdEc < 4;
    const over = ppdEc > 12;
    const ok = !under && !over;
    rows.push({
      icon: ok ? "✓" : "✗",
      // Under and over are both blocking errors, so the row carries the same
      // red as the Total-EC row: colour = severity here, never category.
      color: ok ? P.green : P.red,
      bg: ok ? P.greenLt : P.redLt,
      border: ok ? P.greenBd : P.redBd,
      text: ok
        ? t("PPD: {ec} / 4–12 EC", { ec: ppdEc.toFixed(1) })
        : under
          ? t("PPD: {ec} EC, need {more} more (min 4)", { ec: ppdEc.toFixed(1), more: (4 - ppdEc).toFixed(1) })
          : t("PPD: {ec} EC, max 12 exceeded", { ec: ppdEc.toFixed(1) }),
      fix: !ok,
    });
  }

  // Per-column rows (SPO Appendix-1 elective master's-module columns) are
  // rendered from ec_summary's `columns` data on BOTH surfaces — every column
  // on the Columns page, failing columns only on the planner — so the raw
  // column_low/column_high/column_total_low findings stay skipped everywhere
  // to avoid rendering each problem twice. Skipping them is a de-duplication
  // measure, NOT a decision to hide them; see the planner branch below.
  // On the Columns page, total EC / workload overload-underload are last-page
  // (final planner) concerns, so they're skipped there too.
  const columnSkipTypes = columnsOnly
    ? [
        "column_low",
        "column_high",
        "column_total_low",
        "column_deadline_missed",
        "workload_overload",
        "workload_underload",
        "total_ec_low",
        "total_ec_high",
        "total_ec_over_soft",
      ]
    : ["column_low", "column_high", "column_total_low"];

  findings.forEach((f) => {
    // PPD is rendered from the dedicated `ppdEc` prop above (richer "need X more"
    // copy), so the findings-based PPD rows are intentionally skipped here.
    if (f.type === "ppd_low" || f.type === "ppd_high") return;
    // Per-category rows are rendered below from ec_summary's `categories` data
    // (always present, pass or fail) so every bucket shows a row, not just
    // failing ones — category_low/category_high findings would duplicate them.
    if (f.type === "category_low" || f.type === "category_high") return;
    if (columnSkipTypes.includes(f.type)) return;
    if (f.type === "ec_summary") {
      if (columnsOnly) {
        const columns = ecBuckets(f.data, { columns: true });
        for (const c of columns) {
          if (columnOverMax(c)) {
            rows.push(columnOverMaxRow(c));
            continue;
          }
          const ok = !(c.min != null && c.ec < c.min);
          rows.push({
            columnKey: c.id,
            icon: ok ? "✓" : "✗",
            color: ok ? P.green : P.red,
            bg: ok ? P.greenLt : P.redLt,
            border: ok ? P.greenBd : P.redBd,
            text: columnRangeText(c),
            fix: !ok,
          });
        }
        if (f.data.columnTotalMin != null) {
          // Counted EC: a column's surplus above its max cannot fill the total.
          const totalEc = columns.reduce((s, c) => s + c.counted, 0);
          const ok = totalEc >= f.data.columnTotalMin;
          // Advisory (amber) rather than blocking (red) on this page, because
          // Continue deliberately does NOT gate on the combined 60 EC — only on
          // the per-column bounds — deferring the total to the final planner.
          // Rendering it as a red ✗ next to an enabled Continue read as a bug:
          // a failing requirement the student was allowed to walk past with no
          // explanation. The copy now says where it gets finished instead.
          rows.push({
            icon: ok ? "✓" : "⚠",
            color: ok ? P.green : P.warn,
            bg: ok ? P.greenLt : P.warnLt,
            border: ok ? P.greenBd : P.warnBd,
            text: ok
              ? t("Master's modules total: {ec} / {min} EC", {
                  ec: totalEc.toFixed(1),
                  min: f.data.columnTotalMin,
                })
              : t("Master's modules total: {ec} / {min} EC, you can add the rest on the planner", {
                  ec: totalEc.toFixed(1),
                  min: f.data.columnTotalMin,
                }),
            fix: false,
          });
        }
        return;
      }
      if (!hasECRange) {
        const d = f.data || {};
        rows.push({
          icon: "✓",
          color: P.green,
          bg: P.greenLt,
          border: P.greenBd,
          text: t("Total EC: {total} EC", { total: wholeDegree(d.total || 0).toFixed(1) }),
          fix: false,
        });
      }
      for (const c of ecBuckets(f.data, { columns: false })) {
        const under = c.min != null && c.ec < c.min;
        const over = c.max != null && c.ec > c.max;
        const ok = !under && !over;
        rows.push({
          icon: ok ? "✓" : "✗",
          color: ok ? P.green : P.red,
          bg: ok ? P.greenLt : P.redLt,
          border: ok ? P.greenBd : P.redBd,
          text: t("{label}: {ec} / {range} EC", {
            label: c.label,
            ec: c.ec.toFixed(1),
            range: ecRangeLabel(c.min, c.max),
          }),
          fix: !ok,
        });
      }
      // Failing per-column rows, on the FINAL PLANNER too — not just the
      // columns onboarding page. Column bounds keep blocking submission after
      // the student leaves that page, but the checklist used to drop
      // column_low/column_high/column_total_low here, so removing a master's
      // module on the planner could break a column with zero feedback: the
      // "Master's modules: 60.0 / 60+ EC" category row still passed, the
      // checklist rendered all-green, and because no row carried fix:true the
      // "Ask AI to fix this" button never lit up either — even though
      // buildFixPrompt already knows how to repair every one of these.
      //
      // Only failing columns render here. All seven would bury the six
      // category rows the planner sidebar is actually built around; the
      // columns page above still lists every column, pass or fail.
      // Over the max is amber since 2026-10-09: it no longer blocks, the
      // surplus just does not count.
      const plannerColumns = ecBuckets(f.data, { columns: true });
      for (const c of plannerColumns) {
        if (columnOverMax(c)) {
          rows.push(columnOverMaxRow(c));
          continue;
        }
        if (!(c.min != null && c.ec < c.min)) continue;
        rows.push({
          columnKey: c.id,
          icon: "✗",
          color: P.red,
          bg: P.redLt,
          border: P.redBd,
          text: columnRangeText(c),
          fix: true,
        });
      }
      // Normally no combined column-total row here. courseModuleColumn()
      // maps every mastermodule to exactly one column and falls back to the
      // track:null catch-all, so the PLANNED column total equals the
      // "Master's modules" category EC — and on TUM both bounds are 60
      // (categoryMinimums.mastermodule.min and moduleColumnMinTotal). The row
      // would restate the category row above it, to the decimal: two
      // adjacent red pills in a 300px sidebar carrying one deficit. The
      // columns onboarding page still shows the total, because there the
      // category rows are not rendered at all.
      //
      // The exception is a column over its max: the gate's column total then
      // counts only up to each max, so it can be short while the category row
      // (planned EC) passes. Without this row the sidebar would read all-green
      // on a plan the export refuses.
      if (f.data.columnTotalMin != null) {
        const counted = plannerColumns.reduce((s, c) => s + c.counted, 0);
        const surplus = plannerColumns.some(columnOverMax);
        if (surplus && counted < f.data.columnTotalMin) {
          rows.push({
            icon: "✗",
            color: P.red,
            bg: P.redLt,
            border: P.redBd,
            text: t("Master's modules total: {ec} / {min} EC", {
              ec: counted.toFixed(1),
              min: f.data.columnTotalMin,
            }),
            fix: true,
          });
        }
      }
      return;
    }
    if (f.type === "total_ec_low") {
      const d = f.data || {};
      rows.push({
        icon: "✗",
        color: P.red,
        bg: P.redLt,
        border: P.redBd,
        text: t("Total EC: {total} EC (min: {required})", {
          total: wholeDegree(d.total || 0).toFixed(1),
          required: wholeDegree(d.required) ?? "?",
        }),
        fix: true,
      });
      return;
    }
    if (f.type === "total_ec_high") {
      const d = f.data || {};
      rows.push({
        icon: "✗",
        color: P.red,
        bg: P.redLt,
        border: P.redBd,
        text: t("Total EC: {total} EC (max: {max})", {
          total: wholeDegree(d.total || 0).toFixed(1),
          max: wholeDegree(d.max) ?? "?",
        }),
        fix: true,
      });
      return;
    }
    if (f.type === "total_ec_over_soft") {
      const d = f.data || {};
      rows.push({
        icon: "⚠",
        color: P.warn,
        bg: P.warnLt,
        border: P.warnBd,
        text: t("Total EC: {total} EC (over {max}, not mandatory)", {
          total: wholeDegree(d.total || 0).toFixed(1),
          max: wholeDegree(d.max) ?? "?",
        }),
        fix: false,
      });
      return;
    }
    if (f.type === "missing_compulsory") {
      const codes = (f.items || []).join(", ");
      rows.push({
        icon: "✗",
        color: P.red,
        bg: P.redLt,
        border: P.redBd,
        text: t("Missing: {codes}", { codes }),
        fix: true,
      });
      return;
    }
    if (f.type === "prerequisite") {
      const items = f.items || [];
      const n = items.length;
      const noun = f.severity === "error" ? t("Prerequisite conflicts") : t("Prerequisite issues");
      const count = n !== 1 ? t("{n} courses", { n }) : t("{n} course", { n });
      const label = `${noun} (${count})`;
      const codes = items.map((it) => it.code);
      if (f.severity === "error") {
        // Same App.jsx convention (see "conflictsBlocking"): red only when
        // this tenant actually enforces prerequisites (TU Delft); TUM's
        // advisory-only prereqs render as an amber warning even for an
        // otherwise "error"-severity finding.
        if (_prereqsEnforced) {
          rows.push({
            key: "prerequisite",
            icon: "✗",
            color: P.red,
            bg: P.redLt,
            border: P.redBd,
            text: label,
            codes,
            fix: true,
          });
        } else {
          rows.push({
            key: "prerequisite",
            icon: "⚠",
            color: P.warn,
            bg: P.warnLt,
            border: P.warnBd,
            text: label,
            codes,
            fix: true,
          });
        }
      } else {
        rows.push({
          key: "prerequisite",
          icon: "⚠",
          color: P.warn,
          bg: P.warnLt,
          border: P.warnBd,
          text: label,
          codes,
          fix: false,
        });
      }
      return;
    }
    if (f.type === "workload_overload") {
      const qLabel = f.data?.quarterLabel ?? t("Q");
      const fmt = (list) =>
        list.map((i) => t("{q}{quarter} ({ec} EC)", { q: qLabel, quarter: i.quarter, ec: i.ec.toFixed(1) })).join(", ");
      // Two different messages, because they ask two different things of the
      // student. "Overloaded" means rebalance; a period whose compulsory
      // courses alone breach the ceiling cannot be rebalanced, and telling the
      // student to try is the same dead end the prerequisite gate used to hit.
      const items = f.items || [];
      const movable = items.filter((i) => i.remediable !== false);
      const pinned = items.filter((i) => i.remediable === false);
      if (movable.length > 0) {
        rows.push({
          icon: "⚠",
          color: P.warn,
          bg: P.warnLt,
          border: P.warnBd,
          text: t("Overloaded: {qs}", { qs: fmt(movable) }),
          fix: false,
        });
      }
      if (pinned.length > 0) {
        // Neutral tone, not amber: the student has no move against it, and an
        // alarm colour on an unactionable row is what drove compulsory-course
        // deletions on TU Delft (2026-09-18 analysis).
        rows.push({
          icon: "ℹ",
          color: P.text2,
          bg: P.bg,
          border: P.borderLt,
          text: t(
            "Heavy by curriculum: {qs}. Compulsory courses alone exceed the {threshold} EC guideline, so this cannot be reduced.",
            {
              qs: fmt(pinned),
              threshold: f.data?.threshold ?? 19,
            }
          ),
          fix: false,
        });
      }
      return;
    }
    if (f.type === "workload_underload") {
      const qLabel = f.data?.quarterLabel ?? t("Q");
      const qs = (f.items || [])
        .map((i) => t("{q}{quarter} ({ec} EC)", { q: qLabel, quarter: i.quarter, ec: i.ec.toFixed(1) }))
        .join(", ");
      rows.push({
        icon: "⚠",
        color: P.warn,
        bg: P.warnLt,
        border: P.warnBd,
        text: t("Light load: {qs}", { qs }),
        fix: false,
      });
      return;
    }
    // IDE spec S6: a graduation project placed before its earliest period.
    // Only items that carry earliestPeriod get a row (tudelft-ide rows alone
    // do), so every other tenant's checklist is unchanged.
    if (f.type === "placement_out_of_range") {
      for (const i of (f.items || []).filter((x) => x.earliestPeriod)) {
        rows.push({
          icon: "⚠",
          color: P.warn,
          bg: P.warnLt,
          border: P.warnBd,
          text: t("{code} cannot start in {period} (earliest: {earliest})", {
            code: i.code,
            period: periodText(i.assignedQ),
            earliest: periodText(i.earliestPeriod),
          }),
          fix: false,
        });
      }
      return;
    }
    // IDE spec S8.5: another programme's course. Only track-scoped rules
    // produce this finding.
    if (f.type === "not_open_to_track") {
      for (const i of f.items || []) {
        rows.push({
          icon: "⚠",
          color: P.warn,
          bg: P.warnLt,
          border: P.warnBd,
          text: t("{code} belongs to another programme and cannot count towards yours (TER Appendix 1 Art. 5.3)", {
            code: i.code,
          }),
          fix: false,
        });
      }
      return;
    }
    if (f.type === "column_deadline_missed") {
      const d = f.data || {};
      rows.push({
        icon: "✗",
        color: P.red,
        bg: P.redLt,
        border: P.redBd,
        text: columnDeadlineText(d),
        fix: true,
      });
      return;
    }
  });

  // "All requirements met" used to require rows.length === 0, which no tenant
  // with category minimums can ever reach: ec_summary emits a Total EC row plus
  // one row per credit bucket on every single render, so on TUM `rows` is never
  // empty and the student got no completion signal at all — the only one that
  // existed was a ✓ inside the Year-2 Graduation Summary, which a student
  // working on the Year-1 tab never sees.
  //
  // Two conditions, and the second is the important one:
  //
  //   - every rendered row passes. Warnings (amber ⚠ workload or advisory
  //     rows) suppress the claim: "All requirements met" printed above an
  //     "Overloaded: Sem3" line would be the tool contradicting itself.
  //
  //   - AND no blocking finding exists at all. Rendered rows are NOT a safe
  //     basis on their own, because several surfaces deliberately render no
  //     row for a finding that still blocks submission: the columnsOnly page
  //     skips total_ec_* and renders no category rows, and ppd_low/ppd_high
  //     are always skipped in favour of a row driven by the `ppdEc` prop,
  //     which App.jsx supplies only for TU Delft. Keying off rows alone let
  //     the columns page announce "All requirements met" over a 90/120 EC
  //     plan with four unmet category minimums. The validator already knows
  //     the answer — ask it rather than inferring from what got drawn.
  //
  // The blocking check has to guard the empty-rows branch too, not just
  // allPassing. Drawing nothing is the strongest version of the same mistake:
  // a tenant whose config yields no rows at all (no categoryMinimums, no
  // columns, total EC in range) would announce success over a finding that
  // still blocks submission, precisely because nothing was drawn to contradict
  // it. No shipping tenant is configured that way today — this is a latent
  // hole, closed here rather than left for the config that opens it.
  const noBlocking = !findings.some((f) => f.blocking);
  const allPassing = rows.length > 0 && rows.every((r) => r.icon === "✓") && noBlocking;
  if ((rows.length === 0 && noBlocking) || allPassing) {
    rows.push({
      icon: "✓",
      color: P.green,
      bg: P.greenLt,
      border: P.greenBd,
      text: t("All requirements met"),
      fix: false,
    });
  }
  // Appended AFTER the all-met check on purpose: a time clash is a warning,
  // not a requirement, so it must not take the completion signal away.
  rows.push(...timetableClashRows(timetableClashes));

  const hasIssues = rows.some((r) => r.fix);
  // The Columns page has no AI-fix flow for module picking, so the button
  // only ever appears on the final planner.
  const showFixButton = hasIssues && !columnsOnly;

  if (vertical) {
    return (
      <div
        className="plan-checklist plan-checklist-vertical"
        // T.rCard, the same corner the stats box beside it uses — this panel
        // was the only square card in the right rail. index.html's
        // `.plan-checklist` rule sets padding only, so nothing overrides it.
        style={{
          background: P.card,
          border: `1px solid ${P.borderLt}`,
          borderRadius: T.rCard,
          padding: 16,
          fontFamily: bd,
        }}
      >
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            color: P.text3,
            textTransform: "uppercase",
            letterSpacing: 0.8,
            display: "block",
            marginBottom: 12,
          }}
        >
          {t("Plan requirements")}
        </span>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {rows.map((row) => {
            const rowStyle = {
              display: "flex",
              alignItems: "center",
              gap: 6,
              flexWrap: "wrap",
              fontSize: 12,
              fontWeight: 600,
              background: row.bg,
              border: `1px solid ${row.border}`,
              borderRadius: T.rMd,
              padding: "8px 10px",
              color: row.color,
            };
            // Students clicked these rows expecting them to open the column
            // (PostHog: 76 dead clicks, 2026-10). Hover/press overlays live in
            // columns-layout.css as an inset box-shadow over the row's tint.
            if (onSelectColumn && row.columnKey) {
              return (
                <button
                  key={row.key || row.text}
                  type="button"
                  className="plan-checklist-row-btn"
                  aria-current={row.columnKey === selectedColumnKey ? "true" : undefined}
                  onClick={() => onSelectColumn(row.columnKey)}
                  style={{
                    ...rowStyle,
                    width: "100%",
                    textAlign: "left",
                    fontFamily: bd,
                    cursor: "pointer",
                  }}
                >
                  <span style={{ fontSize: 11, lineHeight: 1, alignSelf: "center" }}>{row.icon}</span>
                  <span>{row.text}</span>
                  <span aria-hidden="true" style={{ marginLeft: "auto", fontSize: 14, lineHeight: 1 }}>
                    ›
                  </span>
                </button>
              );
            }
            return (
              <div key={row.key || row.text} style={rowStyle}>
                <span style={{ fontSize: 11, lineHeight: 1, alignSelf: "center" }}>{row.icon}</span>
                <span>{row.text}</span>
                {row.codes?.map((code) =>
                  onFocusCourse ? (
                    <button
                      key={code}
                      type="button"
                      onClick={() => onFocusCourse(code)}
                      style={{
                        all: "unset",
                        cursor: "pointer",
                        fontSize: 11,
                        fontWeight: 700,
                        textDecoration: "underline",
                        color: row.color,
                      }}
                    >
                      {code}
                    </button>
                  ) : (
                    <span key={code} style={{ fontSize: 11, fontWeight: 700 }}>
                      {code}
                    </span>
                  )
                )}
              </div>
            );
          })}
        </div>
        {showFixButton && (
          <button
            type="button"
            onClick={onFixConflicts}
            disabled={loading}
            style={{
              // Secondary brand, not red: the button is the WAY OUT of the
              // problem, not the problem itself. Red stays on the conflict rows
              // above it and on destructive confirms (DESIGN.md → Buttons).
              background: P.card,
              color: P.cyanDk,
              border: `1px solid ${P.cyanDk}`,
              borderRadius: T.rBtn,
              padding: "11px 14px",
              minHeight: 44,
              fontSize: 12,
              fontWeight: 700,
              cursor: loading ? "not-allowed" : "pointer",
              fontFamily: bd,
              opacity: loading ? 0.5 : 1,
              width: "100%",
              marginTop: 14,
            }}
          >
            {loading ? t("Asking AI…") : t("Ask AI to fix this")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className="plan-checklist"
      style={{ background: P.card, borderBottom: `1px solid ${P.borderLt}`, padding: "9px 20px", fontFamily: bd }}
    >
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            color: P.text3,
            textTransform: "uppercase",
            letterSpacing: 0.8,
            flexShrink: 0,
          }}
        >
          {t("Plan requirements")}
        </span>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", flex: 1, alignItems: "center" }}>
          {rows.map((row) => (
            <span
              key={row.key || row.text}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 11,
                fontWeight: 600,
                background: row.bg,
                border: `1px solid ${row.border}`,
                borderRadius: T.rMd,
                padding: "2px 8px",
                color: row.color,
              }}
            >
              <span style={{ fontSize: 10 }}>{row.icon}</span>
              {row.text}
              {row.codes?.map((code) =>
                onFocusCourse ? (
                  <button
                    key={code}
                    type="button"
                    onClick={() => onFocusCourse(code)}
                    style={{ all: "unset", cursor: "pointer", fontWeight: 700, textDecoration: "underline" }}
                  >
                    {code}
                  </button>
                ) : (
                  <span key={code} style={{ fontWeight: 700 }}>
                    {code}
                  </span>
                )
              )}
            </span>
          ))}
        </div>
        {showFixButton && (
          <button
            type="button"
            onClick={onFixConflicts}
            disabled={loading}
            style={{
              // Same secondary-brand treatment as the stacked variant above.
              background: P.card,
              color: P.cyanDk,
              border: `1px solid ${P.cyanDk}`,
              borderRadius: T.rBtn,
              padding: "5px 12px",
              fontSize: 12,
              fontWeight: 700,
              cursor: loading ? "not-allowed" : "pointer",
              fontFamily: bd,
              opacity: loading ? 0.5 : 1,
              flexShrink: 0,
            }}
          >
            {loading ? t("Asking AI…") : t("Ask AI to fix this")}
          </button>
        )}
      </div>
    </div>
  );
});
