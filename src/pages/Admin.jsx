// Admin Overview — /admin/:slug. One question answered at a glance: how far is
// this cohort, and what needs the coordinator today. Data: GET
// /api/admin/overview (docs/design/admin-overview-contract.md). The detailed
// statistics that used to live here move to the PDF report.

import { useAuth } from "@clerk/clerk-react";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AdminShell, ErrorBanner, segItemStyle, segTrackStyle } from "../components/AdminShell.jsx";
import { apiFetch } from "../lib/apiFetch.js";
import { CohortAiPanels } from "./adminOverview/CohortAI.jsx";
import {
  AttentionCard,
  ChartCard,
  HeadlineCard,
  OverviewSkeleton,
  SuppressedBanner,
  TileRow,
} from "./adminOverview/cards.jsx";

// `key` is sent as ?range=; `rangeDays` is what the server echoes back.
const RANGES = [
  { key: "30", label: "30 days", rangeDays: 30, phrase: "last 30 days" },
  { key: "90", label: "90 days", rangeDays: 90, phrase: "last 90 days" },
  { key: "all", label: "All time", rangeDays: null, phrase: "all time" },
];

// Layout lives in classes so the phone rules (≤700px, same breakpoint as
// AdminShell) can restack it: one column, tiles 2 × 2, 44px targets. The
// ::after on .ov-help widens the 20px "?" to a 44px tap area.
const OVERVIEW_CSS = `
.ov{display:flex;flex-direction:column;gap:20px;font-variant-numeric:tabular-nums}
.ov-top{display:flex;justify-content:flex-end}
.ov-row1{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:20px;align-items:stretch}
.ov-head{grid-column:span 7}.ov-attn{grid-column:span 5}
.ov-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:20px}
.ov-ai{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}
.ov-help{position:relative}.ov-help::after{content:"";position:absolute;inset:-12px}
@media(max-width:700px){
.ov{gap:14px}
.ov-row1,.ov-ai{grid-template-columns:minmax(0,1fr);gap:14px}
.ov-head,.ov-attn{grid-column:auto}
.ov-tiles{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.ov-range{display:flex!important;width:100%}
.ov-range button{flex:1;justify-content:center;min-height:44px!important}
.ov-big{font-size:48px!important}
.ov-tile-value{font-size:22px!important}
}`;

function RangeControl({ value, onChange }) {
  return (
    <fieldset
      aria-label="Time window"
      className="ov-range"
      style={{ ...segTrackStyle(), margin: 0, border: "none", minWidth: 0 }}
    >
      {RANGES.map((r) => (
        <button
          key={r.key}
          type="button"
          aria-pressed={value === r.key}
          onClick={() => onChange(r.key)}
          style={segItemStyle(value === r.key)}
        >
          {r.label}
        </button>
      ))}
    </fieldset>
  );
}

function useOverview(slug, range) {
  const { getToken, isLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      setError("Sign-in required");
      setLoading(false);
      return;
    }
    // A slow 30-day response must not overwrite a faster 90-day one.
    let stale = false;
    setLoading(true);
    setError(null);
    apiFetch(`/api/admin/overview?tenant=${encodeURIComponent(slug)}&range=${encodeURIComponent(range)}`, {
      getToken,
    })
      .then((d) => {
        if (!stale) setData(d);
      })
      .catch((err) => {
        if (!stale) setError(err.message);
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [slug, range, isLoaded, isSignedIn, getToken]);

  return { data, loading, error, getToken };
}

export default function Admin() {
  const { slug } = useParams();
  const [range, setRange] = useState("30");
  const { data, loading, error, getToken } = useOverview(slug, range);

  // Captions follow the window the SERVER applied, not the button just
  // pressed, so a label never describes numbers computed for another window.
  const applied = data ? (RANGES.find((r) => r.rangeDays === (data.rangeDays ?? null)) ?? RANGES[0]) : RANGES[0];
  const cohort = data?.cohort;

  return (
    <AdminShell
      slug={slug}
      title="Overview"
      count={cohort ? `${cohort.studentAccounts} students with an account` : null}
    >
      <style>{OVERVIEW_CSS}</style>
      <div className="ov">
        <div className="ov-top">
          <RangeControl value={range} onChange={setRange} />
        </div>

        {error && (
          <ErrorBanner
            message={
              data
                ? `${error}. Showing the last figures that loaded.`
                : `${error}. Make sure you're signed in as an admin for ${slug}.`
            }
          />
        )}

        {!data && loading && <OverviewSkeleton />}

        {cohort && (
          // Dimmed, not replaced, while another window loads, so the control
          // stays where the pointer is.
          <div
            className="ov"
            aria-busy={loading}
            style={{ opacity: loading ? 0.6 : 1, transition: "opacity 0.15s ease-out" }}
          >
            {cohort.suppressed && <SuppressedBanner />}
            <div className="ov-row1">
              <HeadlineCard cohort={cohort} />
              <AttentionCard items={data.attention || []} />
            </div>
            <TileRow slug={slug} cohort={cohort} tiles={data.tiles} rangePhrase={applied.phrase} />
            <ChartCard weeks={data.weeklyActive || []} suppressed={cohort.suppressed} />
          </div>
        )}

        {!(error && !data) && <CohortAiPanels slug={slug} getToken={getToken} />}
      </div>
    </AdminShell>
  );
}
