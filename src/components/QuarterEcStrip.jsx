// The per-period EC totals, kept on screen while the student works inside
// Browse (docs/plans/2026-09-22-w12-browse-keeps-grid.md §4). Browse sits
// below the whole period grid, so adding a course means scrolling away from
// the one number that says whether it fits.
//
// It renders `rows` — the output of quarterBands() — and NOTHING ELSE. It does
// not sum EC, does not call bandFor, and does not spell the chip string: a
// strip that computed its own totals would be a sixth implementation of a
// number, rendered a few hundred pixels from the column headers showing the
// other five, and any drift between them would be visible in one screenshot.
// QuarterEcStrip.dom.test.jsx pins that by asserting these labels are
// character-identical to the column pills in the same render.
//
// Deliberately NOT fed through AiSuggestionsContext: that file's own header
// (AiSuggestionsContext.jsx:9-11) excludes `courses` and `plan` because "a
// second path to the same two values is exactly how the two copies drift
// apart". App renders this as a plain sibling of <BrowseElectives> in a scope
// that already holds every argument, so nothing is threaded and no context
// grows a new field.
import { t } from "../lib/i18n.js";
import { ecChipLabel } from "../lib/quarterBands.js";
import { _themeVariant, periodLabelFor } from "../lib/tenantFlags.js";
import { bd, P, T } from "../lib/theme.js";

export function QuarterEcStrip({ rows, n, offset }) {
  if (!rows?.length) return null;
  var mist = _themeVariant === "mist";
  return (
    // A real <ul>, not a div: this IS a list of per-period figures, and a
    // plain div is role `generic`, which carries no accessible name at all —
    // the aria-label below would be dropped silently by every screen reader.
    <ul
      className="quarter-ec-strip"
      // The offset is MEASURED, never a literal: .plan-header is 56px tall
      // signed-out and 99-140px signed-in, and App.jsx's browse-glide effect
      // writes its own measurement of it into --planner-header-h. The 56px
      // fallback is the signed-out height, so an unmeasured first paint sits
      // slightly low rather than underneath the header. +8 matches the gap
      // that same effect leaves when it scrolls the panel into view.
      style={{
        position: "sticky",
        top: "calc(var(--planner-header-h, 56px) + 8px)",
        zIndex: 5,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        // 16 between periods against 6 inside one, so the label and its number
        // read as a pair rather than as a run of alternating words (DESIGN.md
        // -> "Shared rules", 8px base unit).
        gap: 16,
        background: mist ? T.colBg : P.card,
        border: `1px solid ${P.borderLt}`,
        borderRadius: mist ? T.rCol : T.rCard,
        padding: "8px 12px",
        marginBottom: 12,
        // The <ul> is for semantics only — no bullets, no browser indent.
        listStyle: "none",
        marginTop: 0,
      }}
      // Tenant-neutral on purpose: TUM calls a period a semester and TU Delft
      // calls it a quarter, and each period's own label follows in the DOM.
      aria-label={t("EC in your plan")}
    >
      {rows.map((row) => (
        <li key={row.q} style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: P.text3, fontFamily: bd, letterSpacing: -0.2 }}>
            {/* No year tab around the strip, so the year layout names the year. */}
            {periodLabelFor(row.q, n, offset || 0)}
          </span>
          <span
            className="tum-num"
            style={{
              fontSize: 12,
              fontWeight: 700,
              fontFamily: bd,
              color: row.band.warn ? P.warn : row.band.ok ? P.green : P.text3,
            }}
          >
            {ecChipLabel(row.ec, row.band)}
          </span>
        </li>
      ))}
    </ul>
  );
}
