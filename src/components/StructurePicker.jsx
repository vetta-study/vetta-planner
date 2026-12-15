// Multi-semester plan structure picker — docs/archive/multi-semester-structure-plan.md
// §5/§8, task 8 in the Lane B breakdown. Shown ONLY by App.jsx's own gate
// (flag on, tenant has a rulesConfig.planStructure block, the plan is still
// empty — no student-placed course — and no structureMode chosen yet); this
// component itself does no gating, it just renders the picker UI once asked
// to. DESIGN.md-conform: radius 0 everywhere, flat color blocks, no shadows —
// this is new UI with no pre-existing rounded-card precedent to preserve.

import { useState } from "react";
import { t } from "../lib/i18n.js";
import { perPeriodTarget } from "../lib/planStructure.js";
import { bd, hd, P, T } from "../lib/theme.js";

var MODE_META = {
  fullTime: {
    label: () => t("Full-time"),
    desc: () => t("Standard pace: finish in the shortest time."),
    countOf: (config) => config.baseCount,
  },
  partTime: {
    label: () => t("Part-time"),
    desc: () => t("Stretch your studies across more semesters at a lighter pace."),
    countOf: (config) => config.partTimeCount,
  },
  custom: {
    label: () => t("Custom"),
    desc: () => t("Choose exactly how many semesters fit your schedule."),
    countOf: (config) => config.baseCount,
  },
};

function ModeCard({ mode, count, rules, selected, onSelect, children }) {
  var meta = MODE_META[mode] || MODE_META.fullTime;
  var target = Math.round(perPeriodTarget(rules, count || 1));
  return (
    // biome-ignore lint/a11y/useSemanticElements: card is a compound control (may contain a nested stepper), not a plain button
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      style={{
        flex: "1 1 200px",
        minWidth: 200,
        background: selected ? P.navy : "#fff",
        color: selected ? "#fff" : P.ink,
        border: `1.5px solid ${selected ? P.navy : P.border}`,
        borderRadius: T.rSm,
        padding: "18px 16px",
        cursor: "pointer",
        textAlign: "left",
        fontFamily: bd,
      }}
    >
      <div style={{ fontSize: 15, fontWeight: 700, fontFamily: hd, marginBottom: 4 }}>{meta.label()}</div>
      <div
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: selected ? "rgba(255,255,255,.85)" : P.text2,
          marginBottom: 8,
        }}
      >
        {t("{n} semesters · ≈{ec} EC/Semester", { n: count, ec: target })}
      </div>
      <div style={{ fontSize: 12, color: selected ? "rgba(255,255,255,.75)" : P.text3, lineHeight: 1.5 }}>
        {meta.desc()}
      </div>
      {children}
    </div>
  );
}

export function StructurePicker({ config, rules, loading, onChoose }) {
  var customMin = config?.customMin || 4;
  var customMax = config?.customMax || 12;
  var [customCount, setCustomCount] = useState(config?.baseCount || 4);
  var [selectedMode, setSelectedMode] = useState(null);

  if (loading) {
    return (
      <div
        role="status"
        style={{
          border: `1px solid ${P.borderLt}`,
          borderRadius: T.rSm,
          padding: 18,
          marginBottom: 16,
          background: P.bg,
        }}
        aria-busy="true"
        aria-label={t("Loading plan structure options")}
      >
        <div style={{ height: 14, width: 180, background: P.borderLt, marginBottom: 12 }} />
        <div style={{ display: "flex", gap: 12 }}>
          {[0, 1, 2].map((i) => (
            <div key={i} style={{ flex: 1, height: 110, background: P.borderLt }} />
          ))}
        </div>
      </div>
    );
  }

  // Absent/empty config never reaches this component (App.jsx's gate already
  // hides the picker), but stay defensive rather than crash on a bad prop.
  var modes = (config?.modes?.length && config.modes) || ["fullTime"];

  function clampCustom(v) {
    var n = Number(v);
    if (!Number.isInteger(n)) return customMin;
    return Math.min(customMax, Math.max(customMin, n));
  }

  // Selecting a card only highlights it — committing is a separate step
  // (the Continue button below) so the custom stepper stays adjustable after
  // the "Custom" card is picked. Committing on click would hide this whole
  // component immediately (App.jsx's gate is `!structureMode`), taking the
  // stepper away before the student could touch it.
  function select(mode) {
    setSelectedMode(mode);
  }

  function confirm() {
    if (!selectedMode) return;
    var count = selectedMode === "custom" ? clampCustom(customCount) : MODE_META[selectedMode].countOf(config);
    onChoose(selectedMode, count);
  }

  return (
    <div
      style={{
        border: `1.5px solid ${P.navy}`,
        borderRadius: T.rSm,
        padding: 20,
        marginBottom: 16,
        background: "#fff",
      }}
    >
      <div style={{ fontSize: 16, fontWeight: 700, color: P.navy, fontFamily: hd, marginBottom: 4 }}>
        {t("Choose your plan structure")}
      </div>
      <p style={{ fontSize: 12, color: P.text2, fontFamily: bd, margin: "0 0 14px", lineHeight: 1.6 }}>
        {t("This sets how many semesters your plan spans. You can change it later.")}
      </p>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        {modes.indexOf("fullTime") >= 0 && (
          <ModeCard
            mode="fullTime"
            count={config.baseCount}
            rules={rules}
            selected={selectedMode === "fullTime"}
            onSelect={() => select("fullTime")}
          />
        )}
        {modes.indexOf("partTime") >= 0 && (
          <ModeCard
            mode="partTime"
            count={config.partTimeCount}
            rules={rules}
            selected={selectedMode === "partTime"}
            onSelect={() => select("partTime")}
          />
        )}
        {modes.indexOf("custom") >= 0 && (
          <ModeCard
            mode="custom"
            count={customCount}
            rules={rules}
            selected={selectedMode === "custom"}
            onSelect={() => select("custom")}
          >
            {/* biome-ignore lint/a11y/noStaticElementInteractions: stops the card's own onClick from firing when operating the stepper */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: stops the card's own onClick from firing when operating the stepper */}
            <div
              style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8 }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                aria-label={t("Fewer semesters")}
                disabled={customCount <= customMin}
                onClick={() => setCustomCount((v) => clampCustom(v - 1))}
                style={{
                  width: 32,
                  height: 32,
                  minWidth: 32,
                  border: `1.5px solid ${selectedMode === "custom" ? "#fff" : P.border}`,
                  background: "transparent",
                  color: "inherit",
                  fontSize: 16,
                  fontWeight: 700,
                  cursor: customCount <= customMin ? "not-allowed" : "pointer",
                  opacity: customCount <= customMin ? 0.4 : 1,
                }}
              >
                −
              </button>
              <input
                type="number"
                inputMode="numeric"
                min={customMin}
                max={customMax}
                value={customCount}
                aria-label={t("Number of semesters")}
                onChange={(e) => setCustomCount(clampCustom(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setCustomCount((v) => clampCustom(v + 1));
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setCustomCount((v) => clampCustom(v - 1));
                  }
                }}
                style={{
                  width: 44,
                  height: 32,
                  textAlign: "center",
                  border: `1.5px solid ${selectedMode === "custom" ? "#fff" : P.border}`,
                  background: selectedMode === "custom" ? "transparent" : "#fff",
                  color: "inherit",
                  fontFamily: bd,
                  fontSize: 13,
                  fontWeight: 700,
                }}
              />
              <button
                type="button"
                aria-label={t("More semesters")}
                disabled={customCount >= customMax}
                onClick={() => setCustomCount((v) => clampCustom(v + 1))}
                style={{
                  width: 32,
                  height: 32,
                  minWidth: 32,
                  border: `1.5px solid ${selectedMode === "custom" ? "#fff" : P.border}`,
                  background: "transparent",
                  color: "inherit",
                  fontSize: 16,
                  fontWeight: 700,
                  cursor: customCount >= customMax ? "not-allowed" : "pointer",
                  opacity: customCount >= customMax ? 0.4 : 1,
                }}
              >
                +
              </button>
            </div>
          </ModeCard>
        )}
      </div>
      <button
        type="button"
        disabled={!selectedMode}
        onClick={confirm}
        style={{
          marginTop: 16,
          padding: "11px 24px",
          border: "none",
          borderRadius: T.rSm,
          background: selectedMode ? P.navy : P.borderLt,
          color: selectedMode ? "#fff" : P.text3,
          fontSize: 13,
          fontWeight: 700,
          fontFamily: bd,
          cursor: selectedMode ? "pointer" : "not-allowed",
        }}
      >
        {t("Continue")}
      </button>
    </div>
  );
}
