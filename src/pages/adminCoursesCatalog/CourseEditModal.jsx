// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { ErrorBanner } from "../../components/AdminShell.jsx";
import { bd, hd, P, T } from "../../lib/theme.js";

const FIELD_LABEL_STYLE = {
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

const TEXTAREA_STYLE = { ...INPUT_STYLE, minHeight: 64, resize: "vertical", fontFamily: bd };

function Field({ label, children }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <span style={FIELD_LABEL_STYLE}>{label}</span>
      {children}
    </div>
  );
}

export default function CourseEditModal({ draft, setDraft, onSave, onCancel, saving, error, placementOptions }) {
  if (!draft) return null;
  const set = (key) => (e) => setDraft({ ...draft, [key]: e.target.value });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: modal backdrop — close on outside click
    <div
      role="presentation"
      onClick={onCancel}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: "rgba(12,35,64,0.55)",
        zIndex: 2000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Modify course"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={{
          background: P.card,
          borderRadius: T.rModal,
          width: "min(640px, 100%)",
          maxHeight: "88vh",
          overflowY: "auto",
          padding: "28px 32px",
          boxShadow: T.shadowModal,
        }}
      >
        <h2 style={{ fontSize: 18, fontWeight: 700, color: P.navy, fontFamily: hd, marginBottom: 18 }}>
          Modify course {draft.code}
        </h2>

        {error && <ErrorBanner message={error} />}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
          <Field label="Code">
            <input value={draft.code} onChange={set("code")} style={INPUT_STYLE} />
          </Field>
          <Field label="EC">
            <input type="number" value={draft.ec} onChange={set("ec")} style={INPUT_STYLE} />
          </Field>
        </div>

        <Field label="Name">
          <input value={draft.name} onChange={set("name")} style={INPUT_STYLE} />
        </Field>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0 16px" }}>
          <Field label="Planner pill">
            <select value={draft.placement} onChange={set("placement")} style={INPUT_STYLE}>
              {placementOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Quarters (e.g. 1,2)">
            <input value={draft.quarters} onChange={set("quarters")} placeholder="1,2" style={INPUT_STYLE} />
          </Field>
          <Field label="Span">
            <input type="number" value={draft.span} onChange={set("span")} style={INPUT_STYLE} />
          </Field>
        </div>

        <Field label="Prerequisites — course codes (comma-separated)">
          <input value={draft.prereqs} onChange={set("prereqs")} placeholder="AE1200,AE1201" style={INPUT_STYLE} />
        </Field>

        <Field label="Description">
          <textarea value={draft.desc} onChange={set("desc")} style={TEXTAREA_STYLE} />
        </Field>

        <Field label="Assessment method">
          <textarea value={draft.assessment} onChange={set("assessment")} style={TEXTAREA_STYLE} />
        </Field>

        <Field label="Expected prior knowledge">
          <textarea value={draft.expectedKnowledge} onChange={set("expectedKnowledge")} style={TEXTAREA_STYLE} />
        </Field>

        <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 20, cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={draft.regRequired}
            onChange={(e) => setDraft({ ...draft, regRequired: e.target.checked })}
          />
          <span style={{ fontSize: 12, fontWeight: 600, color: P.slate, fontFamily: bd }}>Registration required</span>
        </label>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            style={{
              fontSize: 12,
              fontWeight: 600,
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
            type="button"
            onClick={onSave}
            disabled={saving}
            style={{
              fontSize: 12,
              fontWeight: 700,
              padding: "8px 16px",
              borderRadius: T.rBtn,
              border: "none",
              background: P.cyan,
              color: "#fff",
              cursor: saving ? "not-allowed" : "pointer",
              opacity: saving ? 0.6 : 1,
            }}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
