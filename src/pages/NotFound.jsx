import { Link } from "react-router-dom";
import { P, T } from "../lib/theme.js";

export default function NotFound() {
  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: P.bg,
        fontFamily: 'Inter,"Segoe UI",system-ui,-apple-system,sans-serif',
      }}
    >
      <div style={{ textAlign: "center", maxWidth: 360, padding: "0 24px" }}>
        <div style={{ fontSize: 64, marginBottom: 12 }}>🛸</div>
        <h1 style={{ fontSize: 22, fontWeight: 800, color: P.ink, marginBottom: 8, letterSpacing: -0.5 }}>
          Page not found
        </h1>
        <p style={{ fontSize: 14, color: P.slate2, lineHeight: 1.6, marginBottom: 24 }}>
          The page you're looking for doesn't exist or the link has expired.
        </p>
        <Link
          to="/"
          style={{
            display: "inline-block",
            background: P.cyan,
            color: "#fff",
            padding: "10px 24px",
            borderRadius: T.rMd,
            fontWeight: 700,
            fontSize: 14,
            textDecoration: "none",
          }}
        >
          Go to planner
        </Link>
      </div>
    </div>
  );
}
