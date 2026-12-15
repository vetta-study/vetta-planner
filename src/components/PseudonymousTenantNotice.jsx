// Shown by App instead of the planner when the server refuses the account
// for this tenant across the ID-account boundary (the pseudonymous_tenant 403
// from api/_lib/studentContext.js). Spec: docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S6.
//   join_required — a normal account on an ID-account programme.
//   wrong_tenant  — an ID account on any other programme.
// Never shown to a TUM or TU Delft student: neither reason can arise for a
// normal account on an unflagged tenant.

import { t } from "../lib/i18n.js";
import { findOwnPseudonymousSlug, signOutIdAccount } from "../lib/pseudonymousSession.js";
import { bd, P, T } from "../lib/theme.js";
import { Btn } from "./ui/Btn.jsx";

export function PseudonymousTenantNotice({ reason, slug }) {
  const wrongTenant = reason === "wrong_tenant";
  // "/" resolves to tudelft, so an ID account that lands anywhere else needs
  // a way back to its own programme when this browser can name it.
  const ownSlug = wrongTenant ? findOwnPseudonymousSlug() : null;
  const showOwnLink = ownSlug && ownSlug !== slug;

  function signOut() {
    // wrong_tenant: an ID account signing out, so the device is cleaned too
    // (stored keys, ephemeral marker), landing on its own join page if known.
    if (wrongTenant) return signOutIdAccount(ownSlug ? `/${ownSlug}/join` : "/");
    // join_required: a normal account; sign out, then join here with the code.
    return window.Clerk?.signOut?.({ redirectUrl: `/${slug}/join` });
  }

  return (
    <main id="main" style={{ minHeight: "100vh", background: P.bg, fontFamily: bd }}>
      <section
        role="alert"
        style={{
          maxWidth: 560,
          margin: "0 auto",
          marginTop: 48,
          background: P.card,
          border: `1px solid ${P.border}`,
          borderRadius: T.rCard,
          boxShadow: T.shadowCard,
          padding: 24,
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <p style={{ fontSize: 16, color: P.text, lineHeight: 1.5, margin: 0 }}>
          {wrongTenant
            ? t("This ID account belongs to another programme on Vetta. Sign out to use a different account.")
            : t(
                "This programme uses ID accounts (no name or email). Sign out, then join with the code from your course page."
              )}
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
          <Btn primary onClick={signOut}>
            {wrongTenant ? t("Sign out") : t("Sign out and join")}
          </Btn>
          {showOwnLink && (
            <a href={`/${ownSlug}`} style={{ color: P.link, fontSize: 14, padding: "12px 0" }}>
              {t("Go to your programme")}
            </a>
          )}
        </div>
      </section>
    </main>
  );
}
