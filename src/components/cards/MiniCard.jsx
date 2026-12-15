import { pillBg, pillLabel, pillVariant, TUM_CATEGORY_LABELS } from "../../lib/courseHelpers.js";
import { t } from "../../lib/i18n.js";
import { periodUnit } from "../../lib/tenantFlags.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { Pill } from "../ui/Pill.jsx";

export var MiniCard = (props) => {
  var c = props.entry.course,
    multi = c.span > 1;
  return (
    <div
      style={{
        background: P.card,
        border: `1px solid ${P.borderLt}`,
        borderRadius: T.rSm,
        padding: "6px 8px",
        marginBottom: 4,
        borderLeft: `3px solid ${props.accent}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
        {c.category === "mastermodule" && (
          <Pill bg={pillBg(c, true, props.entry.compulsory)} variant={pillVariant(c, true, props.entry.compulsory)}>
            {TUM_CATEGORY_LABELS.mastermodule || t("Master Module")}
          </Pill>
        )}
        <Pill bg={pillBg(c, true, props.entry.compulsory)} variant={pillVariant(c, true, props.entry.compulsory)}>
          {pillLabel(c, true, props.entry.compulsory)}
        </Pill>
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, color: P.ink, marginTop: 3, lineHeight: 1.3, fontFamily: hd }}>
        {c.name}
      </div>
      <div style={{ fontSize: 10, color: P.text2, marginTop: 2, fontFamily: bd }}>
        {multi ? `${(c.ec / c.span).toFixed(1)} EC/${periodUnit()}` : `${c.ec} EC`}
      </div>
    </div>
  );
};
