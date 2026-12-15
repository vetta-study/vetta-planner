// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Year-2 Q1 elective selector (TU Delft + TUM only). Extracted from App.jsx
// so it can be lazy-loaded — only Year-2 planner views ever mount it.
//
// Chrome is deliberately the Year-1 period column verbatim (App.jsx, the
// yv===1 grid) and the block inside is PlanCard's card vocabulary — chip,
// hd title, bd meta line, stripe on the flat variants only. Year 2 is one
// tab away from Year 1; it must not look like a different product.

import { Y2Q1_OPTIONS } from "../data/index.js";
import { t } from "../lib/i18n.js";
import { _isTUM, _themeVariant, qN } from "../lib/tenantFlags.js";
import { bd, hd, P, T } from "../lib/theme.js";
import { Pill } from "./ui/Pill.jsx";

export function Y2Q1Selector(props) {
  var selected = props.selected || "internship";
  var opt = Y2Q1_OPTIONS.find((o) => o.key === selected) || Y2Q1_OPTIONS[0];
  var mist = _themeVariant === "mist";
  return (
    <div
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
        <span style={{ fontSize: 16, fontWeight: 800, color: P.navy, fontFamily: bd, letterSpacing: -0.3 }}>
          {_isTUM ? t("Sem {n}", { n: 3 }) : "Q1"}
        </span>
        <span style={{ fontSize: 11, color: P.text3, fontFamily: bd }}>{qN[0]}</span>
        <div
          style={{
            background: mist ? P.card : P.bg,
            border: mist ? "none" : "1px solid transparent",
            borderRadius: mist ? T.rPill : T.rSm,
            padding: "3px 10px",
          }}
        >
          <span className="tum-num" style={{ fontSize: 12, fontWeight: 700, fontFamily: bd, color: P.green }}>
            {`✓ ${t("{ec} EC", { ec: "15.0" })}`}
          </span>
        </div>
      </div>
      {/* Segmented picker, same shape as the Year tabs in the toolbar above:
          one surface, navy fill on the active segment, no icons. */}
      <div
        style={{
          display: "flex",
          gap: 3,
          marginBottom: 8,
          background: mist ? P.card : P.bg,
          padding: 3,
          borderRadius: mist ? T.rPill : T.rSm,
          border: mist ? "none" : `1px solid ${P.borderLt}`,
        }}
      >
        {Y2Q1_OPTIONS.map((o) => {
          var active = selected === o.key;
          return (
            <button
              type="button"
              key={o.key}
              onClick={() => {
                props.onChange(o.key);
              }}
              style={{
                flex: 1,
                padding: "6px 6px",
                borderRadius: mist ? T.rPill : T.rSm,
                border: "none",
                cursor: "pointer",
                fontFamily: bd,
                fontSize: 10,
                fontWeight: 700,
                lineHeight: 1.3,
                textAlign: "center",
                background: active ? P.navy : "transparent",
                color: active ? "#fff" : P.text2,
                transition: "all 0.15s",
              }}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      <div style={{ flex: 1 }}>
        <div
          style={{
            background: P.card,
            border: `1px solid ${mist ? P.border : P.borderLt}`,
            borderRadius: T.rCard,
            padding: mist ? "10px 12px" : "9px 11px",
            position: "relative",
            overflow: "hidden",
          }}
        >
          {!mist && (
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                bottom: 0,
                width: 3,
                background: P.cyanDk,
                borderRadius: `${T.rCard} 0 0 ${T.rCard}`,
              }}
            />
          )}
          <div style={{ marginLeft: mist ? 0 : 6 }}>
            <Pill bg={P.cyanDk}>{t("Q1 block")}</Pill>
            <div
              style={{ fontSize: 13, fontWeight: 600, color: P.ink, marginTop: 4, lineHeight: 1.45, fontFamily: hd }}
            >
              {opt.label}
            </div>
            <div style={{ fontSize: 11, color: P.text2, marginTop: 3, fontFamily: bd }}>
              <span className="tum-num">{t("{ec} EC", { ec: "15.0" })}</span>
              {` · ${_isTUM ? t("Sem {n}", { n: 3 }) : "Q1"}`}
            </div>
            <div style={{ fontSize: 11, color: P.text2, marginTop: 5, fontFamily: bd, lineHeight: 1.6 }}>
              {opt.desc}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
