// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// "All courses" tab of the admin Timetable page (timetable spec 2026-10-04
// §8 T6, v0): every session of the selected term in one filterable table, a
// day x hour load strip, the "no times yet" list, and the CSV download in
// the importer's format. Read-only; editing stays in the Editor tab. Only
// rendered when featureFlags.timetableCatalogue is on (the endpoint 404s
// otherwise). English only, like every admin page.

import { useEffect, useMemo, useState } from "react";
import { AdminTable, Note, SELECT_STYLE, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { Section } from "../../components/adminCharts.jsx";
import { apiFetch } from "../../lib/apiFetch.js";
import { bd, P, T } from "../../lib/theme.js";
import { KINDS } from "../../lib/timetable/attended.js";
import { fmtMin, WEEKDAYS } from "../../lib/timetable/dates.js";

const ALL = "";
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const weeksText = (weeks) => (Array.isArray(weeks) && weeks.length ? weeks.join(", ") : "All");

// One table row per session, carrying its course's fields for the filters.
function sessionRows(courses) {
  return courses.flatMap((c) => c.sessions.map((s) => ({ ...s, course: c })));
}

function matches(row, f) {
  const c = row.course;
  if (f.query) {
    const q = f.query.toLowerCase();
    if (!c.code.toLowerCase().includes(q) && !(c.name || "").toLowerCase().includes(q)) return false;
  }
  if (f.column && !c.columns.includes(f.column)) return false;
  if (f.category && c.category !== f.category) return false;
  if (f.kind && row.kind !== f.kind) return false;
  if (f.weekday && row.weekday !== Number(f.weekday)) return false;
  return true;
}

function FilterSelect({ label, value, onChange, options }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: P.slate2 }}>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} style={SELECT_STYLE}>
        <option value={ALL}>All</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Filters({ filters, set, columnOptions, categoryOptions }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 12, marginBottom: 12 }}>
      <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: P.slate2 }}>
        Search
        <input
          type="search"
          placeholder="Code or name…"
          value={filters.query}
          onChange={(e) => set({ query: e.target.value })}
          style={{ ...SELECT_STYLE, cursor: "text", minWidth: 180 }}
        />
      </label>
      {columnOptions.length > 0 && (
        <FilterSelect
          label="Column"
          value={filters.column}
          onChange={(v) => set({ column: v })}
          options={columnOptions}
        />
      )}
      <FilterSelect
        label="Category"
        value={filters.category}
        onChange={(v) => set({ category: v })}
        options={categoryOptions}
      />
      <FilterSelect
        label="Kind"
        value={filters.kind}
        onChange={(v) => set({ kind: v })}
        options={KINDS.map((k) => ({ value: k, label: cap(k) }))}
      />
      <FilterSelect
        label="Day"
        value={filters.weekday}
        onChange={(v) => set({ weekday: v })}
        options={[1, 2, 3, 4, 5, 6].map((d) => ({ value: String(d), label: WEEKDAYS[d] }))}
      />
    </div>
  );
}

function SessionTable({ rows, columnLabel, categoryLabel }) {
  if (!rows.length) return <Note>No sessions match these filters.</Note>;
  return (
    <AdminTable style={{ marginBottom: 20 }}>
      <thead>
        <tr>
          {["Code", "Name", "Category / column", "Kind", "Group", "Day", "Time", "Weeks", "Room"].map((h) => (
            <th key={h} style={TH_STYLE}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td style={{ ...TD_STYLE, fontWeight: 600, color: P.ink, whiteSpace: "nowrap" }} className="tum-num">
              {r.course.code}
            </td>
            <td style={TD_STYLE}>{r.course.name}</td>
            <td style={TD_STYLE}>
              {[categoryLabel(r.course.category), ...r.course.columns.map(columnLabel)].filter(Boolean).join(" · ")}
            </td>
            <td style={TD_STYLE}>{cap(r.kind)}</td>
            <td style={TD_STYLE}>{r.groupLabel || "–"}</td>
            <td style={TD_STYLE}>{WEEKDAYS[r.weekday]}</td>
            <td style={{ ...TD_STYLE, whiteSpace: "nowrap" }} className="tum-num">
              {fmtMin(r.startMin)}–{fmtMin(r.endMin)}
            </td>
            <td style={TD_STYLE}>{weeksText(r.weeks)}</td>
            <td style={TD_STYLE}>{r.room || "–"}</td>
          </tr>
        ))}
      </tbody>
    </AdminTable>
  );
}

// Day x hour grid of weekly sessions (the API's `load`), shaded by count.
// Cells always carry the number, so colour is never the only cue.
function LoadStrip({ load }) {
  if (!load.length) return null;
  const hours = load.map((c) => c.hour);
  const from = Math.min(...hours);
  const to = Math.max(...hours);
  const days = [1, 2, 3, 4, 5, 6].filter((d) => d <= 5 || load.some((c) => c.weekday === d));
  const max = Math.max(...load.map((c) => c.sessions));
  const count = new Map(load.map((c) => [`${c.weekday}|${c.hour}`, c.sessions]));
  const cols = [];
  for (let h = from; h <= to; h++) cols.push(h);
  const cell = { padding: "4px 6px", fontSize: 11, textAlign: "center", minWidth: 28 };
  return (
    <div style={{ overflowX: "auto" }}>
      <table aria-label="Sessions per day and hour" style={{ borderCollapse: "separate", borderSpacing: 2 }}>
        <thead>
          <tr>
            <th style={{ ...cell, color: P.slate3 }} />
            {cols.map((h) => (
              <th key={h} scope="col" style={{ ...cell, color: P.slate3, fontWeight: 500 }} className="tum-num">
                {String(h).padStart(2, "0")}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d}>
              <th scope="row" style={{ ...cell, color: P.slate2, fontWeight: 600, textAlign: "left" }}>
                {WEEKDAYS[d]}
              </th>
              {cols.map((h) => {
                const n = count.get(`${d}|${h}`) || 0;
                const pct = n ? Math.round(12 + (68 * n) / max) : 0;
                return (
                  <td
                    key={h}
                    className="tum-num"
                    style={{
                      ...cell,
                      borderRadius: T.rSm,
                      color: pct > 50 ? "#fff" : n ? P.ink : P.slate3,
                      background: n ? `color-mix(in srgb, ${P.brandFill} ${pct}%, transparent)` : P.bg,
                    }}
                  >
                    {n || ""}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Uncovered({ list, categoryLabel }) {
  if (!list.length)
    return <div style={{ fontSize: 13, color: P.slate2 }}>Every course offered this term has times.</div>;
  return (
    <ul style={{ margin: 0, padding: 0, listStyle: "none", columns: "260px", columnGap: 24 }}>
      {list.map((c) => (
        <li key={c.code} style={{ fontSize: 13, padding: "3px 0", breakInside: "avoid" }}>
          <span className="tum-num" style={{ fontWeight: 600, color: P.ink }}>
            {c.code}
          </span>{" "}
          <span style={{ color: P.slate2 }}>{c.name}</span>
          {c.category ? <span style={{ color: P.slate3 }}> · {categoryLabel(c.category)}</span> : null}
        </li>
      ))}
    </ul>
  );
}

const EMPTY_FILTERS = { query: "", column: ALL, category: ALL, kind: ALL, weekday: ALL };

function useCatalogue(slug, termId, getToken) {
  const [state, setState] = useState({ data: null, error: null });
  // biome-ignore lint/correctness/useExhaustiveDependencies: getToken is a stable Clerk function
  useEffect(() => {
    let cancelled = false;
    setState({ data: null, error: null });
    apiFetch(`/api/admin/timetable-catalogue?tenant=${encodeURIComponent(slug)}&termId=${termId}`, { getToken })
      .then((data) => !cancelled && setState({ data, error: null }))
      .catch((err) => !cancelled && setState({ data: null, error: err.message }));
    return () => {
      cancelled = true;
    };
  }, [slug, termId]);
  return state;
}

// The export sits behind admin auth, so it is fetched with the bearer token
// and handed to the browser as a blob (AdminCurriculum's demand CSV pattern).
async function downloadCsv({ slug, term, column, getToken }) {
  const token = await getToken();
  const qs = `tenant=${encodeURIComponent(slug)}&termId=${term.id}&format=csv${column ? `&column=${encodeURIComponent(column)}` : ""}`;
  const res = await fetch(`/api/admin/timetable-catalogue?${qs}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = `vetta-timetable-${slug}-${term.label.replace(/[^A-Za-z0-9]+/g, "-")}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function AllCourses({ slug, term, getToken, moduleColumns = [], categoryLabels = {} }) {
  const { data, error } = useCatalogue(slug, term.id, getToken);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState(null);
  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));

  const columnLabel = (code) => moduleColumns.find((c) => c.track === code)?.label || code;
  const categoryLabel = (cat) => (cat ? categoryLabels[cat] || cat : "");

  const courses = data?.courses || [];
  const rows = useMemo(() => sessionRows(courses), [courses]);
  const shown = rows.filter((r) => matches(r, filters));
  const columnOptions = [...new Set(courses.flatMap((c) => c.columns))]
    .sort()
    .map((code) => ({ value: code, label: columnLabel(code) }));
  const categoryOptions = [...new Set(courses.map((c) => c.category).filter(Boolean))]
    .sort()
    .map((cat) => ({ value: cat, label: categoryLabel(cat) }));

  const download = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      await downloadCsv({ slug, term, column: filters.column, getToken });
    } catch (err) {
      setDownloadError(err.message);
    } finally {
      setDownloading(false);
    }
  };

  if (error) return <div style={{ fontSize: 13, color: P.redDk }}>Could not load the timetable: {error}</div>;
  if (!data) return <div style={{ fontSize: 13, color: P.slate3 }}>Loading…</div>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
      <div
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}
      >
        <div style={{ fontSize: 13, color: P.slate2 }}>
          {courses.length} courses with times · {rows.length} weekly sessions
          {data.term.status === "draft" ? " · draft, not visible to students" : ""}
        </div>
        <button
          type="button"
          onClick={download}
          disabled={downloading}
          style={{
            fontSize: 13,
            fontWeight: 600,
            fontFamily: bd,
            padding: "8px 16px",
            borderRadius: T.rBtn,
            border: `1px solid ${P.border}`,
            background: P.card,
            color: P.ink,
            cursor: downloading ? "default" : "pointer",
          }}
        >
          {downloading ? "Preparing…" : "Download CSV (import format)"}
        </button>
      </div>
      {downloadError && <div style={{ fontSize: 12, color: P.redDk }}>{downloadError}</div>}

      <div>
        <Filters filters={filters} set={set} columnOptions={columnOptions} categoryOptions={categoryOptions} />
        <SessionTable rows={shown} columnLabel={columnLabel} categoryLabel={categoryLabel} />
      </div>

      <Section
        title="Load by day and hour"
        subtitle="Weekly sessions meeting in each clock hour, all courses of the term"
        help={
          "Source: every session of this term on the timetable, drafts included.\n\nEach cell counts weekly sessions (a lecture slot, a tutorial group) that meet during that clock hour — a 09:45–11:15 session counts at 9, 10 and 11. It counts sessions, not students and not individual dates: alternate-week sessions count every week."
        }
      >
        <LoadStrip load={data.load} />
      </Section>

      <Section
        title={`No times yet (${data.uncovered.length})`}
        subtitle="Catalogue courses offered in this term's slot that have no session in it"
        help={
          "Source: the course catalogue's offered terms (the term's slot) compared with the sessions entered for this term. Retired courses are left out. A course listed here may still have exam dates."
        }
      >
        <Uncovered list={data.uncovered} categoryLabel={categoryLabel} />
      </Section>
    </div>
  );
}
