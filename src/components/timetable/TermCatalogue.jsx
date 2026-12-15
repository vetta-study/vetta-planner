// "All courses" inside the student timetable (timetable spec 2026-10-04 §8
// T6, behind featureFlags.timetableCatalogue): every catalogue course with
// published times in one term, filterable by column (or category), day and
// "Fits my timetable". Tapping a time opens the existing BlockDetailSheet,
// without a group picker. No add-to-plan here, and no "Try" (T4 is not
// built). Reads only what GET /api/timetable already returned.

import { useMemo, useState } from "react";
import { categoryLabel, moduleColumn } from "../../lib/courseHelpers.js";
import { t } from "../../lib/i18n.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import { applyCatalogueFilters, buildCatalogueItems } from "../../lib/timetable/catalogueView.js";
import { fmtMin, WEEKDAYS } from "../../lib/timetable/dates.js";
import { BlockDetailSheet } from "./BlockDetailSheet.jsx";
import { blockSurface, chipStyle, kindLabel } from "./parts.jsx";

// Column for a module-column course (TUM), else its category; labels are
// already localised by tenant hydration.
function groupOf(course) {
  const col = moduleColumn(course);
  if (col) return { key: `col:${col.key}`, label: col.label || col.key };
  if (!course.category) return null;
  return { key: `cat:${course.category}`, label: categoryLabel(course.category) || course.category };
}

// Functions, like everything here that reads P: P is re-coloured at runtime.
const fieldLabel = () => ({
  display: "flex",
  flexDirection: "column",
  gap: 4,
  fontSize: 12,
  color: P.text2,
  minWidth: 0,
});
const selectStyle = () => ({
  minHeight: 44,
  maxWidth: "100%",
  padding: "0 12px",
  borderRadius: T.rBtn,
  border: `1px solid ${P.border}`,
  background: P.card,
  color: P.text,
  fontFamily: bd,
  fontSize: 13,
});

function Filters({ groups, hasColumns, filters, set }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 12 }}>
      {groups.length > 1 ? (
        <label style={fieldLabel()}>
          {hasColumns ? t("Column or category") : t("Category")}
          <select value={filters.group} onChange={(e) => set({ group: e.target.value })} style={selectStyle()}>
            <option value="">{t("All")}</option>
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label style={fieldLabel()}>
        {t("Day")}
        <select
          value={filters.weekday || ""}
          onChange={(e) => set({ weekday: e.target.value ? Number(e.target.value) : null })}
          style={selectStyle()}
        >
          <option value="">{t("All")}</option>
          {[1, 2, 3, 4, 5, 6].map((d) => (
            <option key={d} value={d}>
              {t(WEEKDAYS[d])}
            </option>
          ))}
        </select>
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, fontSize: 13, color: P.text }}>
        <input
          type="checkbox"
          checked={filters.fits}
          onChange={(e) => set({ fits: e.target.checked })}
          style={{ width: 18, height: 18 }}
        />
        {t("Fits my timetable")}
      </label>
    </div>
  );
}

function CourseCard({ item, onOpen }) {
  return (
    <li
      style={{
        listStyle: "none",
        background: P.card,
        borderRadius: T.rCard,
        boxShadow: T.shadowCard,
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "2px 8px" }}>
        <span style={{ fontFamily: hd, fontSize: 14, fontWeight: 700, color: P.ink }}>{item.code}</span>
        <span style={{ fontSize: 13, color: P.text, minWidth: 0, overflowWrap: "anywhere" }}>{item.name}</span>
        {item.inPlan ? (
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: "1px 8px",
              borderRadius: T.rPill,
              border: `1px solid ${P.border}`,
              color: P.text2,
              whiteSpace: "nowrap",
            }}
          >
            {t("In your plan")}
          </span>
        ) : null}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {item.blocks.map((b) => (
          <button
            key={b.id}
            type="button"
            data-code={b.code}
            onClick={() => onOpen(item, b)}
            aria-label={`${item.code} ${kindLabel(b.kind)} ${t(WEEKDAYS[b.weekday])} ${fmtMin(b.startMin)}–${fmtMin(b.endMin)}${b.groupLabel ? ` · ${t("Group {g}", { g: b.groupLabel })}` : ""}`}
            style={{ ...blockSurface(b, false), minHeight: 44, padding: "6px 10px", maxWidth: "100%" }}
          >
            <span className="tum-num" style={{ fontSize: 12, fontWeight: 600, color: P.ink }}>
              {t(WEEKDAYS[b.weekday])} {fmtMin(b.startMin)}–{fmtMin(b.endMin)}
            </span>
            <span style={{ fontSize: 11, color: P.text2 }}>
              {kindLabel(b.kind)}
              {b.groupLabel ? ` · ${b.groupLabel}` : ""}
            </span>
          </button>
        ))}
      </div>
    </li>
  );
}

export function TermCatalogue({ tt, courses }) {
  const terms = useMemo(
    () =>
      [...(tt.published?.terms || [])].sort(
        (a, b) => a.academicYear - b.academicYear || a.catalogueSlot - b.catalogueSlot
      ),
    [tt.published]
  );
  const [termId, setTermId] = useState(() => tt.selectedView?.term.id ?? null);
  const term = terms.find((x) => x.id === termId) || terms[0] || null;
  const [filters, setFilters] = useState({ group: "", weekday: null, fits: false });
  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const [open, setOpen] = useState(null);

  const planView = tt.views.find((v) => v.term.id === term?.id);
  const attended = planView?.entries;
  const attendedExams = planView?.exams;
  // The heavy part (every course's "fits") depends on the plan, not on the
  // filters, so a filter change only re-runs the cheap applyCatalogueFilters.
  const all = useMemo(() => {
    if (!term || !tt.published) return null;
    return buildCatalogueItems({
      term,
      data: tt.published,
      courses: courses || [],
      planCodes: tt.planCodes || new Set(),
      attended: attended || [],
      attendedExams: attendedExams || [],
      groupOf,
    });
  }, [term, tt.published, tt.planCodes, courses, attended, attendedExams]);
  const view = useMemo(() => (all ? applyCatalogueFilters(all, filters) : null), [all, filters]);

  if (!term || !view)
    return <p style={{ margin: 0, fontSize: 14, color: P.text2 }}>{t("No courses in this term yet.")}</p>;
  const hasColumns = view.groups.some((g) => g.key.startsWith("col:"));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      {terms.length > 1 ? (
        <div style={{ display: "flex", gap: 8, overflowX: "auto", minWidth: 0 }}>
          {terms.map((x) => (
            <button
              key={x.id}
              type="button"
              aria-pressed={x.id === term.id}
              onClick={() => setTermId(x.id)}
              style={chipStyle(x.id === term.id)}
            >
              {x.label}
            </button>
          ))}
        </div>
      ) : null}
      <Filters groups={view.groups} hasColumns={hasColumns} filters={filters} set={set} />
      <p style={{ margin: 0, fontSize: 12, color: P.text2 }} aria-live="polite">
        {view.items.length === 1 ? t("{n} course", { n: 1 }) : t("{n} courses", { n: view.items.length })}
      </p>
      {view.items.length ? (
        <ul style={{ margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          {view.items.map((item) => (
            <CourseCard key={item.code} item={item} onOpen={(it, b) => setOpen({ item: it, block: b })} />
          ))}
        </ul>
      ) : (
        <p style={{ margin: 0, fontSize: 14, color: P.text2 }}>{t("No courses match these filters")}</p>
      )}
      {open ? (
        <BlockDetailSheet
          block={open.block}
          view={{ groupOptions: {}, exams: open.item.exams }}
          groups={{}}
          onChooseGroup={() => {}}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}
