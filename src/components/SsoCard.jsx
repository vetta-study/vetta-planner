// Shared chrome for the two university-login pages (UniversityLogin.jsx,
// SsoComplete.jsx): a single 480 px card on the tenant's page background,
// DESIGN.md tokens only (P / T / bd from src/lib/theme.js — the mist palette is
// applied before these lazy pages load). Phone first: 16 px side padding,
// every control at least 44 px tall.

import { bd, P, T } from "../lib/theme.js";

export const primaryLinkStyle = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: "100%",
  boxSizing: "border-box",
  minHeight: 48,
  padding: "12px 20px",
  border: "none",
  borderRadius: T.rBtn,
  background: P.brandFill,
  color: "#fff",
  boxShadow: T.shadowPrimary,
  fontFamily: bd,
  fontSize: 16,
  fontWeight: 600,
  textDecoration: "none",
  textAlign: "center",
  cursor: "pointer",
};

export const textLinkStyle = {
  display: "inline-flex",
  alignItems: "center",
  minHeight: 44,
  padding: 0,
  background: "none",
  border: "none",
  color: P.link,
  textDecoration: "underline",
  cursor: "pointer",
  fontFamily: bd,
  fontSize: 15,
  textAlign: "left",
};

export function SsoCard({ children }) {
  return (
    <main id="main" style={{ minHeight: "100vh", background: P.bg, fontFamily: bd, color: P.text }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "32px 16px 48px" }}>
        <section
          style={{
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
          {children}
        </section>
      </div>
    </main>
  );
}
