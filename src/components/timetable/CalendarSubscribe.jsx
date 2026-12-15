// The calendar subscription block under the .ics download
// (docs/plans/2026-10-04-timetable-next-spec.md §8, T2). Five states: plan not
// saved, no active link, just created (the URL, shown this once), active, and
// an error line. The URL exists only in this component's state: closing the
// sheet drops it, and the server never hands it out again.

import { useState } from "react";
import { formatDateTime, getLocale, t } from "../../lib/i18n.js";
import { bd, P, T } from "../../lib/theme.js";

const line = { margin: "8px 0 0", fontSize: 13, color: P.text, lineHeight: 1.5 };

// Full width on every screen, wrapping rather than overflowing (390px).
function wideBtn(primary) {
  return {
    marginTop: 12,
    width: "100%",
    minHeight: 44,
    padding: "8px 16px",
    borderRadius: T.rBtn,
    border: primary ? "none" : `1px solid ${P.border}`,
    background: primary ? P.brandFill : "transparent",
    color: primary ? P.card : P.text,
    fontFamily: bd,
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "normal",
  };
}

const fmt = (iso) => formatDateTime(iso, { dateStyle: "medium" });

function JustCreated({ path }) {
  const [copied, setCopied] = useState(false);
  const https = `${window.location.origin}${path}`;
  const webcal = `webcal://${window.location.host}${path}`;
  function copy() {
    const done = () => setCopied(true);
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(https).then(done, () => {});
  }
  // ph-no-capture: the link IS the token. PostHog autocapture records an
  // anchor's href and replay records attributes; both must skip this block.
  return (
    <div className="ph-no-capture">
      <a
        href={webcal}
        style={{
          ...wideBtn(true),
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textDecoration: "none",
        }}
      >
        {t("Subscribe on iPhone or Mac")}
      </a>
      <input
        readOnly
        value={https}
        aria-label={t("Subscription link")}
        onFocus={(e) => e.target.select()}
        style={{
          marginTop: 12,
          width: "100%",
          boxSizing: "border-box",
          minHeight: 44,
          padding: "0 12px",
          border: `1px solid ${P.border}`,
          borderRadius: T.rMd,
          background: P.bg,
          color: P.text,
          fontFamily: bd,
          fontSize: 13,
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      />
      <button type="button" onClick={copy} style={wideBtn(false)}>
        {copied ? t("Copied") : t("Copy link")}
      </button>
      <p style={line}>{t("Google Calendar: Other calendars → + → From URL, then paste the link.")}</p>
      <p style={{ ...line, color: P.text2 }}>{t("Changes can take up to 24 hours to appear in Google Calendar.")}</p>
      <p style={{ ...line, fontWeight: 600 }}>{t("This link is shown only once. Copy it now.")}</p>
      <p role="note" style={{ ...line, color: P.warn, fontWeight: 600 }}>
        {t("Anyone with this link can see your timetable. Do not share it.")}
      </p>
    </div>
  );
}

/**
 * @param {{ ctl: { feed: {active:boolean, createdAt:string|null, lastFetchedAt:string|null}|null,
 *   planId: string|null, createFeed: (lang:string) => Promise<string>, revokeFeed: () => Promise<void> } }} props
 */
export function CalendarSubscribe({ ctl }) {
  const [path, setPath] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmNew, setConfirmNew] = useState(false);

  async function run(fn, failText) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch {
      setError(failText);
    } finally {
      setBusy(false);
    }
  }
  const create = () =>
    run(async () => {
      setConfirmNew(false);
      setPath(await ctl.createFeed(getLocale() === "de" ? "de" : "en"));
    }, t("Could not create the link. Please try again."));
  const revoke = () =>
    run(async () => {
      setPath(null);
      await ctl.revokeFeed();
    }, t("Could not turn off the link. Please try again."));

  let body;
  if (!ctl.planId) {
    body = <p style={line}>{t("Save your plan first to create a subscription link.")}</p>;
  } else if (path) {
    body = <JustCreated path={path} />;
  } else if (ctl.feed?.active) {
    body = (
      <div>
        <p style={line}>{t("Subscription link active since {date}", { date: fmt(ctl.feed.createdAt) })}</p>
        {ctl.feed.lastFetchedAt ? (
          <p style={{ ...line, color: P.text2 }}>
            {t("Last fetched by your calendar: {date}", { date: fmt(ctl.feed.lastFetchedAt) })}
          </p>
        ) : null}
        {confirmNew ? (
          <div>
            <p style={{ ...line, fontWeight: 600 }}>{t("The old link stops working.")}</p>
            <button type="button" disabled={busy} onClick={create} style={wideBtn(true)}>
              {t("Confirm")}
            </button>
            <button type="button" onClick={() => setConfirmNew(false)} style={wideBtn(false)}>
              {t("Cancel")}
            </button>
          </div>
        ) : (
          <button type="button" disabled={busy} onClick={() => setConfirmNew(true)} style={wideBtn(false)}>
            {t("New link")}
          </button>
        )}
        <button type="button" disabled={busy} onClick={revoke} style={wideBtn(false)}>
          {t("Turn off link")}
        </button>
      </div>
    );
  } else {
    body = (
      <div>
        <p style={line}>{t("Your calendar app then updates by itself when times change.")}</p>
        <button type="button" disabled={busy} onClick={create} style={wideBtn(true)}>
          {t("Create subscription link")}
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label={t("Subscribe to your timetable")}
      style={{ marginTop: 20, paddingTop: 16, borderTop: `1px solid ${P.border}`, minWidth: 0 }}
    >
      <h3 style={{ margin: 0, fontFamily: bd, fontSize: 15, fontWeight: 700, color: P.text }}>
        {t("Subscribe to your timetable")}
      </h3>
      {body}
      {error ? (
        <p role="alert" style={{ ...line, color: P.red, fontWeight: 600 }}>
          {error}
        </p>
      ) : null}
    </section>
  );
}
