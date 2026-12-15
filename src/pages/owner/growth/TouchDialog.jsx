import { useState } from "react";
import { P } from "../../../lib/theme.js";
import { Field, INPUT_STYLE, STAGES } from "./fields.jsx";

// Outcome-capture dialog for "Log touch" — appends a dated note (mirroring
// api/growth-intake.js's noteBlock format) instead of replacing notes
// wholesale, and can move next-action/due/stage in the same step.
export default function TouchDialog({ lead, onSubmit, onCancel, saving }) {
  const [outcome, setOutcome] = useState("");
  const [nextAction, setNextAction] = useState(lead.nextAction || "");
  const [nextActionDue, setNextActionDue] = useState(lead.nextActionDue ? String(lead.nextActionDue).slice(0, 10) : "");
  const [stage, setStage] = useState(lead.stage);

  function preset(days) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + days);
    setNextActionDue(d.toISOString().slice(0, 10));
  }

  return (
    <div style={{ border: `1px solid ${P.borderMd}`, borderRadius: 7, padding: "14px 16px", marginBottom: 12 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: P.ink, marginBottom: 8 }}>Log touch: {lead.org}</div>
      <Field id="td-outcome" label="What happened">
        {(id) => (
          <textarea
            id={id}
            style={{ ...INPUT_STYLE, minHeight: 50, resize: "vertical", marginBottom: 10 }}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
            placeholder="e.g. Replied — wants a demo in September"
            maxLength={2000}
          />
        )}
      </Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 8 }}>
        <Field id="td-next-action" label="Next action">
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
        <Field id="td-stage" label="Stage">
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
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 12 }}>
        <div style={{ flex: 1 }}>
          <Field id="td-due" label="Due">
            {(id) => (
              <input
                id={id}
                style={{ ...INPUT_STYLE, width: "auto" }}
                type="date"
                value={nextActionDue}
                onChange={(e) => setNextActionDue(e.target.value)}
              />
            )}
          </Field>
        </div>
        {[
          [3, "+3d"],
          [7, "+1w"],
          [14, "+2w"],
        ].map(([days, label]) => (
          <button
            key={days}
            type="button"
            onClick={() => preset(days)}
            style={{
              fontSize: 11,
              padding: "5px 8px",
              borderRadius: 4,
              border: `1px solid ${P.borderMd}`,
              background: P.card,
              color: P.slate2,
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          disabled={saving}
          onClick={() => onSubmit({ outcome: outcome.trim(), nextAction, nextActionDue: nextActionDue || null, stage })}
          style={{
            fontSize: 12,
            padding: "6px 14px",
            borderRadius: 5,
            border: "none",
            background: P.green,
            color: "#fff",
            fontWeight: 600,
            cursor: saving ? "not-allowed" : "pointer",
            opacity: saving ? 0.6 : 1,
          }}
        >
          {saving ? "Saving…" : "Save touch"}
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
