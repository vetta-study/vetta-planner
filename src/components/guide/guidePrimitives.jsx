// Shared presentational primitives for the student guide.
//
// Extracted from StudentGuide.jsx when TU Delft got its own section set: the
// modal shell, the section rail and the focus management stay in
// StudentGuide.jsx (one shell, one behaviour contract), while the pieces the
// section bodies are written out of live here so a tenant's sections can be
// authored in their own file without importing the component that renders
// them (which would be a cycle).
//
// Moved verbatim — the comments below are the original rationale, not new
// claims about the current code.

import { t } from "../../lib/i18n.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { Pill } from "../ui/Pill.jsx";

export const H = (props) => (
  <h3
    style={{
      fontSize: 15,
      fontWeight: 700,
      color: P.navy,
      fontFamily: hd,
      margin: props.first ? "0 0 10px" : "28px 0 10px",
      letterSpacing: -0.2,
    }}
  >
    {props.children}
  </h3>
);

export const Para = (props) => (
  <p style={{ fontSize: 13.5, lineHeight: 1.75, color: P.text, fontFamily: bd, margin: "0 0 12px" }}>
    {props.children}
  </p>
);

// Emphasises a literal button/label the student will look for on screen.
// Colour note: callouts deliberately do NOT echo the on-screen colour of the
// control they name. P.green (#0D9B6A) on the white card is 3.55:1 at this
// size/weight and fails WCAG AA, and tum.json ships no green branding override
// so applyBranding cannot rescue it. The default (P.cyanDk, which TUM brands to
// navy #003359) reads at every size; the control is identified by its name.
export const UI = (props) => (
  <strong style={{ color: props.color || P.cyanDk, fontWeight: 700, whiteSpace: "nowrap" }}>{props.children}</strong>
);

// Numbered walkthrough step. Deliberately no filled badge — a plain bold
// numeral keeps the same flat, quiet register as the rest of the guide (Li,
// LegendRow, RuleRow all read as text-on-white, never a coloured block).
// className="tum-num" gives it tabular-nums the same way the section-rail
// numbers get it; under the mist variant (the only variant this guide ever
// renders in) that resolves to the same font as `bd`, so the inline
// fontFamily below and the class never disagree.
export const Step = (props) => (
  <div style={{ display: "flex", gap: 14, marginBottom: 18, alignItems: "flex-start" }}>
    <div
      className="tum-num"
      style={{ flexShrink: 0, width: 18, fontSize: 13.5, fontWeight: 700, color: P.cyanDk, fontFamily: bd }}
    >
      {props.n}
    </div>
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 13.5, fontWeight: 700, color: P.navy, fontFamily: hd, marginBottom: 4 }}>
        {props.title}
      </div>
      <div style={{ fontSize: 13, lineHeight: 1.7, color: P.text2, fontFamily: bd }}>{props.children}</div>
    </div>
  </div>
);

// Compact bullet list for the schematic section style: short headings + short
// lines, no multi-sentence paragraphs. Plain <ul>/<li> — this is always a
// flat leaf list (never nested), so semantic HTML needs no extra component
// per item beyond typography.
export const Bullets = (props) => <ul style={{ margin: "0 0 12px", padding: "0 0 0 18px" }}>{props.children}</ul>;

export const Li = (props) => (
  <li style={{ fontSize: 13.5, lineHeight: 1.6, color: P.text, fontFamily: bd, marginBottom: 5 }}>{props.children}</li>
);

// One legend line: the real Pill, then what it means, then its EC bound.
// `bound` is optional — TU Delft's pills carry no per-pill EC range, so the
// trailing cell is simply omitted rather than rendered as an empty column.
export const LegendRow = (props) => (
  <div
    style={{
      display: "flex",
      alignItems: "center",
      gap: 12,
      padding: "9px 0",
      borderBottom: `1px solid ${P.borderLt}`,
      flexWrap: "wrap",
    }}
  >
    <div style={{ flex: "0 0 auto" }}>
      <Pill bg={props.color} variant={props.variant}>
        {props.label}
      </Pill>
    </div>
    <div style={{ flex: "1 1 140px", fontSize: 12.5, lineHeight: 1.6, color: P.text2, fontFamily: bd, minWidth: 0 }}>
      {props.children}
    </div>
    {props.bound ? (
      <div
        className="tum-num"
        style={{ flex: "0 0 auto", fontSize: 12, fontWeight: 700, color: P.navy, fontFamily: bd, whiteSpace: "nowrap" }}
      >
        {t("{bound} EC", { bound: props.bound })}
      </div>
    ) : null}
  </div>
);

// Blocking-vs-advisory rule line.
export const RuleRow = (props) => (
  <div style={{ display: "flex", gap: 10, padding: "9px 0", borderBottom: `1px solid ${P.borderLt}` }}>
    <span
      style={{
        flexShrink: 0,
        fontSize: 9,
        fontWeight: 800,
        letterSpacing: 0.6,
        textTransform: "uppercase",
        fontFamily: bd,
        color: props.blocking ? P.red : P.warn,
        background: props.blocking ? P.redLt : P.warnLt,
        border: `1px solid ${props.blocking ? P.redBd : P.warnBd}`,
        borderRadius: T.rSm,
        padding: "3px 7px",
        height: 20,
        lineHeight: "14px",
        alignSelf: "flex-start",
      }}
    >
      {props.blocking ? t("Must fix") : t("Advisory")}
    </span>
    <span style={{ fontSize: 13, lineHeight: 1.7, color: P.text, fontFamily: bd }}>{props.children}</span>
  </div>
);
