// Shared admin layout shell — navy rail (the admin's one dark surface), page
// header with the section's sub-tabs, and the shared table/badge primitives.
// Every admin page wraps its content in this component. Information
// architecture: src/lib/adminNav.js (plan 2026-09-29 §4).

import React from "react";
import { Link, useLocation } from "react-router-dom";
import { useAdminAccess } from "../hooks/useAdminAccess.js";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import {
  ADMIN_SECTIONS,
  activeTabFor,
  adminPath,
  adminSectionFor,
  adminSubPath,
  visibleTabs,
} from "../lib/adminNav.js";
import { P, T } from "../lib/theme.js";
import { trackOncePerSession } from "../lib/trackOnce.js";
import { VettaMark } from "./VettaMark.jsx";

const FONT = "var(--font)";

// White-on-navy inks for the rail. Alpha over P.navy rather than hexes, so the
// rail follows whatever navy the tenant's branding sets.
const RAIL = {
  active: "rgba(255,255,255,0.12)",
  hover: "rgba(255,255,255,0.06)",
  divider: "rgba(255,255,255,0.12)",
  ink: "rgba(255,255,255,0.78)",
  meta: "rgba(255,255,255,0.66)",
};

// A status/category ink on its own ~10% tint (DESIGN.md → Cool mist · Color:
// "every status chip pairs its ink with its own 1A tint"). Derived, so a
// badge never carries a second hard-coded tint that drifts from its ink.
const tint = (ink) => `color-mix(in srgb, ${ink} 10%, transparent)`;

// Phone (≤700px, index.html collapses the rail to a 56px icon strip): tighter
// page gutter, and sub-tab pills grow to the 44px tap target.
const SHELL_CSS = `@media(max-width:700px){.admin-page{padding:20px 16px 28px!important}.admin-subtab{min-height:44px!important}}`;

const ICON_PATHS = {
  overview: (
    <>
      <rect x="3" y="3" width="7" height="9" rx="2" />
      <rect x="14" y="3" width="7" height="5" rx="2" />
      <rect x="14" y="12" width="7" height="9" rx="2" />
      <rect x="3" y="16" width="7" height="5" rx="2" />
    </>
  ),
  students: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5" />
      <path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c1.9.7 3.1 2.4 3.5 5.2" />
    </>
  ),
  courses: (
    <>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z" />
      <path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 20.5z" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
  health: <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />,
  back: <path d="M19 12H5M11 6l-6 6 6 6" />,
};

function NavIcon({ type, size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      {ICON_PATHS[type]}
    </svg>
  );
}

function RailLink({ to, label, icon, isActive, muted }) {
  const rest = isActive ? RAIL.active : "transparent";
  return (
    <Link
      to={to}
      // The visible label is hidden in the phone icon rail (admin-nav-label),
      // which also drops it from the accessible name — so name the link.
      aria-label={label}
      aria-current={isActive ? "page" : undefined}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        minHeight: 44,
        boxSizing: "border-box",
        padding: "10px 12px",
        borderRadius: T.rBtn,
        textDecoration: "none",
        fontSize: muted ? 13 : 14,
        fontWeight: isActive ? 600 : 500,
        fontFamily: FONT,
        color: isActive ? P.card : muted ? RAIL.meta : RAIL.ink,
        background: rest,
        transition: "background 0.1s ease-out, color 0.1s ease-out",
      }}
      onMouseEnter={(e) => {
        if (!isActive) e.currentTarget.style.background = RAIL.hover;
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = rest;
      }}
    >
      <NavIcon type={icon} />
      {/* admin-nav-label: dropped below 700px, where the rail collapses to a
          56px icon strip (index.html) and the icons carry the meaning. */}
      <span className="admin-nav-label">{label}</span>
    </Link>
  );
}

// Pill segmented control, shared by the sub-tab nav, SegTabs and the in-page
// toggles. Functions, not constants: T/P are mutated by the mist palette and
// tenant branding after this module loads, so they are read at render time.
export const segTrackStyle = () => ({
  display: "inline-flex",
  gap: 2,
  padding: 3,
  maxWidth: "100%",
  overflowX: "auto",
  scrollbarWidth: "none",
  boxSizing: "border-box",
  background: T.tabTrack,
  borderRadius: T.rPill,
});

export const segItemStyle = (active) => ({
  display: "inline-flex",
  alignItems: "center",
  minHeight: 36,
  padding: "0 16px",
  border: "none",
  borderRadius: T.rPill,
  whiteSpace: "nowrap",
  flexShrink: 0,
  textDecoration: "none",
  cursor: "pointer",
  fontFamily: FONT,
  fontSize: 13,
  fontWeight: active ? 600 : 500,
  color: active ? P.ink : P.slate2,
  background: active ? P.card : "transparent",
  boxShadow: active ? T.shadowCard : "none",
});

// In-page tabs as a pill segmented control. `tabs` is [{ id, label }]; `style`
// overrides the track (default leaves 16px below it).
export function SegTabs({ tabs, active, onChange, label, style }) {
  return (
    <div role="tablist" aria-label={label} style={{ ...segTrackStyle(), marginBottom: 16, ...style }}>
      {tabs.map((t) => {
        const on = active === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(t.id)}
            style={segItemStyle(on)}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

function SubTabs({ section, tabs, active, slug }) {
  return (
    <nav aria-label={`${section.label} pages`} style={segTrackStyle()}>
      {tabs.map((t) => {
        const on = t === active;
        return (
          <Link
            key={t.path}
            to={adminPath(slug, t.path)}
            className="admin-subtab"
            aria-current={on ? "page" : undefined}
            style={segItemStyle(on)}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

function Breadcrumb({ to, label, title }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: P.slate3, minWidth: 0 }}>
      <Link to={to} style={{ color: P.slate2, textDecoration: "none", fontWeight: 500, flexShrink: 0 }}>
        ‹ {label}
      </Link>
      <span aria-hidden="true">/</span>
      <span style={{ color: P.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
    </div>
  );
}

function AdminRail({ slug, tenantName, navSections, section }) {
  return (
    <nav
      aria-label="Admin navigation"
      className="admin-nav"
      style={{
        width: 232,
        flexShrink: 0,
        boxSizing: "border-box",
        background: P.navy,
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: "24px 14px",
        position: "sticky",
        top: 0,
        height: "100vh",
        overflowY: "auto",
      }}
    >
      <div
        className="admin-nav-brand"
        style={{ padding: "0 10px 20px", display: "flex", flexDirection: "column", gap: 6 }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: 17,
            fontWeight: 700,
            letterSpacing: "-0.01em",
            color: P.card,
          }}
        >
          <VettaMark size={20} dark />
          Vetta
        </div>
        <div style={{ fontSize: 12, color: RAIL.meta }}>{tenantName || slug}</div>
      </div>

      {navSections.map((s) => (
        <React.Fragment key={s.id}>
          {s.dividerBefore && (
            <div aria-hidden="true" style={{ height: 1, background: RAIL.divider, margin: "12px 8px" }} />
          )}
          <RailLink to={adminPath(slug, s.path)} label={s.label} icon={s.icon} isActive={section === s} />
        </React.Fragment>
      ))}

      <div style={{ flex: 1 }} />
      <RailLink to={`/${slug}`} label="Back to planner" icon="back" muted />
    </nav>
  );
}

// Props are unchanged from the pre-2026-09-29 shell so page files need no edit.
// `title` is now the fallback h1: under a section the h1 is the section name
// and the page title shows only where it adds information (a detail page's
// breadcrumb). A legacy `parentPath` is rewritten to its new URL.
export function AdminShell({ slug, title, children, count, parentPath, parentLabel }) {
  const { pathname } = useLocation();
  const { hideSubmit, featureFlags, tenant } = useAdminTenant(slug);
  const { isOwner } = useAdminAccess();

  // F4 step 1 (docs/analytics-spec.md §6) — "an advisor showed up in the admin
  // console this session". Fired here rather than from a Clerk sign-in hook
  // because signing in is not the measured behaviour: an advisor stays signed
  // in for weeks and the churn signal is whether they come BACK, which is a
  // visit, not a credential exchange. This shell wraps every /admin/:slug/*
  // page (AdminGuard has already proven the admin/advisor role by the time it
  // renders), so it is the one place every visit passes through.
  //
  // Once per session per tenant, not per mount: the shell remounts on every
  // admin nav click and twice more under StrictMode. Keyed by slug so an owner
  // who administers two tenants is counted once for each, which is what the
  // per-tenant engagement metric asks.
  React.useEffect(() => {
    if (!slug) return;
    trackOncePerSession(`admin_console:${slug}`, "admin_logged_in", { tenant: slug });
  }, [slug]);

  const sub = adminSubPath(pathname);
  const section = adminSectionFor(sub);
  const tabs = visibleTabs(section, { hideSubmit, featureFlags });
  const activeTab = activeTabFor(tabs, sub);
  const navSections = ADMIN_SECTIONS.filter((s) => !s.ownerOnly || isOwner);

  const parentTo = parentPath || null;
  // Name the breadcrumb after the sub-tab it returns to ("Review queue"), not
  // the page's old label ("Plans"), so the header speaks one vocabulary.
  const parentTab = parentTo && tabs.find((t) => adminPath(slug, t.path) === parentTo);
  const heading = section ? section.label : title;

  return (
    <div style={{ display: "flex", minHeight: "100vh", background: P.bg, fontFamily: FONT }}>
      <style>{SHELL_CSS}</style>
      <AdminRail slug={slug} tenantName={tenant?.name} navSections={navSections} section={section} />

      {/* ── Page ──────────────────────────────────────────────────────────── */}
      <main id="admin-main" className="admin-page" style={{ flex: 1, minWidth: 0, padding: "28px 40px 40px" }}>
        <div style={{ maxWidth: 1180, margin: "0 auto", display: "flex", flexDirection: "column", gap: 20 }}>
          <header style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {parentTo && <Breadcrumb to={parentTo} label={parentTab?.label || parentLabel || "Back"} title={title} />}
            <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: "4px 12px" }}>
              <h1
                style={{
                  margin: 0,
                  fontSize: 26,
                  fontWeight: 700,
                  letterSpacing: "-0.01em",
                  color: P.ink,
                  fontFamily: FONT,
                }}
              >
                {heading}
              </h1>
              {count != null && <span style={{ fontSize: 13, color: P.slate3 }}>{count}</span>}
              {/* Opens the printable report in its own tab (plan §6). */}
              <a
                href={adminPath(slug, "report")}
                target="_blank"
                rel="noopener"
                className="admin-export"
                style={{
                  marginLeft: "auto",
                  alignSelf: "center",
                  background: P.brandFill,
                  color: "#fff",
                  fontSize: 13,
                  fontWeight: 600,
                  textDecoration: "none",
                  padding: "9px 14px",
                  borderRadius: T.rBtn,
                  whiteSpace: "nowrap",
                }}
              >
                Export report (PDF)
              </a>
            </div>
          </header>
          {tabs.length > 1 && (
            <div>
              <SubTabs section={section} tabs={tabs} active={activeTab} slug={slug} />
            </div>
          )}
          <div>{children}</div>
        </div>
      </main>
    </div>
  );
}

// ── Shared table primitives ────────────────────────────────────────────────
export const TH_STYLE = {
  padding: "12px 16px",
  textAlign: "left",
  fontSize: 12,
  fontWeight: 600,
  color: P.slate3,
  borderBottom: `1px solid ${P.borderLt}`,
  background: P.card,
  whiteSpace: "nowrap",
  userSelect: "none",
};

export const TD_STYLE = {
  padding: "12px 16px",
  fontSize: 13,
  color: P.slate,
  borderBottom: `1px solid ${P.borderLt}`,
  verticalAlign: "middle",
};

export function SortBtn({ col, sortBy, sortOrder, onClick, children }) {
  const active = sortBy === col;
  const ariaSort = active ? (sortOrder === "asc" ? "ascending" : "descending") : "none";
  return (
    <th style={{ ...TH_STYLE, cursor: "pointer" }} onClick={() => onClick(col)} aria-sort={ariaSort}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
        {children}
        <svg width="8" height="11" viewBox="0 0 8 11" fill="none" aria-hidden="true">
          <path d="M4 1L7 4H1L4 1Z" fill={active && sortOrder === "asc" ? P.ink : P.gray} />
          <path d="M4 10L1 7H7L4 10Z" fill={active && sortOrder === "desc" ? P.ink : P.gray} />
        </svg>
      </span>
    </th>
  );
}

// White card surface; rows are separated by the TD hairline, not a frame.
export function AdminTable({ children, style }) {
  return (
    <div
      style={{
        overflowX: "auto",
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        ...style,
      }}
    >
      <table style={{ width: "100%", borderCollapse: "collapse" }}>{children}</table>
    </div>
  );
}

// Plain <thead> of TH_STYLE cells, one per label in `cols`. Matches the six identical copies
// in AdminCurriculum.jsx (callers switch to this in a later batch; this is addition-only).
export function TableHead({ cols }) {
  return (
    <thead>
      <tr>
        {cols.map((h) => (
          <th key={h} style={TH_STYLE}>
            {h}
          </th>
        ))}
      </tr>
    </thead>
  );
}

// Pill chip: ink on its own tint. One shape for every admin badge.
export function Pill({ ink, children }) {
  return (
    <span
      style={{
        display: "inline-block",
        fontSize: 11,
        fontWeight: 600,
        lineHeight: 1.45,
        padding: "2px 10px",
        borderRadius: T.rPill,
        background: tint(ink),
        color: ink,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </span>
  );
}

export function StatusBadge({ variant }) {
  const inks = { admin: P.purple, advisor: P.link, student: P.slate2, A: P.link, B: P.planB };
  return <Pill ink={inks[variant] || P.slate2}>{variant}</Pill>;
}

export function SubmissionStatusBadge({ status }) {
  const inks = { pending: P.warn, approved: P.green, rejected: P.red };
  return <Pill ink={inks[status] || P.slate2}>{status}</Pill>;
}

// Shared skeleton loader
export function LoadingRows({ cols = 4, rows = 6 }) {
  return (
    <tbody>
      {Array.from({ length: rows }).map((_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholder rows have no stable ID
        <tr key={i}>
          {Array.from({ length: cols }).map((_, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: skeleton placeholder cells have no stable ID
            <td key={j} style={{ padding: "14px 16px", borderBottom: `1px solid ${P.borderLt}` }}>
              <div
                style={{
                  height: 12,
                  borderRadius: T.rPill,
                  background: P.sand,
                  width: j === 0 ? "60%" : j === cols - 1 ? "40%" : "80%",
                  animation: "pulse 1.5s ease-in-out infinite",
                }}
              />
            </td>
          ))}
        </tr>
      ))}
    </tbody>
  );
}

const KPI_SKELETON_IDS = ["plans", "students", "ai", "share", "planb", "avg"];

// Skeleton for the KPI card row (6 cards)
export function KPISkeleton({ count = 6 }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${count}, 1fr)`, gap: 16, marginBottom: 20 }}>
      {KPI_SKELETON_IDS.slice(0, count).map((id) => (
        <div
          key={id}
          style={{
            background: P.card,
            borderRadius: T.rCard,
            boxShadow: T.shadowCard,
            padding: "18px 20px",
            height: 84,
            boxSizing: "border-box",
          }}
        >
          <div style={{ height: 10, background: P.sand, borderRadius: T.rPill, width: "55%", marginBottom: 12 }} />
          <div style={{ height: 20, background: P.sand, borderRadius: T.rPill, width: "40%" }} />
        </div>
      ))}
    </div>
  );
}

// ── Inline note (empty / unavailable states) ───────────────────────────────
export function Note({ children }) {
  return (
    <div
      role="note"
      style={{
        padding: "12px 16px",
        marginBottom: 12,
        borderRadius: T.rMd,
        background: P.card,
        boxShadow: T.shadowCard,
        color: P.slate2,
        fontSize: 13,
        lineHeight: 1.5,
      }}
    >
      {children}
    </div>
  );
}

// ── Shared filter/select style ─────────────────────────────────────────────
export const SELECT_STYLE = {
  fontSize: 13,
  fontFamily: FONT,
  color: P.ink,
  background: P.card,
  border: `1px solid ${P.border}`,
  borderRadius: T.rBtn,
  padding: "7px 12px",
  cursor: "pointer",
};

export function ErrorBanner({ message }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 12,
        padding: "14px 16px",
        background: P.redLt,
        borderRadius: T.rCard,
        marginBottom: 20,
      }}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        style={{ flexShrink: 0, marginTop: 1 }}
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="7" stroke={P.red} strokeWidth="1.5" />
        <path d="M8 5v3.5M8 10.5h.01" stroke={P.red} strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <div>
        <div style={{ fontWeight: 600, fontSize: 13, color: P.redDk }}>Error</div>
        <div style={{ fontSize: 13, color: P.redDk, marginTop: 2 }}>{message}</div>
      </div>
    </div>
  );
}
