// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// Analytics consent dialog (GDPR / ePrivacy compliant).
//
// Shown as a BLOCKING modal the moment a student is signed in. Founder decision,
// 2026-09-10, after production had received zero analytics events ever: the old
// design waited for the planner's step-3 "value moment" plus another 8 seconds,
// so in practice nobody was ever asked and PostHog never initialised. Mounting is
// now the only trigger — <SignedIn> in src/main.jsx decides when that happens.
//
// Consent model:
//   - Accept  → saves "granted" → PostHog + session replay init via onConsentGranted().
//   - Decline → saves "denied"  → PostHog never inits. First-party writes to the
//     events table continue either way: they are technically necessary (AI
//     rate-limiting, admin dashboard) and are not analytics consent's business.
//   - Both actions store the decision, so this is asked exactly once per browser.
//
// GDPR rules encoded here, not merely requested in a comment:
//   • Accept and Decline share ACTION_BASE, so they cannot drift apart in size,
//     weight or padding. A previous version asked future editors to keep them
//     equal in a comment and the buttons were unequal anyway. Equal prominence is
//     structural now, and CookieBanner.dom.test.jsx asserts it.
//   • Focus lands on the DIALOG, never on Accept. Auto-focusing the consenting
//     answer is the textbook dark pattern.
//   • Escape does nothing. Silence is not consent, and a box that vanishes without
//     recording a decision just reappears on the next mount and reads as broken.
//   • The copy must stay true to what is actually sent. See src/lib/posthog.js's
//     sanitize_properties deny-list and the phIdentify call in App.jsx — grades,
//     plan text and free-text input are not sent, and the wording says so.
//   • Clerk's session cookie is functional and needs no consent.

import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n.js";
import { hasDecided, onConsentGranted, saveConsent } from "../lib/posthog.js";
import { bd, P, T } from "../lib/theme.js";

// Both actions are identical apart from fill and border. Do not add padding,
// font-size or font-weight to one of the variants below — put it here or nowhere.
const ACTION_BASE = {
  flex: "1 1 160px",
  minHeight: 44,
  padding: "12px 24px",
  borderRadius: T.rBtn,
  fontSize: 13,
  fontWeight: 700,
  fontFamily: "inherit",
  cursor: "pointer",
  letterSpacing: "0.01em",
};

const ACTION_PRIMARY = { ...ACTION_BASE, border: `1px solid ${P.cyan}`, background: P.cyan, color: "#FFFFFF" };
const ACTION_SECONDARY = { ...ACTION_BASE, border: `1px solid ${P.ink}`, background: "transparent", color: P.ink };

export default function CookieBanner() {
  const [open, setOpen] = useState(false);
  const panelRef = useRef(null);
  const restoreRef = useRef(null);

  useEffect(() => {
    if (hasDecided()) return;
    restoreRef.current = typeof document !== "undefined" ? document.activeElement : null;
    setOpen(true);
  }, []);

  // Focus the panel itself, not a button — see the dark-pattern note above.
  useEffect(() => {
    if (open && panelRef.current) panelRef.current.focus();
  }, [open]);

  const close = useCallback(() => {
    setOpen(false);
    const el = restoreRef.current;
    if (el && typeof el.focus === "function") {
      try {
        el.focus();
      } catch {}
    }
  }, []);

  const allow = () => {
    close();
    onConsentGranted(); // saves "granted" and inits PostHog
  };

  const deny = () => {
    close();
    saveConsent(false); // saves "denied" — PostHog stays off
  };

  // Trap Tab inside the dialog while it blocks the planner. Escape is deliberately
  // not handled: there is no third "no decision" state to fall into.
  const onKeyDown = (e) => {
    if (e.key !== "Tab") return;
    const nodes = panelRef.current?.querySelectorAll("button, a[href]");
    if (!nodes || nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        display: "grid",
        placeItems: "center",
        padding: 16,
        background: "rgba(12,35,64,0.55)",
      }}
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("Analytics consent")}
        aria-describedby="consent-body"
        onKeyDown={onKeyDown}
        style={{
          width: "min(100%, 560px)",
          maxHeight: "calc(100dvh - 32px)",
          overflowY: "auto",
          boxSizing: "border-box",
          background: P.card,
          border: `1px solid ${P.border}`,
          borderRadius: T.rModal,
          boxShadow: T.shadowModal,
          padding: 24,
          fontFamily: bd,
          outline: "none",
        }}
      >
        <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.01em", color: P.ink, marginBottom: 8 }}>
          {t("Help us improve the planner")}
        </div>
        <div id="consent-body" style={{ fontSize: 15, lineHeight: 1.55, color: P.text, marginBottom: 24 }}>
          {/* This sentence must stay true to what is actually sent. Course codes
              DO go (ACC-07 in docs/security/register.md), which is why it says
              "which courses students pick" rather than claiming plan contents
              never leave. Grades, notes and typed text are stripped centrally by
              scrubProperties in src/lib/posthog.js. Change this copy and the
              deny-list together, never one alone. */}
          {t(
            "We use EU-hosted analytics to see which features and courses students actually use, so we can improve AI suggestions. No advertising, no third-party tracking, and never your grades or anything you type."
          )}{" "}
          <a href="/legal" style={{ color: P.link, textDecoration: "underline" }}>
            {t("Privacy policy")}
          </a>
          .
        </div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <button type="button" onClick={allow} style={ACTION_PRIMARY}>
            {t("Accept")}
          </button>
          <button type="button" onClick={deny} style={ACTION_SECONDARY}>
            {t("Decline")}
          </button>
        </div>
        <div style={{ fontSize: 13, color: P.text2, marginTop: 12 }}>{t("You can change this at any time.")}</div>
      </section>
    </div>
  );
}
