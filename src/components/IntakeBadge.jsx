// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// The student's declared start term, shown permanently on the planner.
//
// WHY IT IS ALWAYS ON SCREEN. Every column label in this planner is relative to
// the answer behind this badge: a February starter's "Period 1" is a different
// month than a September starter's, and nothing else on the page says which one
// the student is looking at. Without this, the only feedback for a mis-clicked
// intake is that the whole plan looks subtly wrong months later. It is a label
// with a way out, not a setting page.
//
// Shown for BOTH answers, September included. Rendering it only for February
// students (which is what the Plan B overlay used to do) means the students
// most likely to have answered wrong — the February ones who clicked September
// by reflex — are exactly the ones shown nothing.
//
// Gated on the tenant flag alone. A tenant without featureFlags.intakeChoice
// has one intake by definition, so the badge would be noise.
//
// No network and no state of its own: src/hooks/useIntake.js owns the fetch and
// the POST, and the parent owns whether the change dialog is open.
//
// Style per DESIGN.md: border-radius 0, 1px solid lines, no shadows, the 8px
// spacing base. Colours come from src/lib/theme.js's P, which applyBranding()
// swaps to the tenant palette at runtime.

import { t } from "../lib/i18n.js";
import { bd, P, T } from "../lib/theme.js";

export function IntakeBadge({ enabled, intake, onChange }) {
  if (!enabled) return null;
  const isSpring = intake === "spring";

  return (
    <div
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 12px",
        background: P.card,
        border: `1px solid ${P.border}`,
        borderRadius: T.rSm,
        fontFamily: bd,
        // Phone width (390px): sits on its own line rather than squeezing the
        // year tabs below a usable tap target.
        flex: "0 0 auto",
      }}
    >
      <span style={{ fontSize: 11, fontWeight: 700, color: P.text3, whiteSpace: "nowrap" }}>{t("You started")}</span>
      {/* The month, not the word "autumn"/"spring" — the seasons are inverted
          in half the world and mean nothing to an exchange student, whereas
          the month is what is printed on their enrolment letter. */}
      <span style={{ fontSize: 13, fontWeight: 700, color: P.ink, whiteSpace: "nowrap" }}>
        {isSpring ? t("February") : t("September")}
      </span>
      {onChange && (
        <button
          type="button"
          onClick={onChange}
          // Named for the thing it changes. A bare "Change" next to "Change
          // structure" in the same toolbar is two different buttons reading
          // identically.
          aria-label={t("Change your start term")}
          style={{
            padding: "4px 10px",
            background: "transparent",
            border: `1px solid ${P.cyan}`,
            borderRadius: T.rSm,
            color: P.cyanDk,
            fontSize: 11,
            fontWeight: 700,
            fontFamily: "inherit",
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          {t("Change")}
        </button>
      )}
    </div>
  );
}
