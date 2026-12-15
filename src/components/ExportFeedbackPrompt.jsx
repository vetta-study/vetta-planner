import { useEffect } from "react";
import { t } from "../lib/i18n.js";
import { bd, hd, P, T } from "../lib/theme.js";

// Post-export feedback ask.
//
// Shown once per browser, after the student has been through the print dialog
// — the one moment they have finished something and have the whole experience
// fresh in mind. Asked at most once ever (see lib/exportFeedback.js): the
// response rate from a second ask does not pay for how it reads.
//
// Deliberately quieter than ExportGateModal — no coloured header bar, no icon
// badge, dismissable by backdrop, Escape, or "Maybe later". The ask does the
// convincing, not the styling.
//
// Every user-visible string needs a src/i18n/de.js key: TUM ships bilingualDe
// and an untranslated key silently renders English to a German student.
export var ExportFeedbackPrompt = ({ url, onAccept, onDismiss }) => {
  // Escape closes from anywhere, focus inside the dialog included (capture
  // phase: the dialog stops keydown propagation, so a backdrop handler never
  // saw it — live, 2026-10-22).
  useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape") onDismiss();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onDismiss]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: modal backdrop
    <div
      role="presentation"
      onClick={onDismiss}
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
        aria-label={t("Three minutes that shape this tool")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={{
          background: P.card,
          borderRadius: T.rModal,
          width: "100%",
          maxWidth: 440,
          padding: "28px 28px 22px",
          boxShadow: T.shadowModal,
        }}
      >
        <h2
          style={{
            fontSize: 17,
            fontWeight: 700,
            color: P.text,
            fontFamily: hd,
            margin: "0 0 10px",
            lineHeight: 1.35,
          }}
        >
          {t("Three minutes that shape this tool")}
        </h2>

        <p style={{ fontSize: 13, color: P.text2, fontFamily: bd, lineHeight: 1.65, margin: "0 0 8px" }}>
          {t(
            "You are one of the first students to plan a full degree here. What you tell us goes straight into what the next cohort gets."
          )}
        </p>
        <p style={{ fontSize: 13, color: P.text2, fontFamily: bd, lineHeight: 1.65, margin: "0 0 20px" }}>
          {t("Nothing is more useful to us right now than your honest opinion, while it is still fresh.")}
        </p>

        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            onClick={onDismiss}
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
            {t("Maybe later")}
          </button>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onAccept}
            style={{
              flex: 1.4,
              height: 42,
              borderRadius: T.rMd,
              background: P.navy,
              color: "#fff",
              fontSize: 13,
              fontWeight: 700,
              fontFamily: bd,
              textDecoration: "none",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {t("Give feedback (3 min)")}
          </a>
        </div>
      </div>
    </div>
  );
};
