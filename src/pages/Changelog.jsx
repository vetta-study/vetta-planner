// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.

// /changelog — Public release notes.
// Curated from git history. Shows the tool is actively maintained.

import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { PublicPageShell } from "../components/PublicPageShell.jsx";
import { P } from "../lib/theme.js";

const RELEASES = [
  {
    version: "0.6.0",
    date: "2026-06-19",
    tag: "latest",
    items: [
      {
        type: "feat",
        text: "Coordinator dashboard — program coordinators get a read-only link showing aggregate, anonymised usage stats: track distribution, average EC per plan, top electives, completion rate, and weekly active students. No individual student data is shown.",
      },
    ],
  },
  {
    version: "0.5.0",
    date: "2026-05-24",
    items: [
      {
        type: "feat",
        text: "Advisor dashboard at /advisor — advisors see all plans shared with their email, with comment counts and direct links",
      },
      {
        type: "feat",
        text: "First-run onboarding wizard — 3-step setup (year → track → existing courses import) shown once on first sign-in",
      },
      {
        type: "feat",
        text: "Track comparison page at /tracks — side-by-side specialisation view with career paths and thesis topics",
      },
      { type: "feat", text: "SharedPlan back-link: advisors can navigate from a plan review to their full dashboard" },
      {
        type: "security",
        text: "Security policy page (/security), SECURITY.md, and /.well-known/security.txt per RFC 9116",
      },
    ],
  },
  {
    version: "0.4.0",
    date: "2026-05-23",
    items: [
      {
        type: "perf",
        text: "Lighthouse Performance improved from 48 → 72–86 — deferred Sentry init, lazy-loaded modals, vendor chunk splitting",
      },
      {
        type: "a11y",
        text: "Accessibility 100/100 — WCAG 2.1 AA colour contrast fixes, <main> landmark, skip links, ARIA labels",
      },
      { type: "feat", text: "SEO 100/100 — robots.txt, semantic HTML, meta tags" },
      {
        type: "feat",
        text: "GDPR-hardened Legal page — names Clerk→Neon→Anthropic data flows, EU data residency (eu-central-1), cookie section",
      },
      { type: "feat", text: "Uptime monitoring via /api/healthz endpoint (integrated with Better Stack)" },
      { type: "perf", text: "HTTP caching — 1-year immutable headers for /assets, 1-hour for index.html" },
    ],
  },
  {
    version: "0.3.0",
    date: "2026-05-10",
    items: [
      {
        type: "feat",
        text: "Persistent unofficial disclaimer footer and first-run modal — clarifies the tool is not an official TU Delft product",
      },
      { type: "feat", text: "Cookie consent banner — GDPR-compliant disclosure for Clerk session cookies" },
      { type: "feat", text: "Delete account flow — GDPR right to erasure surfaced in the user menu" },
      { type: "feat", text: "Sentry error monitoring wired into frontend ErrorBoundary and all API catch blocks" },
      { type: "fix", text: "Mobile-responsive audit and fixes — touch targets, horizontal scroll, viewport layout" },
      {
        type: "security",
        text: "7 security fixes — input validation, rate limits, access controls across all API endpoints",
      },
      {
        type: "feat",
        text: "Self-improving AI suggestions — learns from past plans to rank electives by keyword affinity",
      },
    ],
  },
  {
    version: "0.2.0",
    date: "2026-04-25",
    items: [
      {
        type: "feat",
        text: "Multi-tenant backend — Neon Postgres, Drizzle ORM, Clerk auth, plan persistence across devices",
      },
      {
        type: "feat",
        text: "TUM (Technische Universität München) tenant — full Aerospace Engineering catalogue (Munich campus)",
      },
      {
        type: "feat",
        text: "Admin dashboard — plan analytics, course catalogue management, user management, activity log",
      },
      {
        type: "feat",
        text: "Share flow — students generate a link to share their plan with an advisor for review and comments",
      },
      { type: "feat", text: "Cross-device sync — plans saved to server, hydrated on sign-in from any device" },
      { type: "feat", text: "AI usage cap — 15 suggestions/month per user with monthly reset" },
      { type: "feat", text: "PDF export — full plan printable as A4 PDF" },
      { type: "feat", text: "Tenant branding — colours and logo customised per university" },
    ],
  },
  {
    version: "0.1.0",
    date: "2025-10-01",
    items: [
      {
        type: "feat",
        text: "Initial release — TU Delft AE MSc planner with 450+ courses, track/profile selection, quarterly scheduling",
      },
      {
        type: "feat",
        text: "AI course suggestions — Claude-powered recommendations based on interests, ambitions, and skills",
      },
      { type: "feat", text: "Plan validation — checks EC totals, prerequisite order, and PPD requirements" },
      { type: "feat", text: "Plan A/B compare mode — build two variants of your plan side by side" },
      { type: "feat", text: "Year 2 graduation roadmap — visual timeline including thesis and internship" },
    ],
  },
];

const TYPE_META = {
  feat: { label: "New", bg: P.cyanLt, bd: P.cyanBd, text: P.cyanDk },
  fix: { label: "Fix", bg: P.greenLt, bd: P.greenBdAlt, text: P.green },
  perf: { label: "Perf", bg: P.ppdLt, bd: P.orangeBd, text: P.warn },
  a11y: { label: "A11y", bg: P.purpleLt2, bd: P.purpleBd, text: P.purple },
  security: { label: "Security", bg: P.redLt, bd: P.redBd, text: P.redDk },
};

function TypeChip({ type }) {
  const m = TYPE_META[type] || TYPE_META.feat;
  return (
    <span
      style={{
        fontSize: 10,
        fontWeight: 700,
        padding: "2px 7px",
        borderRadius: 20,
        background: m.bg,
        color: m.text,
        border: `1px solid ${m.bd}`,
        flexShrink: 0,
        marginTop: 1,
      }}
    >
      {m.label}
    </span>
  );
}

export default function Changelog() {
  const latestRef = useRef(null);
  useEffect(() => {
    const prev = { title: document.title, desc: document.querySelector('meta[name="description"]')?.content };
    document.title = "Changelog · AE Planner";
    const m = document.querySelector('meta[name="description"]');
    if (m) m.content = "Release notes for AE Planner — new features, fixes, and improvements across each version.";
    return () => {
      document.title = prev.title;
      if (m && prev.desc) m.content = prev.desc;
    };
  }, []);
  useEffect(() => {
    latestRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);
  return (
    <PublicPageShell icon="📋" title="Changelog" subtitle="AE Planner — release history" maxWidth={680}>
      <p style={{ fontSize: 14, color: P.text2, margin: "0 0 36px", lineHeight: 1.6 }}>
        AE Planner is actively maintained and updated. This page tracks what's shipped. Follow development on{" "}
        <a
          href="https://github.com/vetta-study/vetta-planner"
          target="_blank"
          rel="noreferrer"
          style={{ color: P.cyan, fontWeight: 600 }}
        >
          GitHub ↗
        </a>
      </p>

      {RELEASES.map((release, i) => (
        <div key={release.version} ref={i === 0 ? latestRef : null} style={{ marginBottom: 40 }}>
          {/* Version header */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
            <h2 style={{ fontSize: 18, fontWeight: 800, color: P.ink, margin: 0 }}>v{release.version}</h2>
            {release.tag && (
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: "2px 10px",
                  borderRadius: 20,
                  background: P.cyanLt,
                  color: P.cyanDk,
                  border: "1px solid #93D9F0",
                }}
              >
                {release.tag}
              </span>
            )}
            <span style={{ fontSize: 12, color: P.text3, marginLeft: "auto" }}>{release.date}</span>
          </div>

          {/* Items */}
          <div style={{ background: P.card, border: `1px solid ${P.borderMd}`, borderRadius: 12, overflow: "hidden" }}>
            {release.items.map((item, i) => (
              <div
                key={`${item.type}-${item.text.substring(0, 20)}`}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 10,
                  padding: "12px 16px",
                  borderBottom: i < release.items.length - 1 ? `1px solid ${P.borderMd}` : "none",
                }}
              >
                <TypeChip type={item.type} />
                <span style={{ fontSize: 13, color: P.slate, lineHeight: 1.6 }}>{item.text}</span>
              </div>
            ))}
          </div>
        </div>
      ))}

      <div style={{ textAlign: "center", marginTop: 48, color: P.text3, fontSize: 12 }}>
        <Link to="/security" style={{ color: P.text3 }}>
          Security Policy
        </Link>
        {" · "}
        <Link to="/legal" style={{ color: P.text3 }}>
          Privacy
        </Link>
        {" · "}
        <Link to="/" style={{ color: P.text3 }}>
          Back to planner
        </Link>
      </div>
    </PublicPageShell>
  );
}
