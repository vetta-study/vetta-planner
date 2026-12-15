// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// First-run intake picker — the one question that decides what the student's
// column 1 means. A September starter's column 1 is the autumn term; a February
// starter's column 1 is the spring term, and every course in the catalogue has
// to be re-anchored to it (see
// docs/superpowers/specs/2026-09-08-intake-autumn-spring-design.md §7.1).
//
// Two jobs, one dialog:
//   1. FIRST RUN — shown when the tenant has featureFlags.intakeChoice on
//      (`enabled`) and this student has never been asked
//      (`intakeSetAt == null`). Blocking, no way to dismiss it.
//   2. CHANGING IT LATER — the parent passes `open` to force the same dialog
//      back up from src/components/IntakeBadge.jsx, and passes `onCancel`,
//      which is what adds the escape route. Asking the identical question the
//      identical way is the point: a second, different "settings" surface for
//      one boolean is how the two get to disagree.
//
// `intakeSetAt` is what tells the two apart, and `intake` cannot: the column
// defaults to 'autumn' so the migration is a no-op for existing rows, which
// makes "chose September" and "never asked" indistinguishable. That same
// nullable timestamp is therefore also what switches the copy below from
// first-run wording to change wording.
//
// No network of its own — src/hooks/useIntake.js owns the fetch and the POST.
// This component asks the question and reports the answer upward, which is what
// makes it trivially testable and impossible to double-submit from.
//
// Style follows DESIGN.md (TUM Corporate Design): border-radius 0 everywhere,
// no shadows, 1px solid lines instead of elevation, the 8px spacing base, and
// type from the documented scale. Colour tokens come from src/lib/theme.js's P,
// which applyBranding() swaps to the tenant palette at runtime.

import { t } from "../lib/i18n.js";
import { bd, P, T } from "../lib/theme.js";

// Both options are the same size, weight and padding — this is not a
// primary/secondary pair. Neither answer is the recommended one, and making
// September look like the default would bias every February student toward the
// wrong answer, which silently mis-places every course in their plan.
const OPTION = {
  fontSize: 13,
  fontWeight: 700,
  fontFamily: "inherit",
  padding: "10px 20px",
  borderRadius: T.rSm,
  border: `1px solid ${P.cyan}`,
  background: "transparent",
  color: P.text,
  cursor: "pointer",
  // Phone width (390px): the two options wrap onto their own lines rather than
  // shrinking below a comfortable tap target.
  flex: "1 1 160px",
};

export function IntakePicker({ enabled, intakeSetAt, onChoose, open, current, onCancel }) {
  if (!enabled) return null;
  // Already answered AND not explicitly reopened -> nothing to ask.
  if (intakeSetAt != null && !open) return null;

  return (
    // The overlay is the blocking part. On first run there is deliberately no
    // dismiss affordance — a plan built against the wrong column numbering is
    // worse than a plan not yet started. When reopened to CHANGE the answer
    // there is a plan already, so the student must be able to back out of a
    // dialog they opened by mistake; that is what onCancel adds.
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(11,31,51,0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        zIndex: 1000,
      }}
    >
      <section
        aria-labelledby="intake-picker-title"
        style={{
          width: "100%",
          maxWidth: 480,
          background: P.card,
          border: `1px solid ${P.border}`,
          borderRadius: T.rSm,
          padding: 24,
          fontFamily: bd,
        }}
      >
        <h2
          id="intake-picker-title"
          style={{
            fontSize: 20,
            fontWeight: 700,
            letterSpacing: "-0.01em",
            lineHeight: 1.1,
            color: P.ink,
            margin: "0 0 8px",
          }}
        >
          {t("When did you start this programme?")}
        </h2>
        <p style={{ fontSize: 13, lineHeight: 1.6, color: P.text2, margin: "0 0 20px" }}>
          {/* Two different promises, because two different things are true.
              On first run there is nothing to lose. On a change there IS a
              plan, and courses will move — saying so before the click is the
              difference between a feature and a surprise. */}
          {intakeSetAt != null
            ? t(
                "This sets which term your first column is. Courses that your new start term makes impossible will be moved."
              )
            : t("This sets which term your first column is. You can change it later.")}
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {[
            { value: "autumn", label: t("September intake") },
            { value: "spring", label: t("February intake") },
          ].map((opt) => {
            const isCurrent = current === opt.value;
            return (
              <button
                type="button"
                key={opt.value}
                onClick={() => onChoose?.(opt.value)}
                // aria-pressed, not a disabled button: re-confirming the answer
                // you already have must stay clickable. The server treats it as
                // a no-op, and a dialog whose only lit option cannot be clicked
                // reads as broken.
                aria-pressed={isCurrent}
                style={isCurrent ? { ...OPTION, background: P.cyanLt, color: P.cyanDk } : OPTION}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            style={{
              marginTop: 16,
              padding: "8px 0",
              background: "none",
              border: "none",
              color: P.text3,
              fontSize: 12,
              fontWeight: 700,
              fontFamily: "inherit",
              cursor: "pointer",
            }}
          >
            {t("Cancel")}
          </button>
        )}
      </section>
    </div>
  );
}
