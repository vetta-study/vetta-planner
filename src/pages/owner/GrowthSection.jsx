// Growth section for the owner Command Center (/owner) — docs/archive/growth-engine-plan.md
// Phase A UI. Pipeline table, approval inbox for agent-proposed drafts (draft
// only — approval opens a Gmail compose tab, nothing is ever sent server-side),
// and the latest weekly report. Manages its own fetch/mutation state, mirroring
// the fetch pattern already used by src/pages/Owner.jsx.
//
// Split (2026-09-24 cleanup) from the former src/components/ownerGrowth.jsx into
// this orchestrator plus src/pages/owner/growth/* — every sub-component moved
// verbatim; only the import paths and file boundaries changed.

import { useCallback, useEffect, useState } from "react";
import { ErrorBanner } from "../../components/AdminShell.jsx";
import { Empty, Section } from "../../components/adminCharts.jsx";
import { apiFetch } from "../../lib/apiFetch.js";
import { P } from "../../lib/theme.js";
import ApprovalInbox from "./growth/ApprovalInbox.jsx";
import LeadForm from "./growth/LeadForm.jsx";
import PipelineTable from "./growth/PipelineTable.jsx";
import ProspectPeople from "./growth/ProspectPeople.jsx";
import ProspectScouts from "./growth/ProspectScouts.jsx";
import ScheduledPosts from "./growth/ScheduledPosts.jsx";
import TouchDialog from "./growth/TouchDialog.jsx";

function LatestReport({ report, error, loading }) {
  if (error) return <ErrorBanner message={error.message} />;
  if (loading) return <Empty label="Loading…" />;
  if (!report) return <Empty label="No weekly reports yet" />;
  return (
    <div>
      <div style={{ fontSize: 11, color: P.slate3, marginBottom: 8 }}>Week of {report.weekStart}</div>
      <div style={{ fontSize: 13, color: P.slate2, whiteSpace: "pre-wrap" }}>{report.reportText}</div>
    </div>
  );
}

export default function GrowthSection({ getToken }) {
  const [leads, setLeads] = useState({ data: null, error: null });
  const [drafts, setDrafts] = useState({ data: null, error: null });
  const [reports, setReports] = useState({ data: null, error: null });
  const [scouts, setScouts] = useState({ data: null, error: null });
  const [people, setPeople] = useState({ data: null, error: null });
  const [editingLead, setEditingLead] = useState(null); // null closed, {} new, {...lead} edit
  const [touchingLead, setTouchingLead] = useState(null); // the full lead row being touched, or null
  const [formSaving, setFormSaving] = useState(false);
  const [scouting, setScouting] = useState(false);
  const [researching, setResearching] = useState(false);
  const [decidingScout, setDecidingScout] = useState(false);
  const [decidingPerson, setDecidingPerson] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [markingPublished, setMarkingPublished] = useState(false);
  const [researchNote, setResearchNote] = useState(null);

  const reload = useCallback(async () => {
    const [l, d, r, s, p] = await Promise.allSettled([
      apiFetch("/api/owner/growth?action=leads", { getToken }),
      apiFetch("/api/owner/growth?action=drafts", { getToken }),
      apiFetch("/api/owner/growth?action=reports&limit=1", { getToken }),
      apiFetch("/api/owner/growth?action=scouts", { getToken }),
      apiFetch("/api/owner/growth?action=people", { getToken }),
    ]);
    setLeads(l.status === "fulfilled" ? { data: l.value.leads, error: null } : { data: null, error: l.reason });
    setDrafts(d.status === "fulfilled" ? { data: d.value.drafts, error: null } : { data: null, error: d.reason });
    setReports(
      r.status === "fulfilled" ? { data: r.value.reports?.[0] || null, error: null } : { data: null, error: r.reason }
    );
    setScouts(s.status === "fulfilled" ? { data: s.value.scouts, error: null } : { data: null, error: s.reason });
    setPeople(p.status === "fulfilled" ? { data: p.value.people, error: null } : { data: null, error: p.reason });
  }, [getToken]);

  useEffect(() => {
    reload();
  }, [reload]);

  async function handleStageChange(id, stage) {
    try {
      await apiFetch("/api/owner/growth?action=lead-stage", { getToken, method: "POST", body: { id, stage } });
      reload();
    } catch (e) {
      setLeads((prev) => ({ ...prev, error: e }));
    }
  }

  async function handleLeadFormSubmit(values) {
    setFormSaving(true);
    try {
      await apiFetch("/api/owner/growth?action=lead-save", { getToken, method: "POST", body: values });
      setEditingLead(null);
      reload();
    } catch (e) {
      setLeads((prev) => ({ ...prev, error: e }));
    } finally {
      setFormSaving(false);
    }
  }

  // Appends a dated note (mirroring api/growth-intake.js's noteBlock format)
  // instead of replacing notes wholesale, and sets lastTouchAt via the
  // logTouch request flag — see api/owner/growth.js handleLeadSave.
  async function handleTouchSubmit({ outcome, nextAction, nextActionDue, stage }) {
    const lead = touchingLead;
    setFormSaving(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const noteLine = outcome ? `[${stamp}] ${outcome}` : `[${stamp}] touch logged (no outcome noted)`;
      const notes = [lead.notes, noteLine].filter(Boolean).join("\n\n");
      await apiFetch("/api/owner/growth?action=lead-save", {
        getToken,
        method: "POST",
        body: {
          id: lead.id,
          org: lead.org,
          contactName: lead.contactName,
          email: lead.email,
          role: lead.role,
          source: lead.source,
          stage,
          notes,
          nextAction,
          nextActionDue,
          logTouch: true,
        },
      });
      setTouchingLead(null);
      reload();
    } catch (e) {
      setLeads((prev) => ({ ...prev, error: e }));
    } finally {
      setFormSaving(false);
    }
  }

  async function handleDraftDecide(id, decision) {
    try {
      const result = await apiFetch("/api/owner/growth?action=draft-decide", {
        getToken,
        method: "POST",
        body: { id, decision },
      });
      // Approving an email draft opens Gmail; a LinkedIn draft opens the
      // LinkedIn composer. Both are deep-links the owner still has to send.
      const composeUrl = result.gmailUrl || result.linkedinUrl;
      if (composeUrl) window.open(composeUrl, "_blank", "noopener,noreferrer");
      reload();
    } catch (e) {
      setDrafts((prev) => ({ ...prev, error: e }));
    }
  }

  async function handleScoutScan() {
    setScouting(true);
    try {
      await apiFetch("/api/owner/growth?action=scout-scan", { getToken, method: "POST", body: {} });
      reload();
    } catch (e) {
      setScouts((prev) => ({ ...prev, error: e }));
    } finally {
      setScouting(false);
    }
  }

  async function handleScoutResearch() {
    setResearching(true);
    setResearchNote(null);
    try {
      const result = await apiFetch("/api/owner/growth?action=scout-research", { getToken, method: "POST", body: {} });
      // The agent can legitimately return ok:true having listed scouts but
      // written none of them (e.g. it stopped early) — surface that instead
      // of silently reloading to an unchanged table, which reads as broken.
      setResearchNote(
        result.researched > 0
          ? `Researched ${result.researched} track${result.researched === 1 ? "" : "s"}.`
          : "No progress this run — click Research spotted again."
      );
      reload();
    } catch (e) {
      setScouts((prev) => ({ ...prev, error: e }));
    } finally {
      setResearching(false);
    }
  }

  // Scout approval never returns a compose URL — a prospect's contact info
  // deserves a manual first read, never an auto-opened tab, same invariant
  // as the agent-proposed prospect drafts in ApprovalInbox above.
  async function handleScoutDecide(id, decision) {
    setDecidingScout(true);
    try {
      await apiFetch("/api/owner/growth?action=scout-decide", { getToken, method: "POST", body: { id, decision } });
      reload();
    } catch (e) {
      setScouts((prev) => ({ ...prev, error: e }));
    } finally {
      setDecidingScout(false);
    }
  }

  // Approving a person never opens anything — a named individual's contact
  // details deserve a manual read, same invariant as handleScoutDecide.
  async function handlePersonDecide(id, decision) {
    setDecidingPerson(true);
    try {
      await apiFetch("/api/owner/growth?action=person-decide", { getToken, method: "POST", body: { id, decision } });
      reload();
    } catch (e) {
      setPeople((prev) => ({ ...prev, error: e }));
    } finally {
      setDecidingPerson(false);
    }
  }

  // Records WHEN a post should go out. It does not publish — scripts/social.mjs
  // does, locally, because this app deliberately holds no LinkedIn credential.
  async function handleDraftSchedule(id, scheduledFor) {
    setScheduling(true);
    try {
      await apiFetch("/api/owner/growth?action=draft-schedule", {
        getToken,
        method: "POST",
        body: { id, scheduledFor },
      });
      reload();
    } catch (e) {
      setDrafts((prev) => ({ ...prev, error: e }));
    } finally {
      setScheduling(false);
    }
  }

  // Records that a post was published by hand. Still no publish capability
  // here: this writes a timestamp, the human did the posting.
  async function handleMarkPublished(id, published) {
    setMarkingPublished(true);
    try {
      await apiFetch("/api/owner/growth?action=draft-published", {
        getToken,
        method: "POST",
        body: { id, published },
      });
      reload();
    } catch (e) {
      setDrafts((prev) => ({ ...prev, error: e }));
    } finally {
      setMarkingPublished(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <Section title="Pipeline" subtitle="Universities in the CRM-lite lead tracker">
        {!editingLead && (
          <button
            type="button"
            onClick={() => setEditingLead({})}
            style={{
              fontSize: 12,
              padding: "6px 12px",
              borderRadius: 5,
              border: "none",
              background: P.navy,
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
              marginBottom: 12,
            }}
          >
            + Add lead
          </button>
        )}
        {editingLead && (
          <LeadForm
            initial={editingLead}
            saving={formSaving}
            onSubmit={handleLeadFormSubmit}
            onCancel={() => setEditingLead(null)}
          />
        )}
        {touchingLead && (
          <TouchDialog
            lead={touchingLead}
            saving={formSaving}
            onSubmit={handleTouchSubmit}
            onCancel={() => setTouchingLead(null)}
          />
        )}
        <PipelineTable
          leads={leads.data || []}
          error={leads.error}
          loading={leads.data === null && !leads.error}
          onStageChange={handleStageChange}
          onLogTouch={setTouchingLead}
          onEdit={setEditingLead}
        />
      </Section>

      <Section title="Approval inbox" subtitle="Agent-proposed drafts — nothing sends without your approval">
        <ApprovalInbox
          drafts={drafts.data || []}
          error={drafts.error}
          loading={drafts.data === null && !drafts.error}
          onDecide={handleDraftDecide}
        />
      </Section>

      <Section
        title="Prospect Scouts"
        subtitle="On-demand worldwide track search — any field, any educational system. This list is the spotted-log; nothing sends without your approval"
      >
        <ProspectScouts
          scouts={scouts.data || []}
          error={scouts.error}
          loading={scouts.data === null && !scouts.error}
          onScoutScan={handleScoutScan}
          onScoutResearch={handleScoutResearch}
          onDecide={handleScoutDecide}
          scanning={scouting}
          researching={researching}
          researchNote={researchNote}
          deciding={decidingScout}
        />
      </Section>

      <Section
        title="People"
        subtitle="Named curriculum owners found by the prospect-people agent — tier A/B are the ones worth writing to"
      >
        <ProspectPeople
          people={people.data || []}
          error={people.error}
          loading={people.data === null && !people.error}
          onDecide={handlePersonDecide}
          deciding={decidingPerson}
        />
      </Section>

      <Section
        title="LinkedIn queue"
        subtitle="Approved posts. Schedule here; publish locally with scripts/social.mjs — this app holds no LinkedIn credential"
      >
        <ScheduledPosts
          drafts={drafts.data || []}
          error={drafts.error}
          loading={drafts.data === null && !drafts.error}
          onSchedule={handleDraftSchedule}
          saving={scheduling}
          onMarkPublished={handleMarkPublished}
          marking={markingPublished}
        />
      </Section>

      <Section title="Latest weekly report">
        <LatestReport report={reports.data} error={reports.error} loading={reports.data === undefined} />
      </Section>
    </div>
  );
}
