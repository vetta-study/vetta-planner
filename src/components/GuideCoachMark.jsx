// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// W6 part 3 (2026-09-22): the one-time pointer that replaced the guide's
// self-opening modal.
//
// Tenants with featureFlags.guideAutoOpen (TUM's default) used to get the whole
// StudentGuide thrown open at them on their first arrival at the planner —
// before they had seen a single course, and with nothing on screen to explain
// why. NN/g: unsolicited tours and overlays are dismissed unread and actively
// mis-tapped. The tenant flag is NOT flipped (that row is shared with live TUM
// and would change production the moment it was touched); what the flag DOES
// changed. It now shows this.
//
// What this is, and is deliberately not:
//   - a hint, not a dialog. No overlay, no backdrop, no focus trap, no `inert`
//     on anything behind it, no autofocus. Everything under it stays clickable
//     and keyboard-reachable, and a student who never looks at it loses
//     nothing.
//   - Escape dismisses it. That is safe here precisely because it carries no
//     consent or acknowledgement semantics — it is not the cookie banner, where
//     silence must never be read as an answer.
//   - anchored, not floating: the parent wraps the "?" GuideButton in a
//     position:relative box, so this sits directly under that button with an
//     arrow pointing back at it. The whole point is to say where the guide
//     lives, which a centred card cannot do.
//
// Style per DESIGN.md: it is a popover, so it takes the menu/popover tokens
// (T.rCard + T.shadowMenu) and nothing else — both resolve to 0/none under
// TUM's flat variant, so no per-tenant branching is needed here.

import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.js";
import { bd, P, T, Z } from "../lib/theme.js";

export function GuideCoachMark({ onOpen, onDismiss }) {
  // Latest-callback ref: App passes inline closures, so binding the listener to
  // the prop directly would re-subscribe on every render of the planner.
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  const [shown, setShown] = useState(false);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") dismissRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    // The only motion here is an opacity fade, and it is skipped entirely under
    // prefers-reduced-motion — the card then paints at full opacity on the
    // first frame rather than transitioning to it.
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduce) {
      setShown(true);
      return;
    }
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    // role="note", not "dialog"/"alert": it announces as supplementary content
    // and steals nothing from the reading order.
    <div
      role="note"
      aria-label={t("Study guide hint")}
      style={{
        position: "absolute",
        top: "100%",
        right: 0,
        marginTop: 10,
        // Bounded by the viewport so it can never widen the page at 390px; it
        // is absolutely positioned, so it contributes no layout width either.
        width: 244,
        maxWidth: "calc(100vw - 32px)",
        boxSizing: "border-box",
        background: P.card,
        border: `1px solid ${P.border}`,
        borderRadius: T.rCard,
        boxShadow: T.shadowMenu,
        padding: "10px 10px 10px 14px",
        display: "flex",
        alignItems: "center",
        gap: 6,
        textAlign: "left",
        fontFamily: bd,
        zIndex: Z.dropdown,
        opacity: shown ? 1 : 0,
        transition: "opacity 140ms ease-out",
      }}
    >
      {/* The pointer back at the "?" button: a rotated square wearing the two
          card edges that face upward, so it reads as part of the same surface. */}
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          top: -5,
          right: 13,
          width: 8,
          height: 8,
          background: P.card,
          borderLeft: `1px solid ${P.border}`,
          borderTop: `1px solid ${P.border}`,
          transform: "rotate(45deg)",
        }}
      />
      <button
        type="button"
        onClick={onOpen}
        // The visible sentence says where the guide is; the accessible name
        // says what clicking does.
        aria-label={t("Open the study guide")}
        style={{
          flex: 1,
          minHeight: 44,
          display: "flex",
          alignItems: "center",
          background: "none",
          border: "none",
          padding: 0,
          textAlign: "left",
          fontFamily: "inherit",
          fontSize: 12,
          fontWeight: 600,
          lineHeight: 1.5,
          color: P.text,
          cursor: "pointer",
        }}
      >
        {t("New here? The guide lives here.")}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t("Dismiss")}
        style={{
          width: 44,
          height: 44,
          minWidth: 44,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "none",
          border: "none",
          padding: 0,
          fontFamily: "inherit",
          fontSize: 16,
          lineHeight: 1,
          color: P.text3,
          cursor: "pointer",
        }}
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}
