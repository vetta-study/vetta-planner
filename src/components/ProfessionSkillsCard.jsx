// Skills preview for the selected career ambition on the "About You" step.
// Extracted from App.jsx (was an inline IIFE at the old lines ~1250-1266) so
// the provenance UI — per-skill badge, sourceUrls disclosure — is unit
// testable on its own. See api/_lib/professionAgent.js's validateAndTagProfile
// for how `skillsMeta`/`sourceUrls`/`source` are produced and why they can be
// trusted: every claim here is checked against what the agent's tools
// actually returned, not the model's word alone.

import { getLocale, t } from "../lib/i18n.js";
import { bd, P, T } from "../lib/theme.js";

var PROVENANCE_LABEL = { taxonomy: "ESCO", postings: "In job ads", ai_estimate: "AI estimate" };
var PROVENANCE_COLOR = { taxonomy: P.cyanDk, postings: P.custom, ai_estimate: P.text3 };
// Only these hosts are worth linking — everything else (Google's opaque
// vertexaisearch grounding redirects) is counted but not rendered as a link,
// since it never resolves to the actual source domain.
var LINKABLE_HOSTS = ["esco.ec.europa.eu", "arbeitsagentur.de"];

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function verifiedEvidenceLabel(meta) {
  var hasTaxonomy = meta?.some((skill) => skill?.provenance === "taxonomy");
  var hasPostings = meta?.some((skill) => skill?.provenance === "postings");
  if (hasTaxonomy && hasPostings) return "Verified against the EU ESCO taxonomy and job postings";
  if (hasTaxonomy) return "Verified against the EU ESCO taxonomy";
  if (hasPostings) return "Verified against job postings";
  return null;
}

export default function ProfessionSkillsCard({ profession }) {
  if (!profession) return null;
  var prof = profession;

  // ESCO skill labels are authoritative human translations — use them
  // directly rather than letting the model translate, but only when the
  // stored DE array has exactly as many entries as the EN one (a length
  // mismatch means a stale/partial i18n write and must never mislabel a chip).
  var deSkills = prof.i18n?.de?.skills;
  // `skills` is NOT guaranteed: findProfession() prefers the row fetched from
  // /api/professions-lookup over the static PROFESSIONS entry, and a row that
  // comes back without a skills array used to take the whole About You step
  // down with it. Latent until W7 preselected a profession on arrival, which
  // made that fetch happen on every visit instead of only after a click.
  var baseSkills = Array.isArray(prof.skills) ? prof.skills : [];
  var useDe = getLocale() === "de" && Array.isArray(deSkills) && deSkills.length === baseSkills.length;
  var shownSkills = useDe ? deSkills : baseSkills;
  if (shownSkills.length === 0) return null;
  var meta = Array.isArray(prof.skillsMeta) ? prof.skillsMeta : null;
  var verifiedLabel = prof.source === "agent_verified" ? verifiedEvidenceLabel(meta) : null;

  var sourceUrls = Array.isArray(prof.sourceUrls) ? prof.sourceUrls : [];
  var linkable = sourceUrls.filter((s) => s?.url && LINKABLE_HOSTS.some((h) => hostOf(s.url)?.endsWith(h)));
  var opaqueCount = sourceUrls.length - linkable.length;

  return (
    <div style={{ marginTop: 10 }}>
      <p
        style={{
          fontSize: 11,
          fontWeight: 700,
          color: P.text3,
          fontFamily: bd,
          letterSpacing: 1,
          textTransform: "uppercase",
          marginBottom: 6,
        }}
      >
        {t("Key skills for this role")}
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {shownSkills.map((s, i) => {
          var m = meta?.[i];
          var title = m?.provenance === "postings" && m.evidence ? m.evidence : undefined;
          return (
            <span
              key={s}
              title={title}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "3px 10px",
                borderRadius: T.rModal,
                background: P.cyanLt,
                color: P.cyanDk,
                fontSize: 11,
                fontWeight: 600,
                fontFamily: bd,
              }}
            >
              {s}
              {m && (
                <span style={{ fontSize: 9, fontWeight: 700, color: PROVENANCE_COLOR[m.provenance] || P.text3 }}>
                  {t(PROVENANCE_LABEL[m.provenance] || "AI estimate")}
                </span>
              )}
            </span>
          );
        })}
      </div>

      {prof.postingsCount != null && !prof.postingsStale && (
        <p style={{ fontSize: 11, color: P.text3, fontFamily: bd, marginTop: 8 }}>
          {t("{n} live openings on the German federal job board", { n: prof.postingsCount })}
        </p>
      )}

      {verifiedLabel && (
        <p style={{ fontSize: 11, color: P.custom, fontFamily: bd, marginTop: 8, fontWeight: 600 }}>
          {t(verifiedLabel)}
        </p>
      )}
      {prof.source === "agent_estimate" && (
        <p style={{ fontSize: 11, color: P.text3, fontFamily: bd, marginTop: 8, fontWeight: 600 }}>
          {t("AI estimate, no verified source")}
        </p>
      )}
      {/* Legacy pre-agent rows */}
      {prof.source === "ai_grounded" && (
        <p style={{ fontSize: 11, color: P.custom, fontFamily: bd, marginTop: 8, fontWeight: 600 }}>
          {t("Sourced from LinkedIn job postings")}
        </p>
      )}
      {prof.source === "ai_ungrounded" && (
        <p style={{ fontSize: 11, color: P.text3, fontFamily: bd, marginTop: 8, fontWeight: 600 }}>
          {t("AI estimate, not verified against LinkedIn")}
        </p>
      )}

      {sourceUrls.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary style={{ fontSize: 11, color: P.text3, fontFamily: bd, cursor: "pointer" }}>
            {t("Sources ({n})", { n: sourceUrls.length })}
          </summary>
          <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
            {linkable.map((s) => (
              <a
                key={s.url}
                href={s.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ fontSize: 11, color: P.cyanDk, fontFamily: bd, textDecoration: "underline" }}
              >
                {hostOf(s.url)}
              </a>
            ))}
            {opaqueCount > 0 && (
              <span style={{ fontSize: 11, color: P.text3, fontFamily: bd }}>
                {t("+{n} web results", { n: opaqueCount })}
              </span>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
