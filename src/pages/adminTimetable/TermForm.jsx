// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Create/edit form for one teaching term. Client-side validation reuses the
// same normalizeTerm the API runs, so a bad value never round-trips to the
// server just to bounce back as a 400.

import { useState } from "react";
import { ErrorBanner } from "../../components/AdminShell.jsx";
import { bd, P, T } from "../../lib/theme.js";
import { normalizeTerm, TIMEZONES } from "../../lib/timetable/rows.js";

const LABEL_STYLE = {
  fontSize: 12,
  fontWeight: 600,
  color: P.slate,
  fontFamily: bd,
  marginBottom: 4,
  display: "block",
};
const INPUT_STYLE = {
  width: "100%",
  fontSize: 13,
  fontFamily: bd,
  color: P.ink,
  background: P.bg,
  border: `1px solid ${P.border}`,
  borderRadius: T.rMd,
  padding: "7px 10px",
  boxSizing: "border-box",
};

function Field({ label, children }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <span style={LABEL_STYLE}>{label}</span>
      {children}
    </div>
  );
}

function slotLabel(n, slotsPerYear) {
  if (slotsPerYear === 2) return n === 1 ? "Slot 1 (WiSe)" : "Slot 2 (SoSe)";
  return `Q${n}`;
}

function emptyValues() {
  return {
    label: "",
    academicYear: new Date().getFullYear(),
    catalogueSlot: 1,
    lectureStart: "",
    lectureEnd: "",
    timezone: TIMEZONES[0],
    holidays: [],
  };
}

export default function TermForm({ initial, slotsPerYear, onSubmit, onCancel, busy }) {
  const [values, setValues] = useState(() =>
    initial
      ? {
          label: initial.label || "",
          academicYear: initial.academicYear,
          catalogueSlot: initial.catalogueSlot,
          lectureStart: initial.lectureStart || "",
          lectureEnd: initial.lectureEnd || "",
          timezone: initial.timezone || TIMEZONES[0],
          holidays: Array.isArray(initial.holidays) ? initial.holidays.map((h) => ({ ...h })) : [],
        }
      : emptyValues()
  );
  const [error, setError] = useState(null);

  const set = (key) => (e) => setValues((v) => ({ ...v, [key]: e.target.value }));

  const setHoliday = (i, key) => (e) => {
    setValues((v) => {
      const holidays = v.holidays.map((h, idx) => (idx === i ? { ...h, [key]: e.target.value } : h));
      return { ...v, holidays };
    });
  };
  const addHoliday = () => setValues((v) => ({ ...v, holidays: [...v.holidays, { from: "", to: "", label: "" }] }));
  const removeHoliday = (i) => setValues((v) => ({ ...v, holidays: v.holidays.filter((_, idx) => idx !== i) }));

  const handleSubmit = (e) => {
    e.preventDefault();
    const raw = {
      ...values,
      academicYear: Number(values.academicYear),
      catalogueSlot: Number(values.catalogueSlot),
    };
    const r = normalizeTerm(raw, slotsPerYear);
    if (r.error) {
      setError(r.error);
      return;
    }
    setError(null);
    onSubmit(r.value);
  };

  return (
    <form onSubmit={handleSubmit}>
      {error && <ErrorBanner message={error} />}

      <Field label="Label">
        <input value={values.label} onChange={set("label")} placeholder="WiSe 2026/27" style={INPUT_STYLE} />
      </Field>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <Field label="Academic year">
          <input type="number" value={values.academicYear} onChange={set("academicYear")} style={INPUT_STYLE} />
        </Field>
        <Field label="Slot">
          <select value={values.catalogueSlot} onChange={set("catalogueSlot")} style={INPUT_STYLE}>
            {Array.from({ length: slotsPerYear }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {slotLabel(n, slotsPerYear)}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <Field label="Lecture start">
          <input type="date" value={values.lectureStart} onChange={set("lectureStart")} style={INPUT_STYLE} />
        </Field>
        <Field label="Lecture end">
          <input type="date" value={values.lectureEnd} onChange={set("lectureEnd")} style={INPUT_STYLE} />
        </Field>
      </div>

      <Field label="Timezone">
        <select value={values.timezone} onChange={set("timezone")} style={INPUT_STYLE}>
          {TIMEZONES.map((tz) => (
            <option key={tz} value={tz}>
              {tz}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Holidays">
        {values.holidays.map((h, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: holiday rows have no stable id before save
          <div key={i} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
            <input type="date" value={h.from || ""} onChange={setHoliday(i, "from")} style={INPUT_STYLE} />
            <input type="date" value={h.to || ""} onChange={setHoliday(i, "to")} style={INPUT_STYLE} />
            <input
              value={h.label || ""}
              onChange={setHoliday(i, "label")}
              placeholder="Label (optional)"
              style={INPUT_STYLE}
            />
            <button
              type="button"
              aria-label="Remove holiday"
              onClick={() => removeHoliday(i)}
              style={{
                flexShrink: 0,
                fontSize: 13,
                fontWeight: 700,
                border: "none",
                background: "transparent",
                color: P.slate3,
                cursor: "pointer",
                padding: "2px 6px",
              }}
            >
              ✕
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={addHoliday}
          style={{
            fontSize: 12,
            fontWeight: 600,
            fontFamily: bd,
            padding: "6px 12px",
            borderRadius: T.rBtn,
            border: `1px solid ${P.border}`,
            background: P.card,
            color: P.slate,
            cursor: "pointer",
          }}
        >
          + Add holiday
        </button>
      </Field>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          style={{
            fontSize: 13,
            fontWeight: 600,
            fontFamily: bd,
            padding: "8px 16px",
            borderRadius: T.rBtn,
            border: `1px solid ${P.border}`,
            background: P.card,
            color: P.slate,
            cursor: "pointer",
          }}
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={busy}
          style={{
            fontSize: 13,
            fontWeight: 700,
            fontFamily: bd,
            padding: "8px 16px",
            borderRadius: T.rBtn,
            border: "none",
            background: P.cyan,
            color: "#fff",
            cursor: busy ? "not-allowed" : "pointer",
            opacity: busy ? 0.6 : 1,
          }}
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}
