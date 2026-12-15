import { useEffect, useState } from "react";
import { t } from "../lib/i18n.js";
import { bd, hd, P, T } from "../lib/theme.js";
import { dvh } from "../lib/viewportUnits.js";
import { IconBlocked } from "./SubmitModal.jsx";
import { ValidationReport } from "./ValidationReport.jsx";

// Export gate — the submission gate that guards Submit, applied to the PDF
// export, minus one rule: too many credits is a remark here, not a block
// (exportBlockingTypes in src/lib/submissionGate.js, founder 2026-10-11).
//
// On TUM there is no review queue (featureFlags.hideSubmit), so exporting is
// how a plan leaves the product: the student saves the PDF and emails it to
// their coordinator. Ungated, that made the export the one path by which an
// invalid plan reaches a human, which is exactly what the gate exists to
// prevent. Same findings list and wording as Submit.
//
// Only mounted when the gate is blocked or needs acknowledgement — a clean
// plan still exports in one click and never sees this (see handlePrint in
// App.jsx). Every user-visible string here needs a src/i18n/de.js key: TUM
// ships bilingualDe and an untranslated key silently renders English.
export var ExportGateModal = ({ validation, onConfirmExport, onClose }) => {
  var [acked, setAcked] = useState(false);

  const gate = validation?.gate;
  const blocked = gate ? gate.status === "blocked" : validation?.hasBlockingErrors;
  // Advisory warnings the student must confirm they have read before the PDF
  // is produced. Mirrors SubmitModal's needsAck.
  const needsAck = !blocked && gate?.status === "acknowledge";

  function handleConfirm() {
    if (blocked) return;
    if (needsAck && !acked) return;
    onConfirmExport();
  }

  // Escape closes from anywhere, focus inside the dialog included. A backdrop
  // onKeyDown never saw it: the dialog stops propagation (live, 2026-10-22).
  // Capture phase, so React's root-level stopPropagation cannot swallow it.
  useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: modal backdrop
    <div
      role="presentation"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(12,35,64,0.5)",
        zIndex: 1200,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "20px 16px",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("Check your plan before exporting")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={{
          background: P.card,
          borderRadius: T.rModal,
          width: "100%",
          maxWidth: 540,
          // Flex column, body scrolls — see SubmitModal for why.
          maxHeight: dvh(90),
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxShadow: T.shadowModal,
        }}
      >
        {/* Header */}
        <div style={{ background: blocked ? P.red : P.navy, padding: "24px 28px 20px", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: T.rMd,
                background: "rgba(255,255,255,0.15)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              {blocked ? (
                <IconBlocked size={20} />
              ) : (
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M10 2.5v10m0 0l-3.5-3.5M10 12.5l3.5-3.5M3 14v2.5h14V14"
                    stroke="#fff"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </div>
            <h2 style={{ fontSize: 17, fontWeight: 700, color: "#fff", fontFamily: hd, margin: 0 }}>
              {blocked ? t("Plan Cannot Be Exported Yet") : t("Review Advisory Remarks")}
            </h2>
          </div>
          <p
            style={{
              fontSize: 12,
              color: "rgba(255,255,255,0.75)",
              fontFamily: bd,
              lineHeight: 1.6,
              margin: "10px 0 0",
            }}
          >
            {blocked
              ? t("Your plan breaks a mandatory rule. Fix the points below, then export and send it on.")
              : t("Your plan can be exported. Please read these remarks first. They are advisory, not blocking.")}
          </p>
        </div>

        {/* Body */}
        <div
          style={{
            padding: "20px 28px 24px",
            overflowY: "auto",
            flex: "1 1 auto",
            minHeight: 0,
            overscrollBehavior: "contain",
          }}
        >
          <ValidationReport validation={validation} />

          {needsAck && (
            <label
              htmlFor="export-gate-ack"
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 10,
                marginBottom: 16,
                cursor: "pointer",
                fontSize: 12,
                color: P.text2,
                fontFamily: bd,
                lineHeight: 1.5,
              }}
            >
              <input
                id="export-gate-ack"
                type="checkbox"
                checked={acked}
                onChange={(e) => setAcked(e.target.checked)}
                style={{ marginTop: 2, flexShrink: 0 }}
              />
              <span>{t("I have read the remarks above and want to export this plan.")}</span>
            </label>
          )}

          <div style={{ display: "flex", gap: 10 }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                flex: 1,
                height: 42,
                borderRadius: T.rMd,
                border: `1px solid ${P.border}`,
                background: P.card,
                color: P.text2,
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
                fontFamily: bd,
              }}
            >
              {t("Return to Plan")}
            </button>
            {!blocked && (
              <button
                type="button"
                onClick={handleConfirm}
                disabled={needsAck && !acked}
                style={{
                  flex: 1,
                  height: 42,
                  borderRadius: T.rMd,
                  border: "none",
                  background: needsAck && !acked ? P.border : P.navy,
                  color: needsAck && !acked ? P.text3 : "#fff",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: needsAck && !acked ? "not-allowed" : "pointer",
                  fontFamily: bd,
                }}
              >
                {t("Export Plan (PDF)")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
