// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { t } from "../lib/i18n.js";
// TU Delft only (2026-10-09): TUM students were sent the TU Delft link by
// mistake and signed up here. The landing asks which programme they are in
// before anything else, and the planner carries a strip for those who already
// got past the landing (the step is restored from storage, so they never see
// it again). Picking TUM leaves for /tum, where ensureMembership
// (api/_lib/auth.js) enrols the same Clerk account on its first request.
import { bd, hd, P, T } from "../lib/theme.js";

// TUM's brand blue. Not in P on these pages: P holds TU Delft's palette here.
var TUM_BLUE = "#0065BD";

function goToTum() {
  window.location.assign("/tum");
}

export function UniversityChoice({ onDelft, delftLabel }) {
  var choiceBtn = {
    display: "block",
    width: "100%",
    boxSizing: "border-box",
    padding: "16px 20px",
    fontSize: 16,
    fontWeight: 700,
    fontFamily: bd,
    color: "#fff",
    border: "none",
    borderRadius: T.rSm,
    cursor: "pointer",
    textAlign: "center",
  };
  return (
    <section
      aria-labelledby="uniChoiceTitle"
      style={{
        background: P.amberLt,
        border: `3px solid ${P.amber}`,
        borderRadius: T.rSm,
        padding: 24,
        textAlign: "center",
      }}
    >
      <h2
        id="uniChoiceTitle"
        style={{ fontSize: 20, fontWeight: 700, color: P.ink, fontFamily: hd, margin: "0 0 6px" }}
      >
        {t("Which programme are you in?")}
      </h2>
      <p style={{ fontSize: 13, color: P.text2, fontFamily: bd, margin: "0 0 16px", lineHeight: 1.6 }}>
        {t("This planner is for TU Delft. TUM students have their own planner.")}
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <button type="button" onClick={onDelft} style={{ ...choiceBtn, background: P.cyanDk }}>
          {t("Aerospace Engineering — TU Delft")}
          <span style={{ display: "block", fontSize: 12, fontWeight: 500, marginTop: 4 }}>{delftLabel}</span>
        </button>
        <button type="button" onClick={goToTum} style={{ ...choiceBtn, background: TUM_BLUE }}>
          {t("Aerospace Engineering — TUM")}
          <span style={{ display: "block", fontSize: 12, fontWeight: 500, marginTop: 4 }}>
            {t("Go to the TUM planner")}
          </span>
        </button>
      </div>
    </section>
  );
}

export function TumRedirectStrip() {
  return (
    <div
      className="app-print-hide"
      style={{
        background: P.amber,
        padding: "10px 20px",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "center",
        gap: "8px 16px",
        textAlign: "center",
      }}
    >
      <span style={{ fontSize: 14, fontWeight: 700, color: P.ink, fontFamily: bd }}>
        {t("TUM student? You are in the TU Delft planner.")}
      </span>
      <button
        type="button"
        onClick={goToTum}
        style={{
          padding: "8px 16px",
          fontSize: 14,
          fontWeight: 700,
          fontFamily: bd,
          color: "#fff",
          background: TUM_BLUE,
          border: "none",
          borderRadius: T.rSm,
          cursor: "pointer",
        }}
      >
        {t("Go to the TUM planner")}
      </button>
    </div>
  );
}
