// The shared overlay primitive: the timetable's two sheets (block detail,
// calendar) and the study guide's filter and shortlist sheets. Centred modal
// on desktop, full-width bottom sheet under 640px (DESIGN.md → "Phone": modals
// become full-width sheets, 22px top corners). Esc and a backdrop click close
// it; focus moves into it on open and back on close. `footer` renders a
// sticky action row under the scrolling body (e.g. [Reset] · [Show 37 courses]).

import { useEffect, useId, useRef } from "react";
import { t } from "../lib/i18n.js";
import { bd, hd, P, T, Z } from "../lib/theme.js";
import { useIsMobile } from "../lib/useIsMobile.js";
import { dvh } from "../lib/viewportUnits.js";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

const PAD_BOTTOM_PHONE = "calc(24px + env(safe-area-inset-bottom, 0px))";

// Keep Tab / Shift+Tab cycling inside the sheet (aria-modal promises it).
function trapTab(e, card) {
  if (!card) return;
  const items = [...card.querySelectorAll(FOCUSABLE)];
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  const outside = !card.contains(active);
  if (e.shiftKey && (active === first || active === card || outside)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || outside)) {
    e.preventDefault();
    first.focus();
  }
}

export function Sheet({ title, onClose, children, footer }) {
  const mobile = useIsMobile();
  const titleId = useId();
  const cardRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const prev = document.activeElement;
    cardRef.current?.focus();
    function onKey(e) {
      if (e.key === "Escape") closeRef.current();
      else if (e.key === "Tab") trapTab(e, cardRef.current);
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      // A block whose group was just chosen is re-keyed and gone; the caller
      // moves focus itself in that case (TimetableView).
      if (prev?.isConnected && typeof prev.focus === "function") prev.focus();
    };
  }, []);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-backdrop-to-dismiss; Escape is handled by the keydown listener above
    // biome-ignore lint/a11y/useKeyWithClickEvents: click-backdrop-to-dismiss; Escape is handled by the keydown listener above
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(12,35,64,0.55)",
        zIndex: Z.modal,
        display: "flex",
        alignItems: mobile ? "flex-end" : "center",
        justifyContent: "center",
        padding: mobile ? 0 : 24,
      }}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops the backdrop click from propagating */}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          background: P.card,
          borderRadius: mobile ? "22px 22px 0 0" : T.rModal,
          boxShadow: T.shadowModal,
          width: "100%",
          maxWidth: mobile ? "none" : 440,
          maxHeight: mobile ? dvh(85) : dvh(80),
          overflowY: "auto",
          // The phone sheet sits on the bottom edge: clear the home indicator.
          padding: mobile ? `18px 16px ${PAD_BOTTOM_PHONE}` : "22px 24px 24px",
          overscrollBehavior: "contain",
          fontFamily: bd,
          color: P.text,
          boxSizing: "border-box",
        }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
          <h2
            id={titleId}
            style={{ margin: 0, fontFamily: hd, fontSize: 18, fontWeight: 700, color: P.ink, letterSpacing: "-0.01em" }}
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            style={{
              width: 44,
              height: 44,
              flexShrink: 0,
              marginTop: -10,
              marginRight: -10,
              border: "none",
              borderRadius: T.rBtn,
              background: "transparent",
              color: P.text2,
              fontSize: 22,
              lineHeight: 1,
              cursor: "pointer",
            }}
          >
            ×
          </button>
        </div>
        {children}
        {footer ? (
          // Sticks to the bottom edge of the scrolling card; the negative
          // offsets cancel the card's bottom padding so it sits flush.
          <div
            style={{
              position: "sticky",
              bottom: mobile ? `calc(-1 * ${PAD_BOTTOM_PHONE})` : -24,
              marginTop: 16,
              marginBottom: mobile ? `calc(-1 * ${PAD_BOTTOM_PHONE})` : -24,
              padding: `12px 0 ${mobile ? PAD_BOTTOM_PHONE : "24px"}`,
              background: P.card,
              borderTop: `1px solid ${P.borderLt}`,
              display: "flex",
              gap: 8,
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}
