import { t } from "../lib/i18n.js";
import { bd, hd, P, T } from "../lib/theme.js";

export function ChoosePlanModal({ choosing, onConfirm, onCancel }) {
  var other = choosing === "A" ? "B" : "A";
  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: "rgba(12,35,64,0.6)",
        zIndex: 2000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        style={{
          background: P.card,
          borderRadius: T.rModal,
          padding: "36px 40px",
          maxWidth: 420,
          width: "100%",
          boxShadow: T.shadowModal,
          textAlign: "center",
        }}
      >
        <h3
          style={{
            fontSize: 18,
            fontWeight: 700,
            color: choosing === "B" ? P.planB : P.navy,
            fontFamily: hd,
            marginBottom: 10,
          }}
        >
          {t("Keep Plan {choosing}?", { choosing })}
        </h3>
        <p style={{ fontSize: 13, color: P.text2, fontFamily: bd, lineHeight: 1.7, marginBottom: 8 }}>
          {t("Plan {other} will be ", { other })}
          <strong style={{ color: P.red }}>{t("permanently cancelled")}</strong>.
        </p>
        <p style={{ fontSize: 12, color: P.text3, fontFamily: bd, lineHeight: 1.6, marginBottom: 24 }}>
          {t("This cannot be undone.")}
        </p>
        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            onClick={onCancel}
            style={{
              flex: 1,
              padding: "12px",
              borderRadius: T.rMd,
              border: `1.5px solid ${P.border}`,
              background: P.card,
              color: P.text,
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: bd,
            }}
          >
            {t("Go back")}
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm(choosing);
            }}
            style={{
              flex: 1,
              padding: "12px",
              borderRadius: T.rMd,
              border: "none",
              background: choosing === "B" ? P.planB : P.navy,
              color: "#fff",
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: bd,
            }}
          >
            {t("Keep Plan {choosing}", { choosing })}
          </button>
        </div>
      </div>
    </div>
  );
}
