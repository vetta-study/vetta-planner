import { t } from "../lib/i18n.js";
import { bd, hd, P, T, Z } from "../lib/theme.js";

// Icon-badge confirm dialog with a dismissible backdrop — the "Clear saved
// plan?" / "Delete Plan B?" destructive confirmations. Clicking the backdrop
// or Cancel both call onCancel; the primary (red) action calls onConfirm.
export var ConfirmDialog = ({ title, body, confirmLabel, onCancel, onConfirm }) => {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-backdrop-to-dismiss; Escape is handled by App's global keydown listener
    // biome-ignore lint/a11y/useKeyWithClickEvents: click-backdrop-to-dismiss; Escape is handled by App's global keydown listener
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
      onClick={onCancel}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: inner card only stops the backdrop click from propagating */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: inner card only stops the backdrop click from propagating */}
      <div
        style={{
          background: P.card,
          borderRadius: T.rModal,
          padding: "32px 28px",
          maxWidth: 380,
          width: "100%",
          boxShadow: T.shadowModal,
          textAlign: "center",
        }}
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: "50%",
            background: P.redLt,
            border: `1.5px solid ${P.redBd}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 16px",
          }}
        >
          {/* biome-ignore lint/a11y/noSvgWithoutTitle: decorative warning glyph, dialog copy conveys the meaning */}
          <svg width="22" height="22" viewBox="0 0 22 22" fill="none">
            <path d="M11 7v5M11 15h.01" stroke={P.red} strokeWidth="2" strokeLinecap="round" />
            <circle cx="11" cy="11" r="9" stroke={P.red} strokeWidth="1.5" />
          </svg>
        </div>
        <h3 style={{ fontFamily: hd, fontSize: 17, fontWeight: 700, color: P.navy, margin: "0 0 8px" }}>{title}</h3>
        <p style={{ fontFamily: bd, fontSize: 14, color: P.text2, lineHeight: 1.6, margin: "0 0 24px" }}>{body}</p>
        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            onClick={onCancel}
            style={{
              flex: 1,
              padding: "11px 0",
              borderRadius: T.rMd,
              border: `1.5px solid ${P.border}`,
              background: "transparent",
              color: P.text2,
              fontSize: 14,
              fontFamily: bd,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            style={{
              flex: 1,
              padding: "11px 0",
              borderRadius: T.rMd,
              border: "none",
              background: P.red,
              color: "#fff",
              fontSize: 14,
              fontFamily: bd,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

// Centered alert-style confirm dialog (no backdrop dismissal) — "Delete
// account?" / "Remove mandatory course?". Body is passed as children so each
// caller keeps its exact copy. When `busy` is a boolean the primary action
// shows a disabled/loading treatment; when omitted the buttons render plain.
export var AlertDialog = ({
  zIndex,
  title,
  titleColor,
  children,
  cancelLabel,
  confirmLabel,
  onCancel,
  onConfirm,
  busy,
}) => {
  var busyControlled = busy !== undefined;
  var confirmStyle = {
    flex: 1,
    padding: "12px",
    borderRadius: T.rMd,
    border: "none",
    background: P.red,
    color: "#fff",
    fontSize: 14,
    fontWeight: 700,
    cursor: busyControlled ? (busy ? "not-allowed" : "pointer") : "pointer",
    fontFamily: bd,
  };
  if (busyControlled) confirmStyle.opacity = busy ? 0.6 : 1;
  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: "rgba(12,35,64,0.6)",
        zIndex,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          background: P.card,
          borderRadius: T.rModal,
          padding: "36px 40px",
          maxWidth: 420,
          width: "90%",
          boxShadow: T.shadowModal,
          textAlign: "center",
        }}
      >
        <h3 style={{ fontSize: 18, fontWeight: 700, color: titleColor, fontFamily: hd, marginBottom: 10 }}>{title}</h3>
        {children}
        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            disabled={busy}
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
            {cancelLabel}
          </button>
          <button type="button" disabled={busy} onClick={onConfirm} style={confirmStyle}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
