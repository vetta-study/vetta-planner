// The admin Overview's cards: the "Complete plans" headline, "Needs attention",
// the four figure tiles, the chart card, the k = 5 banner and the skeleton.
// Every definition a card shows comes from src/lib/adminMetrics.js.

import { useState } from "react";
import { Link } from "react-router-dom";
import { blockedStudentsCopy, ADMIN_METRICS as M } from "../../lib/adminMetrics.js";
import { adminPath } from "../../lib/adminNav.js";
import { P, T } from "../../lib/theme.js";
import { WeeklyChart } from "./WeeklyChart.jsx";

const card = (padding) => ({
  background: P.card,
  borderRadius: T.rCard,
  boxShadow: T.shadowCard,
  padding,
  boxSizing: "border-box",
  minWidth: 0,
});

const H2 = { margin: 0, fontSize: 15, fontWeight: 600, color: P.slate2 };
const CAPTION = { fontSize: 12, color: P.slate3, overflowWrap: "anywhere" };
const DASH = "—";
const FEWER = "fewer than 5";

// A status ink on its own ~10% tint (DESIGN.md → Cool mist · Color).
const tint = (ink) => `color-mix(in srgb, ${ink} 10%, transparent)`;

function ecRangeText(ecMin, ecMax) {
  if (ecMin != null && ecMax != null) return `${ecMin}–${ecMax} EC`;
  if (ecMin != null) return `at least ${ecMin} EC`;
  if (ecMax != null) return `up to ${ecMax} EC`;
  return null;
}

export function HeadlineCard({ cohort }) {
  const [showDef, setShowDef] = useState(false);
  const metric = M.completePlans;
  const suppressed = cohort.suppressed;
  const pct = suppressed ? null : cohort.pctComplete;
  const ecText = ecRangeText(cohort.ecMin, cohort.ecMax);

  return (
    <div className="ov-head" style={{ ...card("26px 28px"), display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h2 style={H2}>{metric.label}</h2>
        <button
          type="button"
          className="ov-help"
          aria-label={metric.question}
          aria-expanded={showDef}
          aria-controls="ov-def-complete"
          onClick={() => setShowDef((s) => !s)}
          style={{
            width: 20,
            height: 20,
            padding: 0,
            borderRadius: T.rPill,
            border: `1px solid ${P.border}`,
            background: showDef ? P.bg : P.card,
            color: P.slate3,
            fontFamily: "inherit",
            fontSize: 11,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          ?
        </button>
      </div>
      {showDef && (
        <p id="ov-def-complete" style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: P.slate2 }}>
          {metric.formula}
        </p>
      )}

      <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: "4px 16px" }}>
        <div
          className="ov-big"
          style={{
            fontSize: 64,
            fontWeight: 700,
            letterSpacing: "-0.02em",
            lineHeight: 1,
            color: pct == null ? P.border : P.ink,
          }}
        >
          {pct == null ? DASH : `${pct}%`}
        </div>
        {pct != null && (
          <div style={{ fontSize: 16, color: P.slate2 }}>
            <strong style={{ color: P.ink }}>{cohort.completeStudents}</strong> of {cohort.studentAccounts} students
          </div>
        )}
      </div>

      {pct == null ? (
        <div aria-hidden="true" style={{ height: 12, borderRadius: T.rPill, background: P.sand }} />
      ) : (
        <PlanProgress cohort={cohort} />
      )}

      {/* marginTop auto: the card stretches to "Needs attention"'s height, and
          this line then sits on the card's floor instead of leaving a hole. */}
      <div style={{ marginTop: "auto", fontSize: 13, color: P.slate3 }}>
        {suppressed ? (
          <span>Shown from 5 students with a plan</span>
        ) : (
          ecText && <span>Complete = {ecText} on the student's current plan</span>
        )}
      </div>
    </div>
  );
}

// The headline's bar split three ways, each part named and counted beside it
// so it reads without colour. Widths are shares of all student accounts.
function PlanProgress({ cohort }) {
  const total = Math.max(0, cohort.studentAccounts || 0);
  const complete = Math.max(0, cohort.completeStudents || 0);
  const started = Math.max(0, (cohort.studentsWithPlan || 0) - complete);
  const noPlan = Math.max(0, total - complete - started);
  const parts = [
    { id: "complete", label: "Complete", n: complete, fill: P.brandFill },
    {
      id: "started",
      label: "Started, not complete",
      n: started,
      fill: `color-mix(in srgb, ${P.brandFill} 35%, ${P.card})`,
    },
    { id: "none", label: "No plan yet", n: noPlan, fill: P.sand, outline: true },
  ];
  const share = (n) => (total > 0 ? `${(n / total) * 100}%` : "0%");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div
        aria-hidden="true"
        style={{ display: "flex", gap: 2, height: 12, borderRadius: T.rPill, background: P.sand, overflow: "hidden" }}
      >
        {parts.map((p) => (p.n > 0 ? <div key={p.id} style={{ width: share(p.n), background: p.fill }} /> : null))}
      </div>
      <ul
        aria-label="Students by plan status"
        style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: "6px 20px" }}
      >
        {parts.map((p) => (
          <li key={p.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: P.slate2 }}>
            <span
              aria-hidden="true"
              style={{
                width: 12,
                height: 12,
                borderRadius: 3,
                flexShrink: 0,
                background: p.fill,
                boxShadow: p.outline ? `inset 0 0 0 1px ${P.border}` : "none",
              }}
            />
            <span>
              {p.label} <strong style={{ color: P.ink }}>{p.n}</strong>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CheckIcon() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 24 24"
      fill="none"
      stroke={P.green}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

export function AttentionCard({ items }) {
  return (
    <div className="ov-attn" style={{ ...card("22px 24px"), display: "flex", flexDirection: "column", gap: 6 }}>
      <h2 style={{ ...H2, marginBottom: 8 }}>Needs attention</h2>
      {items.length === 0 ? (
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            padding: "12px 0",
            color: P.slate2,
            fontSize: 14,
          }}
        >
          <CheckIcon />
          <span>Nothing needs you today.</span>
        </div>
      ) : (
        items.map((item) => {
          const warn = item.tone === "warn";
          return (
            <Link
              key={item.id}
              to={item.href}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                minHeight: 44,
                boxSizing: "border-box",
                padding: "8px 12px",
                borderRadius: T.rMd,
                background: warn ? tint(P.warn) : "transparent",
                color: P.ink,
                textDecoration: "none",
              }}
            >
              <span style={{ minWidth: 34, fontSize: 17, fontWeight: 700, color: warn ? P.warn : P.ink }}>
                {item.count}
              </span>
              <span style={{ flex: 1, fontSize: 14 }}>{item.label}</span>
              <span aria-hidden="true" style={{ color: P.slate3 }}>
                ›
              </span>
            </Link>
          );
        })
      )}
    </div>
  );
}

function Tile({ to, label, value, unit, caption, title }) {
  const style = {
    ...card("18px 20px"),
    display: "flex",
    flexDirection: "column",
    gap: 8,
    color: P.ink,
    textDecoration: "none",
  };
  const body = (
    <>
      <span style={{ fontSize: 13, fontWeight: 600, color: P.slate2 }}>{label}</span>
      <span
        className="ov-tile-value"
        style={{ fontSize: 28, fontWeight: 700, color: value === DASH ? P.border : P.ink, overflowWrap: "anywhere" }}
      >
        {value}
        {unit && <span style={{ fontSize: 15, fontWeight: 500, color: P.slate3 }}> {unit}</span>}
      </span>
      {caption && <span style={CAPTION}>{caption}</span>}
    </>
  );
  return to ? (
    <Link to={to} title={title} style={style}>
      {body}
    </Link>
  ) : (
    <div title={title} style={style}>
      {body}
    </div>
  );
}

const studentsUnit = (n) => (n === 1 ? "student" : "students");

export function TileRow({ slug, cohort, tiles, rangePhrase }) {
  const students = adminPath(slug, "students");
  const courses = adminPath(slug, "courses");

  const blocked = blockedStudentsCopy(cohort.hasPpdBand);

  if (cohort.suppressed || !tiles) {
    return (
      <section aria-label="Cohort figures" className="ov-tiles">
        {[M.activeStudents, { ...M.blockedStudents, formula: blocked.formula }, M.topModule, M.aiStudents].map((m) => (
          <Tile key={m.label} label={m.label} value={DASH} caption={FEWER} title={m.formula} />
        ))}
      </section>
    );
  }

  const top = tiles.topModule;
  return (
    <section aria-label="Cohort figures" className="ov-tiles">
      <Tile
        to={students}
        label={M.activeStudents.label}
        title={M.activeStudents.formula}
        value={tiles.activeStudents ?? DASH}
        unit={tiles.activeStudents == null ? null : `/ ${cohort.studentAccounts}`}
        caption={rangePhrase}
      />
      <Tile
        to={students}
        label={M.blockedStudents.label}
        title={blocked.formula}
        value={tiles.blockedStudents ?? DASH}
        unit={tiles.blockedStudents == null ? null : studentsUnit(tiles.blockedStudents)}
        caption={blocked.caption}
      />
      <Tile
        to={courses}
        label={M.topModule.label}
        title={M.topModule.formula}
        value={top ? top.code : DASH}
        unit={top ? `${top.students} ${studentsUnit(top.students)}` : null}
        caption={
          top ? `${top.name} · ${tiles.modulesInDemand ?? 0} modules in demand` : "no module is on 5 or more plans yet"
        }
      />
      <Tile
        to={courses}
        label={M.aiStudents.label}
        title={M.aiStudents.formula}
        value={tiles.aiStudents ?? DASH}
        unit={tiles.aiStudents == null ? null : studentsUnit(tiles.aiStudents)}
        caption={`${M.aiStudents.caption} · ${rangePhrase}`}
      />
    </section>
  );
}

export function ChartCard({ weeks, suppressed }) {
  const metric = M.weeklyActive;
  const empty = suppressed || !weeks?.some((w) => w.students != null);
  if (empty) {
    return (
      <section
        aria-label={metric.label}
        style={{
          border: `1.5px dashed ${P.border}`,
          borderRadius: T.rCard,
          padding: "36px 20px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 6,
          textAlign: "center",
          color: P.slate2,
          fontSize: 13,
        }}
      >
        <strong style={{ fontSize: 14, color: P.ink }}>{metric.label}</strong>
        <span>The chart starts after the first full week with 5 or more active students.</span>
      </section>
    );
  }
  return (
    <section style={{ ...card("20px 24px"), display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: "2px 12px" }}>
        <h2 style={H2}>{metric.label}</h2>
        <span style={CAPTION}>{metric.caption}</span>
      </div>
      <WeeklyChart weeks={weeks} />
    </section>
  );
}

export function SuppressedBanner() {
  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 14,
        background: P.card,
        border: `1px solid ${P.borderMd}`,
        borderRadius: T.rCard,
        padding: "16px 20px",
      }}
    >
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke={P.brandFill}
        strokeWidth="1.8"
        strokeLinecap="round"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v5M12 16.5v.5" />
      </svg>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <strong style={{ fontSize: 14, color: P.ink }}>Figures appear once at least 5 students have a plan.</strong>
        <span style={{ fontSize: 13, color: P.slate2 }}>
          Fewer than 5 have started so far. Smaller groups stay hidden to protect individual students.
        </span>
      </div>
    </div>
  );
}

function Bar({ width, height = 12 }) {
  return (
    <div
      style={{
        width,
        height,
        borderRadius: T.rPill,
        background: P.sand,
        animation: "pulse 1.5s ease-in-out infinite",
      }}
    />
  );
}

const SKELETON_TILES = ["active", "blocked", "module", "ai"];

export function OverviewSkeleton() {
  return (
    <div aria-busy="true" style={{ display: "contents" }}>
      <div className="ov-row1">
        <div className="ov-head" style={{ ...card("26px 28px"), display: "flex", flexDirection: "column", gap: 16 }}>
          <Bar width="30%" />
          <Bar width="45%" height={48} />
          <Bar width="100%" height={10} />
        </div>
        <div className="ov-attn" style={{ ...card("22px 24px"), display: "flex", flexDirection: "column", gap: 14 }}>
          <Bar width="40%" />
          <Bar width="90%" />
          <Bar width="80%" />
        </div>
      </div>
      <div className="ov-tiles">
        {SKELETON_TILES.map((id) => (
          <div key={id} style={{ ...card("18px 20px"), display: "flex", flexDirection: "column", gap: 12 }}>
            <Bar width="60%" />
            <Bar width="40%" height={24} />
          </div>
        ))}
      </div>
      <div style={{ ...card("20px 24px"), height: 210 }}>
        <Bar width="25%" />
      </div>
    </div>
  );
}
