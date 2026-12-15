// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Admin › Settings › Integrations (docs/integrations/03-spec.md §I1.6):
// connections to university systems, dry runs and applying runs, the Changes
// table with "Apply selected", and each connection's run history.
//
// Behind featureFlags.integrations — the nav tab is hidden without it and every
// connection action (/api/admin/integrations-*) 404s. With featureFlags.publicApi,
// an "API keys" tab manages the keys of the public read API (§I4.6): list and
// revoke on publicApi alone, create only with integrations on too. Connections themselves (and their
// secrets) are created from the command line only (founder decision F2).
// English only, like every other admin page (none of them routes through t()).

import { useAuth } from "@clerk/clerk-react";
import { useCallback, useState } from "react";
import { useParams } from "react-router-dom";
import { AdminShell, ErrorBanner, Note, SegTabs } from "../components/AdminShell.jsx";
import { useAdminFetch } from "../hooks/useAdminFetch.js";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import { apiFetch } from "../lib/apiFetch.js";
import { bd, P } from "../lib/theme.js";
import { useIsMobile } from "../lib/useIsMobile.js";
import ApiKeys from "./adminIntegrations/ApiKeys.jsx";
import ConnectionsList from "./adminIntegrations/ConnectionsList.jsx";
import History from "./adminIntegrations/History.jsx";
import RunPanel from "./adminIntegrations/RunPanel.jsx";
import { useIntegrationRun } from "./adminIntegrations/useIntegrationRun.js";

const TABS = [
  { id: "connections", label: "Connections" },
  { id: "keys", label: "API keys" },
];

const STATUS_ERRORS = {
  never_dry_run: "Run a dry run that finishes first, then switch the connection to Active.",
};

function Intro({ navigatum }) {
  return (
    <>
      <p style={{ fontSize: 14, color: P.slate2, margin: "0 0 16px", fontFamily: bd, maxWidth: 680 }}>
        Connections to university systems. Nothing changes until you apply it.
      </p>
      {navigatum && <p style={{ fontSize: 12, color: P.slate2 }}>Room data © NavigaTUM contributors (ODbL 1.0)</p>}
    </>
  );
}

function Body({ state, connections, ctl, isMobile, actions, history }) {
  if (state === "off") return <Note>Integrations are not enabled for this institution.</Note>;
  if (state === "loading") return <p style={{ fontSize: 13, color: P.slate3 }}>Loading…</p>;
  if (state.error) return <ErrorBanner message={state.error} />;
  if (!connections.length)
    return <Note>No connections yet. A connection is set up from the command line by the Vetta team.</Note>;
  return (
    <>
      {actions.statusError && <ErrorBanner message={actions.statusError} />}
      <ConnectionsList connections={connections} isMobile={isMobile} busy={ctl.busy} {...actions} />
      <RunPanel ctl={ctl} isMobile={isMobile} />
      {history}
    </>
  );
}

export default function AdminIntegrations() {
  const { slug } = useParams();
  const { getToken } = useAuth();
  const isMobile = useIsMobile(700);
  const { featureFlags, ready } = useAdminTenant(slug);
  const enabled = featureFlags.integrations === true;
  // /api/v1 answers on publicApi alone, so the keys tab follows publicApi: a
  // leaked key stays revocable with integrations off. Creating one needs both.
  const keysEnabled = featureFlags.publicApi === true;
  const [tab, setTab] = useState("connections");
  const list = useAdminFetch(`/api/admin/integrations-list?tenant=${slug}`, { getToken, enabled });
  const [selected, setSelected] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [historyKey, setHistoryKey] = useState(0);
  const { reload } = list;
  const onChanged = useCallback(() => {
    reload();
    setHistoryKey((k) => k + 1);
  }, [reload]);
  const ctl = useIntegrationRun({ slug, getToken, onChanged });
  const connections = list.data?.connections || [];
  const current = connections.find((c) => c.slug === selected) || null;

  const onOpenRun = (connection, runId) => {
    if (connection) setSelected(connection);
    ctl.open(runId);
  };
  const actions = {
    statusError,
    onOpenRun,
    onStart: (connection, dryRun) => {
      setSelected(connection);
      ctl.start(connection, dryRun);
    },
    onStatus: async (connection, status) => {
      setStatusError(null);
      const body = { tenant: slug, connection, status };
      await apiFetch("/api/admin/integrations-status", { method: "POST", body, getToken })
        .then(reload)
        .catch((err) => setStatusError(STATUS_ERRORS[err.message] || err.message));
    },
  };
  const state = ready && !enabled ? "off" : list.loading || !ready ? "loading" : { error: list.error };
  const history = current && (
    <History
      slug={slug}
      connection={current}
      getToken={getToken}
      reloadKey={historyKey}
      onOpenRun={(id) => onOpenRun(null, id)}
    />
  );

  return (
    <AdminShell slug={slug} title="Integrations">
      <Intro navigatum={connections.some((c) => c.provider === "navigatum")} />
      {keysEnabled && <SegTabs tabs={TABS} active={tab} onChange={setTab} label="Integrations sections" />}
      {keysEnabled && tab === "keys" ? (
        <ApiKeys slug={slug} getToken={getToken} isMobile={isMobile} canCreate={enabled} />
      ) : (
        <Body
          state={state}
          connections={connections}
          ctl={ctl}
          isMobile={isMobile}
          actions={actions}
          history={history}
        />
      )}
    </AdminShell>
  );
}
