import { useState } from "react";
import { P } from "../../../lib/theme.js";
import { Field, INPUT_STYLE, SOURCES, STAGES } from "./fields.jsx";

// Lead create/edit form. `handleLeadSave` (api/owner/growth.js) writes every
// column unconditionally on every save, so this form is always seeded from
// the FULL lead row (never a partial) — a patch-style save would silently
// NULL out fields the user isn't currently editing.
export default function LeadForm({ initial, onSubmit, onCancel, saving }) {
  const [org, setOrg] = useState(initial.org || "");
  const [contactName, setContactName] = useState(initial.contactName || "");
  const [email, setEmail] = useState(initial.email || "");
  const [role, setRole] = useState(initial.role || "");
  const [source, setSource] = useState(initial.source || "manual");
  const [stage, setStage] = useState(initial.stage || "prospect");
  const [notes, setNotes] = useState(initial.notes || "");
  const [nextAction, setNextAction] = useState(initial.nextAction || "");
  const [nextActionDue, setNextActionDue] = useState(
    initial.nextActionDue ? String(initial.nextActionDue).slice(0, 10) : ""
  );

  return (
    <div style={{ border: `1px solid ${P.borderMd}`, borderRadius: 7, padding: "14px 16px", marginBottom: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
        <Field id="lf-org" label="Organisation *">
          {(id) => (
            <input id={id} style={INPUT_STYLE} value={org} onChange={(e) => setOrg(e.target.value)} maxLength={255} />
          )}
        </Field>
        <Field id="lf-stage" label="Stage">
          {(id) => (
            <select id={id} style={INPUT_STYLE} value={stage} onChange={(e) => setStage(e.target.value)}>
              {STAGES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field id="lf-contact" label="Contact name">
          {(id) => (
            <input
              id={id}
              style={INPUT_STYLE}
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              maxLength={255}
            />
          )}
        </Field>
        <Field id="lf-role" label="Role">
          {(id) => (
            <input id={id} style={INPUT_STYLE} value={role} onChange={(e) => setRole(e.target.value)} maxLength={255} />
          )}
        </Field>
        <Field id="lf-email" label="Email">
          {(id) => (
            <input
              id={id}
              style={INPUT_STYLE}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={255}
            />
          )}
        </Field>
        <Field id="lf-source" label="Source">
          {(id) => (
            <select id={id} style={INPUT_STYLE} value={source} onChange={(e) => setSource(e.target.value)}>
              {SOURCES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field id="lf-next-action" label="Next action">
          {(id) => (
            <input
              id={id}
              style={INPUT_STYLE}
              value={nextAction}
              onChange={(e) => setNextAction(e.target.value)}
              maxLength={500}
            />
          )}
        </Field>
        <Field id="lf-next-due" label="Next action due">
          {(id) => (
            <input
              id={id}
              style={INPUT_STYLE}
              type="date"
              value={nextActionDue}
              onChange={(e) => setNextActionDue(e.target.value)}
            />
          )}
        </Field>
      </div>
      <Field id="lf-notes" label="Notes">
        {(id) => (
          <textarea
            id={id}
            style={{ ...INPUT_STYLE, minHeight: 60, resize: "vertical", marginBottom: 12 }}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={5000}
          />
        )}
      </Field>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          disabled={saving || !org.trim()}
          onClick={() =>
            onSubmit({
              id: initial.id,
              org: org.trim(),
              contactName,
              email,
              role,
              source,
              stage,
              notes,
              nextAction,
              nextActionDue: nextActionDue || null,
            })
          }
          style={{
            fontSize: 12,
            padding: "6px 14px",
            borderRadius: 5,
            border: "none",
            background: P.green,
            color: "#fff",
            fontWeight: 600,
            cursor: saving || !org.trim() ? "not-allowed" : "pointer",
            opacity: saving || !org.trim() ? 0.6 : 1,
          }}
        >
          {saving ? "Saving…" : initial.id ? "Save changes" : "Add lead"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          style={{
            fontSize: 12,
            padding: "6px 14px",
            borderRadius: 5,
            border: `1px solid ${P.borderMd}`,
            background: "transparent",
            color: P.slate2,
            cursor: "pointer",
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
