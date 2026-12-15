// "Which column of your plan is WiSe 2026/27?" — fixes the one point every
// other term is placed from. Only the legal columns (same calendar slot) are
// offered, so a wrong-season anchor cannot be picked.

import { t } from "../../lib/i18n.js";
import { periodLabelFor } from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { chipStyle } from "./parts.jsx";

// n and offset label each chip the way the plan labels its columns.
export function AnchorPrompt({ term, choices, onPick, current, n, offset }) {
  if (!term) return null;
  return (
    <section
      style={{
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: "18px 20px",
        fontFamily: bd,
      }}
    >
      <h2 style={{ margin: 0, fontFamily: hd, fontSize: 16, fontWeight: 700, color: P.ink, letterSpacing: "-0.01em" }}>
        {t("Which column of your plan is {term}?", { term: term.label })}
      </h2>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 14 }}>
        {choices.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={current === p}
            onClick={() => onPick(p)}
            style={chipStyle(current === p)}
          >
            {periodLabelFor(p, n, offset)}
          </button>
        ))}
      </div>
      <p style={{ margin: "12px 0 0", fontSize: 12, color: P.text2 }}>{t("You can change this later.")}</p>
    </section>
  );
}
