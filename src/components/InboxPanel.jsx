import { useMemo, useState } from "react";
import { formatDateTime, t } from "../lib/i18n.js";
import { bd, hd, P, T } from "../lib/theme.js";

function fmtDate(d) {
  return formatDateTime(d, { dateStyle: "medium", timeStyle: "short" });
}

function DecisionBadge({ status }) {
  const map = {
    approved: { bg: P.greenLt, color: P.green, label: t("Approved") },
    rejected: { bg: P.redLt, color: P.red, label: t("Needs changes") },
    pending: { bg: P.warnLt, color: P.warn, label: t("Pending") },
  };
  const s = map[status] || map.pending;
  return (
    <span
      style={{
        fontSize: 10,
        fontWeight: 700,
        padding: "2px 8px",
        borderRadius: T.rSm,
        background: s.bg,
        color: s.color,
        whiteSpace: "nowrap",
      }}
    >
      {s.label}
    </span>
  );
}

function MessageRow({ msg }) {
  const isReply = msg.type === "reply";
  const isNudge = msg.type === "nudge";
  const borderColor = isNudge ? P.warn : msg.readAt ? P.borderLt : P.cyanMd;
  const borderStyle = `1px solid ${borderColor}`;
  const bgStyle = msg.readAt ? P.card : isNudge ? P.amberLt : P.cyanLt;
  return (
    <div
      style={{
        padding: "12px 14px",
        borderRadius: T.rMd,
        border: borderStyle,
        background: bgStyle,
        marginBottom: 8,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {isReply && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: P.slate2,
                fontFamily: bd,
                flexShrink: 0,
              }}
            >
              {t("↩ Reply")}
            </span>
          )}
          {isNudge && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: P.warn,
                fontFamily: bd,
                flexShrink: 0,
              }}
            >
              {t("Reminder")}
            </span>
          )}
          <span style={{ fontSize: 13, fontWeight: 700, color: P.ink, fontFamily: bd }}>{msg.title}</span>
        </div>
        {!msg.readAt && (
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: isNudge ? P.warn : P.cyan,
              flexShrink: 0,
            }}
          />
        )}
      </div>
      <p style={{ fontSize: 12, color: P.text2, fontFamily: bd, lineHeight: 1.6, margin: "0 0 6px" }}>{msg.body}</p>
      <div style={{ fontSize: 11, color: P.text3, fontFamily: bd }}>{fmtDate(msg.createdAt)}</div>
    </div>
  );
}

function ApprovedRow({ sub }) {
  return (
    <div
      style={{
        padding: "12px 14px",
        borderRadius: T.rMd,
        border: `1px solid ${P.greenBd}`,
        background: P.greenLt,
        marginBottom: 8,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: P.ink, fontFamily: bd }}>
          {sub.trackCode ? t("Plan: {code}", { code: sub.trackCode }) : t("Plan")}
        </span>
        <DecisionBadge status="approved" />
      </div>
      {sub.decisionNote && (
        <p style={{ fontSize: 12, color: P.text2, fontFamily: bd, lineHeight: 1.6, margin: "0 0 6px" }}>
          {sub.decisionNote}
        </p>
      )}
      <div style={{ fontSize: 11, color: P.text3, fontFamily: bd }}>
        {t("Approved {date1} · submitted {date2}", { date1: fmtDate(sub.decidedAt), date2: fmtDate(sub.submittedAt) })}
      </div>
    </div>
  );
}

const TAB_BTN_BASE = {
  flex: 1,
  padding: "7px 10px",
  borderRadius: T.rSm,
  fontSize: 12,
  fontWeight: 700,
  cursor: "pointer",
  fontFamily: bd,
};
const TAB_ACTIVE = { ...TAB_BTN_BASE, border: `1px solid ${P.navy}`, background: P.navy, color: "#fff" };
const TAB_INACTIVE = { ...TAB_BTN_BASE, border: `1px solid ${P.border}`, background: "transparent", color: P.text2 };

export function InboxPanel({ messages = [], approvedSubmissions = [], onClose }) {
  const [tab, setTab] = useState("inbox");
  const sortedMessages = useMemo(
    () => [...messages].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
    [messages]
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: drawer backdrop
    <div
      role="presentation"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      style={{ position: "fixed", inset: 0, background: "rgba(12,35,64,0.35)", zIndex: 1200 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("Inbox")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          width: "100%",
          maxWidth: 420,
          background: P.card,
          boxShadow: T.shadowModal,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div style={{ padding: "18px 20px 14px", borderBottom: `1px solid ${P.border}` }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
            <h2 style={{ fontSize: 16, fontWeight: 700, color: P.navy, fontFamily: hd, margin: 0 }}>{t("Inbox")}</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("Close inbox")}
              style={{
                width: 28,
                height: 28,
                borderRadius: T.rSm,
                border: "none",
                background: P.bg,
                color: P.text2,
                cursor: "pointer",
                fontSize: 14,
              }}
            >
              ×
            </button>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" onClick={() => setTab("inbox")} style={tab === "inbox" ? TAB_ACTIVE : TAB_INACTIVE}>
              {t("Messages")}
            </button>
            <button
              type="button"
              onClick={() => setTab("approved")}
              style={tab === "approved" ? TAB_ACTIVE : TAB_INACTIVE}
            >
              {t("Approved plans")}
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px" }}>
          {tab === "inbox" &&
            (sortedMessages.length === 0 ? (
              <div style={{ textAlign: "center", color: P.text3, fontSize: 12, fontFamily: bd, padding: "32px 0" }}>
                {t("No messages yet. You'll be notified here when your submitted plan is reviewed.")}
              </div>
            ) : (
              sortedMessages.map((m) => <MessageRow key={m.id} msg={m} />)
            ))}

          {tab === "approved" &&
            (approvedSubmissions.length === 0 ? (
              <div style={{ textAlign: "center", color: P.text3, fontSize: 12, fontFamily: bd, padding: "32px 0" }}>
                {t("No approved plans yet.")}
              </div>
            ) : (
              approvedSubmissions.map((s) => <ApprovedRow key={s.id} sub={s} />)
            ))}
        </div>
      </div>
    </div>
  );
}
