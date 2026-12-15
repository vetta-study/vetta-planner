// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Shared gradient-header shell for standalone public pages. Matches the
// identical markup duplicated in Changelog.jsx (~175-200) and Security.jsx
// (~46-71) — the two differ only in icon, title, subtitle and content max
// width, all parameterised here.
import { Link } from "react-router-dom";
import { P } from "../lib/theme.js";

export function PublicPageShell({ icon, title, subtitle, maxWidth = 680, children }) {
  return (
    <div style={{ minHeight: "100vh", background: P.bg, fontFamily: 'Inter,"Segoe UI",system-ui,sans-serif' }}>
      {/* Header */}
      <div
        style={{
          background: `linear-gradient(135deg,${P.navy} 0%,${P.navyLt} 100%)`,
          padding: "20px 32px",
          display: "flex",
          alignItems: "center",
          gap: 14,
        }}
      >
        <div
          style={{
            width: 40,
            height: 40,
            background: "rgba(0,166,214,0.25)",
            borderRadius: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 20,
          }}
        >
          {icon}
        </div>
        <div>
          <div style={{ color: "#fff", fontWeight: 800, fontSize: 17 }}>{title}</div>
          <div style={{ color: "rgba(255,255,255,0.55)", fontSize: 12 }}>{subtitle}</div>
        </div>
        <Link
          to="/"
          style={{ marginLeft: "auto", color: "rgba(255,255,255,0.7)", fontSize: 12, textDecoration: "none" }}
        >
          ← Back to planner
        </Link>
      </div>

      <div style={{ maxWidth, margin: "0 auto", padding: "40px 24px" }}>{children}</div>
    </div>
  );
}
