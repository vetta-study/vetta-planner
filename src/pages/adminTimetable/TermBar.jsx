// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Term picker + lifecycle controls (edit / publish / draft / delete). One
// filled button per region (DESIGN.md admin rules): Publish/Back to draft.

import { useEffect, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog.jsx";
import { bd, P, T } from "../../lib/theme.js";

const GHOST_BTN = {
  fontSize: 12,
  fontWeight: 600,
  fontFamily: bd,
  padding: "7px 14px",
  borderRadius: T.rBtn,
  border: `1px solid ${P.border}`,
  background: P.card,
  color: P.slate,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

export default function TermBar({ terms, selectedId, onSelect, onNew, onEdit, onStatus, onDelete }) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // The status the admin just asked for, until the reloaded list shows it.
  // Without it the button looked dead for the whole round trip, and a second
  // click could land before the label flipped.
  const [pendingStatus, setPendingStatus] = useState(null);
  const term = terms.find((t) => t.id === selectedId);

  useEffect(() => {
    if (pendingStatus && term?.status === pendingStatus) setPendingStatus(null);
  }, [pendingStatus, term?.status]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the admin switches term
  useEffect(() => setPendingStatus(null), [selectedId]);

  const changeStatus = async () => {
    const next = term.status === "published" ? "draft" : "published";
    setPendingStatus(next);
    if (!(await onStatus(term.id, next))) setPendingStatus(null);
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        flexWrap: "wrap",
        marginBottom: 20,
        paddingBottom: 16,
        borderBottom: `1px solid ${P.borderMd}`,
      }}
    >
      <select
        value={selectedId ?? ""}
        onChange={(e) => onSelect(Number(e.target.value))}
        style={{
          fontSize: 13,
          fontFamily: bd,
          color: P.ink,
          background: P.card,
          border: `1px solid ${P.border}`,
          borderRadius: T.rMd,
          padding: "7px 10px",
          minWidth: 220,
        }}
      >
        {terms.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label} · {t.status === "published" ? "Published" : "Draft"} · {t.courseCount} courses
          </option>
        ))}
      </select>

      <button type="button" style={GHOST_BTN} onClick={onNew}>
        + New term
      </button>

      {term && (
        <>
          <button type="button" style={GHOST_BTN} onClick={() => onEdit(term)}>
            Edit
          </button>

          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: "3px 9px",
              borderRadius: T.rSm,
              background: term.status === "published" ? P.greenLt : P.bg,
              color: term.status === "published" ? P.green : P.text3,
              border: term.status === "published" ? `1px solid ${P.greenBd}` : "1px solid transparent",
              textTransform: "uppercase",
              letterSpacing: 0.4,
            }}
          >
            {term.status === "published" ? "Published" : "Draft"}
          </span>

          <button
            type="button"
            onClick={changeStatus}
            disabled={!!pendingStatus}
            aria-busy={!!pendingStatus}
            style={{
              fontSize: 12,
              fontWeight: 700,
              fontFamily: bd,
              padding: "7px 14px",
              borderRadius: T.rBtn,
              border: "none",
              background: P.cyan,
              color: "#fff",
              cursor: pendingStatus ? "wait" : "pointer",
              opacity: pendingStatus ? 0.7 : 1,
              whiteSpace: "nowrap",
            }}
          >
            {pendingStatus ? "Saving…" : term.status === "published" ? "Back to draft" : "Publish"}
          </button>

          {term.status !== "published" && (
            <button type="button" style={{ ...GHOST_BTN, color: P.redDk }} onClick={() => setConfirmingDelete(true)}>
              Delete
            </button>
          )}
        </>
      )}

      {confirmingDelete && term && (
        <ConfirmDialog
          title="Delete this term?"
          body={`"${term.label}" and every session and exam entered for it will be permanently deleted.`}
          confirmLabel="Delete"
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            onDelete(term.id);
          }}
        />
      )}
    </div>
  );
}
