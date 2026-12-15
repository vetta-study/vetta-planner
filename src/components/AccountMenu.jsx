import { useState } from "react";
import { t } from "../lib/i18n.js";
import { isPseudonymousEmail, pseudonymLabel, readStoredKey } from "../lib/pseudonymous.js";
import { getActiveTenantSlug } from "../lib/tenant.js";
import { bd, hd, P, T, Z } from "../lib/theme.js";
import { PersonalKey } from "./PersonalKey.jsx";
import { Btn } from "./ui/Btn.jsx";

// Planner-toolbar account avatar + dropdown (email / Account settings / Sign
// out / Download my data / Delete account). Open/close state and all Clerk side effects live in
// App; this component renders the anchored trigger + menu and forwards clicks.
//
// An ID account (no name, no email — spec docs/plans/2026-09-23-pseudonymous-pilot-accounts.md
// S6) shows "ID account · <label>" instead of its meaningless address, has no
// Account settings (Clerk's page would offer to add an email), and can show
// the personal key this device remembers. A normal account renders exactly
// as before.
export var AccountMenu = ({
  clerkUser,
  open,
  onToggle,
  isTUDelft,
  menuItemStyle,
  onAccountSettings,
  onSignOut,
  onDownloadData,
  onDeleteAccount,
}) => {
  var email = clerkUser.primaryEmailAddress?.emailAddress;
  var idAccount = isPseudonymousEmail(email);
  var storedKey = idAccount ? readStoredKey(getActiveTenantSlug()) : null;
  var [keyOpen, setKeyOpen] = useState(false);
  return (
    <div style={{ position: "relative", flexShrink: 0 }}>
      <button
        type="button"
        aria-label={
          idAccount
            ? t("Account menu, ID account")
            : t("Account menu, signed in as {email}", { email: email || "user" })
        }
        aria-haspopup="menu"
        aria-expanded={open}
        style={{
          width: 32,
          height: 32,
          borderRadius: T.rModal,
          background: isTUDelft ? P.navy : P.cyan,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 12,
          fontWeight: 700,
          color: "#fff",
          cursor: "pointer",
          border: "none",
          padding: 0,
        }}
        title={idAccount ? t("ID account") : t("Signed in as {email}", { email })}
        onClick={onToggle}
      >
        {(clerkUser.firstName || "U")[0].toUpperCase()}
      </button>
      {open && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: onClick only stops propagation so the outside-click handler doesn't close the menu
        <div
          role="menu"
          aria-label={t("Account actions")}
          style={{
            position: "absolute",
            top: 38,
            right: 0,
            background: P.card,
            border: `1px solid ${P.border}`,
            borderRadius: T.rMd,
            boxShadow: T.shadowMenu,
            zIndex: Z.dropdown,
            minWidth: 170,
            padding: "6px 0",
          }}
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          <div
            style={{
              padding: "6px 14px",
              fontSize: 11,
              color: P.text3,
              fontFamily: bd,
              fontWeight: 700,
              borderBottom: `1px solid ${P.border}`,
              marginBottom: 4,
            }}
          >
            {idAccount ? t("ID account · {label}", { label: pseudonymLabel(email) }) : email}
          </div>
          {!idAccount && (
            <button type="button" onClick={onAccountSettings} style={menuItemStyle}>
              {t("Account settings")}
            </button>
          )}
          {storedKey && (
            <button type="button" onClick={() => setKeyOpen(true)} style={menuItemStyle}>
              {t("Show my key")}
            </button>
          )}
          <button type="button" onClick={onSignOut} style={menuItemStyle}>
            {t("Sign out")}
          </button>
          <div style={{ borderTop: `1px solid ${P.border}`, margin: "4px 0" }} />
          <button type="button" onClick={onDownloadData} style={menuItemStyle}>
            {t("Download my data")}
          </button>
          <button type="button" onClick={onDeleteAccount} style={{ ...menuItemStyle, color: P.red, fontWeight: 600 }}>
            {t("Delete account")}
          </button>
        </div>
      )}
      {keyOpen && storedKey && <KeyDialog value={storedKey} onClose={() => setKeyOpen(false)} />}
    </div>
  );
};

function KeyDialog({ value, onClose }) {
  var [copied, setCopied] = useState("");
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-key-title"
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(12,35,64,0.6)",
        zIndex: Z.modal,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div
        style={{
          background: P.card,
          borderRadius: T.rModal,
          boxShadow: T.shadowModal,
          padding: 24,
          maxWidth: 420,
          width: "100%",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <h2 id="account-key-title" style={{ fontSize: 18, fontWeight: 700, color: P.ink, fontFamily: hd, margin: 0 }}>
          {t("Your personal key")}
        </h2>
        <PersonalKey value={value} fontSize={18} />
        <p aria-live="polite" style={{ fontSize: 13, color: P.text2, margin: 0, minHeight: 18 }}>
          {copied}
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Btn
            small
            onClick={() => {
              navigator.clipboard
                ?.writeText(value)
                .then(() => setCopied(t("Copied")))
                .catch(() => {});
            }}
          >
            {t("Copy")}
          </Btn>
          <Btn small primary onClick={onClose}>
            {t("Close")}
          </Btn>
        </div>
      </div>
    </div>
  );
}
