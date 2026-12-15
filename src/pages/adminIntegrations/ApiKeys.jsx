// "API keys" tab of Settings › Integrations (docs/integrations/03-spec.md §I4.6):
// the tenant's keys for the public read API (/api/v1), "Create key" (label,
// scopes, optional expiry) showing the new key exactly once, and "Revoke".
// Shown with featureFlags.publicApi; "Create key" only with featureFlags.integrations
// too (the server 404s a create otherwise), while list and revoke always answer
// the admin (a leaked key stays revocable, also via `node scripts/api-key.mjs revoke`).
// The key lives only in this component's state until "Done".

import { useState } from "react";
import { AdminTable, ErrorBanner, Pill, TableHead, TD_STYLE } from "../../components/AdminShell.jsx";
import { useAdminFetch } from "../../hooks/useAdminFetch.js";
import { apiFetch } from "../../lib/apiFetch.js";
import { bd, P, T } from "../../lib/theme.js";
import { DISABLED, FILLED, GHOST } from "./buttons.js";
import { relativeTime } from "./labels.js";

const SCOPES = [
  ["catalogue:read", "Catalogue (courses, terms, organisations)"],
  ["timetable:read", "Published timetable"],
  ["rooms:read", "Rooms"],
  ["scheduling:read", "Scheduling demand (aggregate, groups under 5 hidden)"],
];
const STATUS_INK = { active: P.green, expired: P.amberDk, revoked: P.slate2 };
const INPUT = {
  fontSize: 14,
  fontFamily: bd,
  minHeight: 44,
  borderRadius: T.rBtn,
  border: `1px solid ${P.border}`,
  padding: "0 10px",
  background: P.card,
  color: P.ink,
  boxSizing: "border-box",
  maxWidth: "100%",
};
const H2 = { fontSize: 15, fontWeight: 700, color: P.ink, margin: "0 0 8px", fontFamily: bd };

function ScopeBoxes({ scopes, onToggle }) {
  return (
    <fieldset style={{ border: "none", padding: 0, margin: "0 0 12px" }}>
      <legend style={{ fontSize: 13, fontWeight: 600, color: P.slate, marginBottom: 6 }}>Scopes</legend>
      {SCOPES.map(([id, label]) => (
        <label key={id} style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 36, fontSize: 13 }}>
          <input type="checkbox" checked={scopes.includes(id)} onChange={() => onToggle(id)} />
          <span>
            {label} <code style={{ color: P.slate3 }}>{id}</code>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function CreateKeyForm({ busy, onCreate }) {
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState(["catalogue:read"]);
  const [expiresAt, setExpiresAt] = useState("");
  const toggle = (id) => setScopes((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const blocked = busy || !label.trim() || !scopes.length;
  const submit = (e) => {
    e.preventDefault();
    if (!blocked) onCreate({ label: label.trim(), scopes, expiresAt: expiresAt || null });
  };
  return (
    <form onSubmit={submit} aria-label="Create API key" style={{ marginBottom: 24, maxWidth: 560 }}>
      <h2 style={H2}>Create key</h2>
      <label style={{ display: "grid", gap: 4, fontSize: 13, fontWeight: 600, color: P.slate, marginBottom: 12 }}>
        Label
        <input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} style={INPUT} />
      </label>
      <ScopeBoxes scopes={scopes} onToggle={toggle} />
      <label style={{ display: "grid", gap: 4, fontSize: 13, fontWeight: 600, color: P.slate, marginBottom: 12 }}>
        Expires (optional)
        <input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} style={INPUT} />
      </label>
      <button type="submit" disabled={blocked} style={{ ...FILLED, ...(blocked ? DISABLED : {}) }}>
        Create key
      </button>
    </form>
  );
}

function NewKeyNotice({ created, onDone }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard
      ?.writeText(created.key)
      .then(() => setCopied(true))
      .catch(() => {});
  return (
    <section
      aria-label="New API key"
      style={{ background: P.card, borderRadius: T.rCard, boxShadow: T.shadowCard, padding: 16, marginBottom: 24 }}
    >
      <h2 style={H2}>Key “{created.apiKey.label}” created</h2>
      <p style={{ fontSize: 13, color: P.slate, margin: "0 0 8px" }}>
        This key is shown only once. Store it in your password manager.
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          readOnly
          aria-label="New API key"
          value={created.key}
          onFocus={(e) => e.target.select()}
          style={{ ...INPUT, flex: "1 1 260px", fontFamily: "monospace", fontSize: 12 }}
        />
        <button type="button" onClick={copy} style={GHOST}>
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" onClick={onDone} style={FILLED}>
          Done
        </button>
      </div>
    </section>
  );
}

function RevokeButton({ k, busy, onRevoke }) {
  if (k.status !== "active") return null;
  const revoke = () => {
    if (window.confirm(`Revoke “${k.label}”? Systems using it stop working immediately.`)) onRevoke(k.id);
  };
  return (
    <button type="button" disabled={busy} onClick={revoke} style={{ ...GHOST, ...(busy ? DISABLED : {}) }}>
      Revoke
    </button>
  );
}

const keyCells = (k) => [
  ["Label", <strong key="l">{k.label}</strong>],
  ["Prefix", <code key="p">{k.keyPrefix}</code>],
  ["Scopes", k.scopes.join(", ")],
  ["Created", relativeTime(k.createdAt)],
  ["Last used", relativeTime(k.lastUsedAt)],
  ["Expires", k.expiresAt ? k.expiresAt.slice(0, 10) : "—"],
  ["Requests today", k.requestsToday],
  [
    "Status",
    <Pill key="s" ink={STATUS_INK[k.status] || P.slate2}>
      {k.status}
    </Pill>,
  ],
];

function KeysTable({ keys, isMobile, busy, onRevoke }) {
  if (!keys.length) return <p style={{ fontSize: 13, color: P.slate2 }}>No API keys yet.</p>;
  if (isMobile)
    return (
      <ul style={{ margin: 0, padding: 0 }}>
        {keys.map((k) => (
          <li
            key={k.id}
            style={{ listStyle: "none", background: P.card, borderRadius: T.rCard, padding: 16, marginBottom: 12 }}
          >
            {keyCells(k).map(([h, v]) => (
              <div key={h} style={{ fontSize: 13, color: P.slate, marginBottom: 4 }}>
                <span style={{ color: P.slate3 }}>{h}: </span>
                {v}
              </div>
            ))}
            <RevokeButton k={k} busy={busy} onRevoke={onRevoke} />
          </li>
        ))}
      </ul>
    );
  return (
    <AdminTable>
      <TableHead cols={[...keyCells(keys[0]).map(([h]) => h), ""]} />
      <tbody>
        {keys.map((k) => (
          <tr key={k.id}>
            {keyCells(k).map(([h, v]) => (
              <td key={h} style={TD_STYLE}>
                {v}
              </td>
            ))}
            <td style={TD_STYLE}>
              <RevokeButton k={k} busy={busy} onRevoke={onRevoke} />
            </td>
          </tr>
        ))}
      </tbody>
    </AdminTable>
  );
}

export default function ApiKeys({ slug, getToken, isMobile, canCreate = true }) {
  const list = useAdminFetch(`/api/admin/integrations-api-keys?tenant=${slug}`, { getToken });
  const [created, setCreated] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const call = async (action, body, onOk) => {
    setBusy(true);
    setError(null);
    try {
      onOk(await apiFetch(`/api/admin/${action}`, { method: "POST", body: { tenant: slug, ...body }, getToken }));
      list.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {error && <ErrorBanner message={error} />}
      {created && <NewKeyNotice created={created} onDone={() => setCreated(null)} />}
      {!created && canCreate && (
        <CreateKeyForm busy={busy} onCreate={(input) => call("integrations-api-key-create", input, setCreated)} />
      )}
      <h2 style={H2}>API keys</h2>
      {list.loading && <p style={{ fontSize: 13, color: P.slate3 }}>Loading…</p>}
      {list.error && <ErrorBanner message={list.error} />}
      {list.data && (
        <KeysTable
          keys={list.data.keys}
          isMobile={isMobile}
          busy={busy}
          onRevoke={(id) => call("integrations-api-key-revoke", { id }, () => {})}
        />
      )}
    </>
  );
}
