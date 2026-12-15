// "Cohort brief" and "Ask about this cohort": the two AI panels on the admin
// Overview, each collapsed behind a disclosure button until asked for.

import { useState } from "react";
import { ErrorBanner } from "../../components/AdminShell.jsx";
import { apiFetch } from "../../lib/apiFetch.js";
import { P, T } from "../../lib/theme.js";
import { trackEvent } from "../../lib/track.js";

// The cohort assistant is instructed (api/admin/[action].js's
// adminSystemPrompt) to answer in short paragraphs and/or bullet points,
// no headers/tables/code fences — so this only needs to handle paragraphs,
// "- "/"* " bullet lists, and **bold** spans.
function renderMarkdownLite(text) {
  const blocks = text
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  // Index-based keys below are safe: each render is a fresh, immutable AI
  // answer string — fragments never reorder or get individually patched
  // across re-renders, only replaced wholesale on the next question.
  function inline(line, keyPrefix) {
    return line.split(/\*\*(.+?)\*\*/g).map((part, i) => {
      const key = `${keyPrefix}-${i}`;
      return i % 2 === 1 ? <strong key={key}>{part}</strong> : <span key={key}>{part}</span>;
    });
  }

  return blocks.map((block, bi) => {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const isList = lines.length > 0 && lines.every((l) => /^[-*]\s+/.test(l));

    if (isList) {
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: see note above renderMarkdownLite
        <ul key={bi} style={{ margin: "0 0 10px", paddingLeft: 20 }}>
          {lines.map((l, li) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: see note above renderMarkdownLite
            <li key={li} style={{ fontSize: 13, color: P.ink, marginBottom: 4, lineHeight: 1.5 }}>
              {inline(l.replace(/^[-*]\s+/, ""), `${bi}-${li}`)}
            </li>
          ))}
        </ul>
      );
    }
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: see note above renderMarkdownLite
      <p key={bi} style={{ margin: "0 0 10px", fontSize: 13, color: P.ink, lineHeight: 1.5 }}>
        {lines.map((l, li) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: see note above renderMarkdownLite
          <span key={li}>
            {inline(l, `${bi}-${li}`)}
            {li < lines.length - 1 && <br />}
          </span>
        ))}
      </p>
    );
  });
}

// ── Cohort assistant — "Ask about this cohort" ────────────────────────────
// Free-text question → POST /api/admin/assistant → markdown answer, grounded
// in the same cohort-stats functions the admin pages render from
// (api/_lib/adminStats.js, api/_lib/adminTools.js). Metered on a
// separate admin budget from the student 20/month cap (aiRequestGuard.js's
// checkAdminAiRateLimit) — a 429 here surfaces as a normal ErrorBanner.
function CohortAssistant({ slug, getToken }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  async function ask(e) {
    e.preventDefault();
    if (!question.trim() || loading) return;
    setLoading(true);
    setError(null);
    setAnswer(null);
    try {
      const data = await apiFetch(`/api/admin/assistant?tenant=${encodeURIComponent(slug)}`, {
        method: "POST",
        body: { message: question.trim() },
        getToken,
      });
      setAnswer(data.answer || "(no answer)");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <PanelNote>
        An AI analyst that reads only this institution's aggregated statistics, the same numbers as this page and the
        Courses page. It cannot see individual students' plans. Check anything you intend to act on against the figures
        themselves.
      </PanelNote>
      <form onSubmit={ask} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="e.g. Which electives are most popular right now?"
          rows={2}
          maxLength={2000}
          disabled={loading}
          style={{
            width: "100%",
            resize: "vertical",
            padding: "8px 10px",
            fontSize: 13,
            fontFamily: "inherit",
            border: `1px solid ${P.borderMd}`,
            borderRadius: T.rMd,
            color: P.ink,
            background: P.bg,
          }}
        />
        <div>
          <button
            type="submit"
            disabled={loading || !question.trim()}
            style={{
              minHeight: 36,
              padding: "0 16px",
              fontSize: 13,
              fontWeight: 600,
              color: P.card,
              background: loading || !question.trim() ? P.slate3 : P.brandFill,
              border: "none",
              borderRadius: T.rBtn,
              cursor: loading || !question.trim() ? "default" : "pointer",
            }}
          >
            {loading ? "Asking…" : "Ask"}
          </button>
        </div>
      </form>

      {error && (
        <div style={{ marginTop: 10 }}>
          <ErrorBanner message={error} />
        </div>
      )}
      {answer && (
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${P.borderLt}` }}>
          {renderMarkdownLite(answer)}
        </div>
      )}
    </>
  );
}

// ── Cohort brief — proactive digest (Phase D) ──────────────────────────────
// On-demand narrative brief, cached server-side (GET /api/admin/digest)
// for an hour. "Generate brief" fetches (or returns cache); "Regenerate"
// forces a fresh run (POST), same response shape.
function CohortDigest({ slug, getToken }) {
  const [digest, setDigest] = useState(null);
  const [cachedAt, setCachedAt] = useState(null);
  const [loading, setLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState(null);

  async function load(force) {
    if (force) setRegenerating(true);
    else setLoading(true);
    setError(null);
    try {
      const data = await apiFetch(`/api/admin/digest?tenant=${encodeURIComponent(slug)}`, {
        method: force ? "POST" : "GET",
        getToken,
      });
      setDigest(data.digest || "(no digest yet)");
      setCachedAt(data.cachedAt || null);
      // The one admin-AI surface a server-side event cannot see. The other two
      // (assistant, coach-plan) always reach the model, so api/_lib/admin/ai.js's
      // logAiCallEvent already records every one of them as an `ai_call` row —
      // which is why admin_ai_assistant_asked and admin_ai_coach_run were left
      // unwired rather than duplicated. The digest is different: its three
      // cache-hit early-returns (api/_lib/admin/ai.js:184, 190, 209) return the
      // cached text WITHOUT calling the model, so they write no ai_call row at
      // all. Every view served from the 1-hour cache is invisible server-side,
      // and `cache_hit` is exactly the discriminator §5.7 asks for.
      //
      // No once-guard: this sits in a click handler, not a mount effect
      // ("Generate brief" / "Regenerate"), so each fire is a real user request
      // and repeat views are the signal, not noise.
      trackEvent("admin_ai_digest_viewed", { cache_hit: !!data.cached, tenant: slug });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setRegenerating(false);
    }
  }

  return (
    <>
      <PanelNote>
        A written summary of this cohort's aggregated statistics, by the same AI analyst as "Ask about this cohort". It
        is cached for up to an hour, so the time under it says how fresh it is; "Regenerate" makes a new one.
      </PanelNote>
      {error && <ErrorBanner message={error} />}
      {loading && !digest && <div style={{ color: P.slate3, fontSize: 12, fontStyle: "italic" }}>Generating…</div>}
      {!loading && !digest && (
        <button
          type="button"
          onClick={() => load(false)}
          style={{
            fontSize: 12,
            fontWeight: 600,
            minHeight: 36,
            padding: "0 14px",
            borderRadius: T.rBtn,
            border: `1px solid ${P.borderMd}`,
            background: P.card,
            color: P.slate,
            cursor: "pointer",
          }}
        >
          Generate brief
        </button>
      )}
      {!loading && digest && (
        <>
          {renderMarkdownLite(digest)}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginTop: 8,
              paddingTop: 8,
              borderTop: `1px solid ${P.borderLt}`,
            }}
          >
            <span style={{ fontSize: 11, color: P.slate3 }}>
              {cachedAt ? `Generated ${new Date(cachedAt).toLocaleString()}` : null}
            </span>
            <button
              type="button"
              onClick={() => load(true)}
              disabled={regenerating}
              style={{
                fontSize: 12,
                fontWeight: 600,
                minHeight: 36,
                padding: "0 14px",
                borderRadius: T.rBtn,
                border: `1px solid ${P.borderMd}`,
                background: P.card,
                color: P.slate,
                cursor: regenerating ? "default" : "pointer",
              }}
            >
              {regenerating ? "Regenerating…" : "Regenerate"}
            </button>
          </div>
        </>
      )}
    </>
  );
}

function PanelNote({ children }) {
  return <p style={{ margin: "0 0 12px", fontSize: 12, lineHeight: 1.5, color: P.slate3 }}>{children}</p>;
}

// A panel that stays closed until its header button is pressed. The body is
// not mounted while closed, so neither panel spends an AI call on page load.
function AiDisclosure({ id, title, hint, children }) {
  const [open, setOpen] = useState(false);
  const bodyId = `ov-ai-${id}`;
  return (
    <div
      style={{
        alignSelf: "start",
        background: P.card,
        border: `1px solid ${P.borderMd}`,
        borderRadius: T.rCard,
        overflow: "hidden",
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((o) => !o)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          width: "100%",
          minHeight: 48,
          padding: "12px 20px",
          border: "none",
          background: "transparent",
          textAlign: "left",
          cursor: "pointer",
          fontFamily: "inherit",
          fontSize: 14,
          fontWeight: 600,
          color: P.ink,
        }}
      >
        <span aria-hidden="true" style={{ color: P.slate3, width: 10 }}>
          {open ? "▾" : "▸"}
        </span>
        {title}
        {hint && <span style={{ fontWeight: 500, color: P.slate3 }}>{hint}</span>}
      </button>
      {open && (
        <div id={bodyId} style={{ padding: "4px 20px 18px" }}>
          {children}
        </div>
      )}
    </div>
  );
}

export function CohortAiPanels({ slug, getToken }) {
  return (
    <section aria-label="AI tools" className="ov-ai">
      <AiDisclosure id="brief" title="Cohort brief" hint="AI-written, on request">
        <CohortDigest slug={slug} getToken={getToken} />
      </AiDisclosure>
      <AiDisclosure id="ask" title="Ask about this cohort">
        <CohortAssistant slug={slug} getToken={getToken} />
      </AiDisclosure>
    </section>
  );
}
