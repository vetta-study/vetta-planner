// Phone-only progress bar pinned to the bottom of the planner (DESIGN.md →
// "Phone": the validation rail becomes a bottom sheet).
//
// Under 1024px the rail stacks below the grid AND the whole Browse list, so on
// a phone the EC total and the requirement checklist sat a few thousand pixels
// down — effectively unreachable while adding courses. This bar keeps the one
// number on screen and opens the same checklist in a bottom sheet.
//
// It renders the figure App already computes for the rail's Total-EC tile and
// nothing else; it never sums EC itself (same rule as QuarterEcStrip).
// Visibility is pure CSS (.show-mobile, index.html) — no JS breakpoint, so it
// can never disagree with the stacked layout it compensates for.
import { t } from "../lib/i18n.js";
import { bd, P, T } from "../lib/theme.js";

export function PhoneProgressBar({ ec, target, onOpen }) {
  const value = `${ec.toFixed(1)} / ${target}`;
  const pct = target > 0 ? Math.max(0, Math.min(100, (ec / target) * 100)) : 0;
  return (
    // Position and safe-area padding: .phone-progress in index.html.
    <div
      className="show-mobile phone-progress"
      data-testid="phone-progress"
      style={{ background: P.card, borderTop: `1px solid ${P.border}` }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 6, fontFamily: bd }}>
            <span className="tum-num" style={{ fontSize: 18, fontWeight: 700, color: P.ink, lineHeight: 1.1 }}>
              {value}
            </span>
            <span style={{ fontSize: 12, fontWeight: 600, color: P.text2 }}>{t("Total EC")}</span>
          </div>
          <div
            aria-hidden="true"
            style={{ height: 4, marginTop: 6, background: T.tabTrack, borderRadius: T.rPill, overflow: "hidden" }}
          >
            <div style={{ width: `${pct}%`, height: "100%", background: P.brandFill, borderRadius: T.rPill }} />
          </div>
        </div>
        <button
          type="button"
          onClick={onOpen}
          aria-haspopup="dialog"
          aria-label={t("Requirements, Total EC {value}", { value })}
          style={{
            minHeight: 44,
            padding: "0 16px",
            flexShrink: 0,
            border: "none",
            borderRadius: T.rBtn,
            background: P.brandFill,
            color: "#fff",
            fontFamily: bd,
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {t("Requirements")}
        </button>
      </div>
    </div>
  );
}
