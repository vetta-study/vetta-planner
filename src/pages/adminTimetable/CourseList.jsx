// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Course picker for the selected term: only courses offered in the term's
// catalogue slot, plus a "Not in catalogue" tail for any code that already
// has timetable rows but was removed from (or never in) the public catalogue.
//
// Timetable-next T5 (spec §6.5): when the term carries `offerings` (server-side
// featureFlags.archiveOfferings, a term linked to its academic term), each row
// shows the course's offering status in this term, and a course with an
// offering outside its catalogue pattern is listed too. Without `offerings`
// (flag off) or with `offerings: null` (term not linked yet) the list is
// today's.

import { useState } from "react";
import { catalogueSlotOf } from "../../lib/planStructure.js";
import { bd, P, T } from "../../lib/theme.js";

const ROW_STYLE = (active) => ({
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  width: "100%",
  boxSizing: "border-box",
  padding: "8px 10px",
  borderRadius: T.rSm,
  cursor: "pointer",
  background: active ? P.cyanLt : "transparent",
  border: active ? `1px solid ${P.cyanBd}` : "1px solid transparent",
  font: "inherit",
  textAlign: "left",
});

function Badge({ count }) {
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 700,
        color: count === "–" || count === 0 ? P.slate3 : P.slate,
        background: P.bg,
        border: "none",
        borderRadius: T.rSm,
        padding: "1px 7px",
        flexShrink: 0,
      }}
    >
      {count}
    </span>
  );
}

// Text + title carry the status; colour is never the only cue.
const OFFER_MARKERS = {
  confirmed: { label: "Offered", title: "Offering confirmed in this term", color: P.green, bg: P.greenLt },
  planned: { label: "Planned", title: "Offering planned for this term", color: P.slate2, bg: P.bg },
  cancelled: { label: "Cancelled", title: "Offering cancelled in this term", color: P.redDk, bg: P.redLt },
  none: { label: "Not offered", title: "No offering in this term", color: P.slate3, bg: "transparent" },
};

function OfferMarker({ status }) {
  const m = OFFER_MARKERS[status] || OFFER_MARKERS.none;
  return (
    <span
      title={m.title}
      style={{
        fontSize: 10,
        fontWeight: 700,
        color: m.color,
        background: m.bg,
        borderRadius: T.rPill,
        padding: "1px 7px",
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
    >
      {m.label}
    </span>
  );
}

// sessionCounts is keyed `${termId}|${code}` (fix round 1: a plain code key
// showed term A's count on term B after switching terms).
const countKey = (termId, code) => `${termId}|${code}`;

// Before a course has been opened its session count is unknown, except when
// the whole term already reports zero courses with sessions — then every
// badge is 0 (Task 11 decision on the ambiguity list).
function countFor(code, sessionCounts, term) {
  const key = countKey(term.id, code);
  if (sessionCounts.has(key)) return sessionCounts.get(key);
  return term.courseCount === 0 ? 0 : "–";
}

export default function CourseList({ courses, term, slotsPerYear, sessionCounts, selectedCode, onSelect }) {
  const [query, setQuery] = useState("");
  const [withoutTimesOnly, setWithoutTimesOnly] = useState(false);

  // undefined = flag off, null = term not linked: no markers either way.
  const offerings = term.offerings || null;
  const inPattern = (c) =>
    Array.isArray(c.quarters) && c.quarters.some((q) => catalogueSlotOf(q, slotsPerYear, 0) === term.catalogueSlot);
  const offered = courses.filter((c) => inPattern(c) || (offerings != null && Object.hasOwn(offerings, c.code)));

  const q = query.trim().toLowerCase();
  const matches = (c) => !q || c.code.toLowerCase().includes(q) || (c.name || "").toLowerCase().includes(q);

  const filtered = offered.filter((c) => {
    if (!matches(c)) return false;
    if (withoutTimesOnly && countFor(c.code, sessionCounts, term) !== 0) return false;
    return true;
  });

  const catalogueCodes = new Set(courses.map((c) => c.code));
  const termPrefix = `${term.id}|`;
  const orphanCodes = [...sessionCounts.keys()]
    .filter((key) => key.startsWith(termPrefix))
    .map((key) => key.slice(termPrefix.length))
    .filter((code) => !catalogueCodes.has(code));

  return (
    <div>
      <input
        type="search"
        placeholder="Search by code or name…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        style={{
          width: "100%",
          boxSizing: "border-box",
          fontSize: 13,
          fontFamily: bd,
          color: P.ink,
          background: P.card,
          border: `1px solid ${P.border}`,
          borderRadius: T.rMd,
          padding: "7px 10px",
          marginBottom: 8,
        }}
      />
      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: P.slate2, marginBottom: 10 }}>
        <input type="checkbox" checked={withoutTimesOnly} onChange={(e) => setWithoutTimesOnly(e.target.checked)} />
        Without times
      </label>

      <div style={{ maxHeight: "70vh", overflowY: "auto" }}>
        {filtered.length === 0 && (
          <div style={{ fontSize: 12, color: P.slate3, padding: "8px 4px" }}>No courses match.</div>
        )}
        {filtered.map((c) => (
          <button
            key={c.code}
            type="button"
            style={ROW_STYLE(c.code === selectedCode)}
            onClick={() => onSelect(c.code, c.name)}
          >
            <span style={{ minWidth: 0, overflow: "hidden" }}>
              <span style={{ fontFamily: "monospace", fontSize: 12, fontWeight: 600, color: P.ink }}>{c.code}</span>
              <span style={{ fontSize: 12, color: P.slate2, marginLeft: 6 }}>{c.name}</span>
            </span>
            {offerings ? (
              <span style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <OfferMarker status={Object.hasOwn(offerings, c.code) ? offerings[c.code] : undefined} />
                <Badge count={countFor(c.code, sessionCounts, term)} />
              </span>
            ) : (
              <Badge count={countFor(c.code, sessionCounts, term)} />
            )}
          </button>
        ))}

        {orphanCodes.length > 0 && (
          <>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: P.slate3,
                textTransform: "uppercase",
                letterSpacing: 0.4,
                margin: "14px 4px 4px",
              }}
            >
              Not in catalogue
            </div>
            {orphanCodes.map((code) => (
              <button
                key={code}
                type="button"
                style={ROW_STYLE(code === selectedCode)}
                onClick={() => onSelect(code, undefined)}
              >
                <span style={{ fontFamily: "monospace", fontSize: 12, fontWeight: 600, color: P.ink }}>{code}</span>
                <Badge count={countFor(code, sessionCounts, term)} />
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
