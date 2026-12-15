// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.

// /security — Vulnerability disclosure policy page.
// Referenced from /.well-known/security.txt per RFC 9116.

import { useEffect } from "react";
import { Link } from "react-router-dom";
import { PublicPageShell } from "../components/PublicPageShell.jsx";
import { CONTACT_EMAIL } from "../lib/contact.js";
import { P } from "../lib/theme.js";

function Section({ title, children }) {
  return (
    <section style={{ marginBottom: 36 }}>
      <h2
        style={{
          fontSize: 16,
          fontWeight: 700,
          color: P.ink,
          margin: "0 0 12px",
          borderBottom: `1px solid ${P.borderMd}`,
          paddingBottom: 8,
        }}
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

function Li({ children }) {
  return <li style={{ fontSize: 14, color: P.slate, lineHeight: 1.8, marginBottom: 2 }}>{children}</li>;
}

export default function Security() {
  useEffect(() => {
    const prev = { title: document.title, desc: document.querySelector('meta[name="description"]')?.content };
    document.title = "Security Policy · AE Planner";
    const m = document.querySelector('meta[name="description"]');
    if (m)
      m.content =
        "Vulnerability disclosure policy for AE Planner. Report security issues responsibly and learn about our security practices.";
    return () => {
      document.title = prev.title;
      if (m && prev.desc) m.content = prev.desc;
    };
  }, []);
  return (
    <PublicPageShell icon="🔒" title="Security Policy" subtitle="Vulnerability Disclosure · AE Planner" maxWidth={740}>
      {/* Intro */}
      <div
        style={{
          background: P.greenLt,
          border: `1px solid ${P.greenBdAlt}`,
          borderRadius: 12,
          padding: "16px 20px",
          marginBottom: 36,
          display: "flex",
          gap: 12,
          alignItems: "flex-start",
        }}
      >
        <span style={{ fontSize: 20, flexShrink: 0, marginTop: 1 }}>🛡️</span>
        <p style={{ fontSize: 14, color: P.green, margin: 0, lineHeight: 1.6, fontWeight: 500 }}>
          We take security seriously. If you discover a vulnerability, please report it responsibly — we will
          acknowledge your report within 48 hours and work with you to resolve it.
        </p>
      </div>

      <Section title="Reporting a Vulnerability">
        <p style={{ fontSize: 14, color: P.slate, lineHeight: 1.7, margin: "0 0 12px" }}>
          <strong>Do not report security vulnerabilities through public GitHub issues.</strong>
        </p>
        <p style={{ fontSize: 14, color: P.slate, lineHeight: 1.7, margin: "0 0 12px" }}>
          Send an email to{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: P.cyan, fontWeight: 600 }}>
            {CONTACT_EMAIL}
          </a>{" "}
          with the following information:
        </p>
        <ul style={{ margin: "0 0 12px", paddingLeft: 20 }}>
          <Li>Type of issue (e.g. XSS, SQL injection, auth bypass, data exposure)</Li>
          <Li>Affected paths or source files</Li>
          <Li>Step-by-step reproduction instructions</Li>
          <Li>Proof-of-concept code if available</Li>
          <Li>Your assessment of the impact</Li>
        </ul>
        <p style={{ fontSize: 14, color: P.text2, margin: 0 }}>
          You will receive an acknowledgement within <strong>48 hours</strong> and a status update within{" "}
          <strong>7 days</strong>.
        </p>
      </Section>

      <Section title="Responsible Disclosure">
        <p style={{ fontSize: 14, color: P.slate, lineHeight: 1.7, margin: "0 0 10px" }}>We ask that you:</p>
        <ul style={{ margin: 0, paddingLeft: 20 }}>
          <Li>Give us 30 days to fix the issue before public disclosure</Li>
          <Li>Do not access or modify data belonging to other users</Li>
          <Li>Do not perform denial-of-service attacks</Li>
          <Li>Do not disrupt the service for other users</Li>
        </ul>
        <p style={{ fontSize: 14, color: P.text2, margin: "12px 0 0", lineHeight: 1.6 }}>
          We will not pursue legal action against researchers who follow these guidelines in good faith.
        </p>
      </Section>

      <Section title="Scope">
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <div
            style={{
              background: P.greenLt,
              border: `1px solid ${P.greenBdAlt}`,
              borderRadius: 10,
              padding: "14px 16px",
            }}
          >
            <div
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: P.green,
                textTransform: "uppercase",
                letterSpacing: 0.5,
                marginBottom: 8,
              }}
            >
              ✓ In scope
            </div>
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              <Li>www.vetta.study</Li>
              <Li>All /api/* endpoints</Li>
              <Li>Authentication flows</Li>
              <Li>Database access controls</Li>
            </ul>
          </div>
          <div style={{ background: P.redLt, border: `1px solid ${P.redBd}`, borderRadius: 10, padding: "14px 16px" }}>
            <div
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: P.redDk,
                textTransform: "uppercase",
                letterSpacing: 0.5,
                marginBottom: 8,
              }}
            >
              ✗ Out of scope
            </div>
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              <Li>Clerk infrastructure</Li>
              <Li>Neon / Postgres infrastructure</Li>
              <Li>Google Gemini API</Li>
              <Li>Social engineering</Li>
            </ul>
          </div>
        </div>
      </Section>

      <Section title="Security Measures">
        <ul style={{ margin: 0, paddingLeft: 20 }}>
          <Li>All authenticated endpoints verify Clerk JWTs server-side</Li>
          <Li>
            Every database query is scoped by <code>tenant_id</code> to prevent cross-tenant leaks
          </Li>
          <Li>Rate limiting on AI (15 calls/month/user), share, and advisor endpoints</Li>
          <Li>No secrets stored in the frontend bundle</Li>
          <Li>CORS restricted to known origin URLs</Li>
          <Li>Sentry error monitoring in production</Li>
        </ul>
      </Section>

      <div style={{ textAlign: "center", marginTop: 48, color: P.text3, fontSize: 12 }}>
        <a href="/.well-known/security.txt" style={{ color: P.text3 }}>
          security.txt
        </a>
        {" · "}
        <Link to="/legal" style={{ color: P.text3 }}>
          Privacy Policy
        </Link>
        {" · "}
        <Link to="/" style={{ color: P.text3 }}>
          Back to planner
        </Link>
      </div>
    </PublicPageShell>
  );
}
