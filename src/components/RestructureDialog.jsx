// "Change structure" dialog — docs/archive/multi-semester-structure-plan.md §6,
// task 10 in the Lane B breakdown. Pure preview surface: it computes and
// shows the fold (via the `previewMoves`/`buildPlan`/`runValidation`
// functions App.jsx passes in — those own the actual fold math and stay the
// single source of truth both here and in the confirm handler), but NOTHING
// is applied to the real plan until the student clicks Confirm, which calls
// `onConfirm(m)` — App.jsx's confirmRestructure() owns the actual atomic
// apply (snapshot -> apply -> commitPlanChange -> revert-on-reject).
// DESIGN.md-conform: radius 0, flat color blocks.

import { useMemo, useState } from "react";
import { t } from "../lib/i18n.js";
import { labelForPeriod } from "../lib/tenantFlags.js";
import { bd, hd, P, T, Z } from "../lib/theme.js";
import { dvh } from "../lib/viewportUnits.js";

var WARNING_TYPES = ["workload_overload", "workload_underload", "placement_out_of_range"];

function countWarnings(validation) {
  if (!validation) return { prereq: 0, workload: 0 };
  var findings = validation.findings || [];
  var prereq = findings.filter((f) => f.type.indexOf("prerequisite") === 0).length;
  var workload = findings.filter((f) => WARNING_TYPES.indexOf(f.type) >= 0).length;
  return { prereq, workload };
}

export function RestructureDialog({
  n,
  config,
  rules,
  completedCredits,
  completedCodes,
  planA,
  planB,
  splitCourseCodes,
  previewMoves,
  buildPlan,
  runValidation,
  offset = 0,
  onConfirm,
  onClose,
}) {
  var customMin = config?.customMin || config?.baseCount || 4;
  var customMax = config?.customMax || 12;
  var [target, setTarget] = useState(n);

  function clamp(v) {
    var num = Number(v);
    if (!Number.isInteger(num)) return n;
    return Math.min(customMax, Math.max(customMin, num));
  }

  var preview = useMemo(() => {
    var movesA = previewMoves(planA, target, splitCourseCodes, offset);
    var movesB = planB ? previewMoves(planB, target, splitCourseCodes, offset) : [];
    var nextPlanA = buildPlan(planA, movesA);
    var nextPlanB = planB ? buildPlan(planB, movesB) : planB;
    // The preview is validated at the TARGET structure (`target`, the new
    // period count being previewed), not the plan's current `n` — nextPlanA/B
    // are already folded to `target`, so validating at the old `n` would
    // wrongly gate/ungate findings on the structure being left behind.
    var validationA = runValidation(nextPlanA, rules, completedCredits, completedCodes, target, offset);
    var validationB = planB ? runValidation(nextPlanB, rules, completedCredits, completedCodes, target, offset) : null;
    return {
      movesA,
      movesB,
      anyMoved: movesA.concat(movesB).some((m) => m.moved),
      warningsA: countWarnings(validationA),
      warningsB: countWarnings(validationB),
    };
  }, [
    target,
    planA,
    planB,
    splitCourseCodes,
    offset,
    previewMoves,
    buildPlan,
    runValidation,
    rules,
    completedCredits,
    completedCodes,
  ]);

  var growing = target >= n;
  var warningsA = preview.warningsA.prereq + preview.warningsA.workload;
  var warningsB = preview.warningsB.prereq + preview.warningsB.workload;
  var moveRows = preview.movesA
    .filter((m) => m.moved)
    .map((m) => ({ ...m, variant: "A" }))
    .concat(preview.movesB.filter((m) => m.moved).map((m) => ({ ...m, variant: "B" })));

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-backdrop-to-dismiss
    // biome-ignore lint/a11y/useKeyWithClickEvents: click-backdrop-to-dismiss
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: "rgba(12,35,64,0.55)",
        zIndex: Z.modal,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
      onClick={onClose}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: onClick here only stops the backdrop click from propagating (Escape-to-close is handled by App's global keydown listener) */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("Change structure")}
        style={{
          background: "#fff",
          borderRadius: T.rSm,
          border: `1.5px solid ${P.navy}`,
          padding: 24,
          maxWidth: 520,
          width: "100%",
          maxHeight: dvh(85),
          overflowY: "auto",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 style={{ fontFamily: hd, fontSize: 17, fontWeight: 700, color: P.navy, margin: "0 0 4px" }}>
          {t("Change structure")}
        </h3>
        <p style={{ fontFamily: bd, fontSize: 12, color: P.text2, margin: "0 0 16px", lineHeight: 1.6 }}>
          {t(
            "Semester count is fixed at plan creation. This is the guarded way to change it. Nothing moves until you confirm."
          )}
        </p>

        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
          <span style={{ fontFamily: bd, fontSize: 12, fontWeight: 700, color: P.text2 }}>
            {t("{n} semesters", { n: n })}
          </span>
          <span aria-hidden="true">→</span>
          <button
            type="button"
            aria-label={t("Fewer semesters")}
            disabled={target <= customMin}
            onClick={() => setTarget((v) => clamp(v - 1))}
            style={{
              width: 32,
              height: 32,
              border: `1.5px solid ${P.border}`,
              background: "#fff",
              fontSize: 16,
              fontWeight: 700,
              cursor: target <= customMin ? "not-allowed" : "pointer",
              opacity: target <= customMin ? 0.4 : 1,
            }}
          >
            −
          </button>
          <input
            type="number"
            inputMode="numeric"
            min={customMin}
            max={customMax}
            value={target}
            aria-label={t("New semester count")}
            onChange={(e) => setTarget(clamp(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setTarget((v) => clamp(v + 1));
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setTarget((v) => clamp(v - 1));
              }
            }}
            style={{
              width: 48,
              height: 32,
              textAlign: "center",
              border: `1.5px solid ${P.border}`,
              fontFamily: bd,
              fontSize: 13,
              fontWeight: 700,
            }}
          />
          <button
            type="button"
            aria-label={t("More semesters")}
            disabled={target >= customMax}
            onClick={() => setTarget((v) => clamp(v + 1))}
            style={{
              width: 32,
              height: 32,
              border: `1.5px solid ${P.border}`,
              background: "#fff",
              fontSize: 16,
              fontWeight: 700,
              cursor: target >= customMax ? "not-allowed" : "pointer",
              opacity: target >= customMax ? 0.4 : 1,
            }}
          >
            +
          </button>
        </div>

        {/* "Growing changes nothing" stopped being true when the thesis
            became pinned to the last semester (planStructure.js's
            lastAllowedPeriod): growing 8 -> 12 carries it from Sem 7 to
            Sem 11. The reassurance is only shown when the preview really is
            empty — otherwise the move list is, and the confirm handler was
            already moving courses this text promised it would not. */}
        {growing && moveRows.length === 0 ? (
          <div style={{ fontSize: 12, color: P.text2, fontFamily: bd, marginBottom: 16 }}>
            {t("Growing: no placements change, every course simply has more room.")}
          </div>
        ) : (
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: P.navy, fontFamily: bd, marginBottom: 6 }}>
              {/* Two keys, not an {n} plural: i18n.js does a plain {param}
                  replace with no ICU pluralization (src/lib/i18n.js:94), so a
                  single-course shrink rendered "1 courses will move". */}
              {moveRows.length === 1
                ? t("1 course will move")
                : moveRows.length > 0
                  ? t("{n} courses will move", { n: moveRows.length })
                  : t("No courses need to move")}
            </div>
            {moveRows.length > 0 && (
              <div style={{ border: `1px solid ${P.borderLt}`, maxHeight: 220, overflowY: "auto" }}>
                {moveRows.map((m) => (
                  <div
                    key={`${m.variant}-${m.code}`}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "6px 10px",
                      borderBottom: `1px solid ${P.borderLt}`,
                      fontSize: 11,
                      fontFamily: bd,
                    }}
                  >
                    <span>
                      {m.variant === "B" ? "B · " : ""}
                      {m.name || m.code}
                      {m.unsplit ? ` (${t("un-split")})` : ""}
                    </span>
                    <span style={{ color: P.text2, flexShrink: 0 }}>
                      {labelForPeriod(m.from, n)} → {labelForPeriod(m.to, target)}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {/* Shrink-only advice: growing can now produce a move list too
                (the pinned thesis), and telling someone to check the order
                "after shrinking" while they lengthen the plan is nonsense. */}
            {!growing && (
              <div style={{ fontSize: 11, color: P.warn, fontFamily: bd, marginTop: 8 }}>
                {t("Check order warnings after shrinking.")}
              </div>
            )}
          </div>
        )}

        <div style={{ fontSize: 11, color: P.text2, fontFamily: bd, marginBottom: 16 }}>
          {/* Same no-ICU-plurals rule as the move count above. */}
          {warningsA === 1
            ? t("After this change: 1 plan warning")
            : t("After this change: {a} plan warnings", { a: warningsA })}
          {planB ? ` · ${warningsB === 1 ? t("Plan B: 1 warning") : t("Plan B: {b} warnings", { b: warningsB })}` : ""}
        </div>

        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              flex: 1,
              padding: "11px 0",
              border: `1.5px solid ${P.border}`,
              background: "transparent",
              color: P.text2,
              fontSize: 13,
              fontFamily: bd,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            onClick={() => onConfirm(target)}
            style={{
              flex: 1,
              padding: "11px 0",
              border: "none",
              background: P.navy,
              color: "#fff",
              fontSize: 13,
              fontFamily: bd,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {t("Confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
