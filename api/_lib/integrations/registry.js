// Connector registry and interface (docs/integrations/03-spec.md §I1.3).
//
// A connector reads from one external system and turns what it reads into the
// canonical records of 02-data-model.md §4. It never writes: the core diffs
// and applies under the field policies.
//
// @typedef {object} Connector
// @property {string} provider        integration_connections.provider
// @property {string|((config: object, connection: object) => string)} namespace
//                                     external_ids.namespace (the id space)
// @property {string[]} entities      processed in this order
// @property {boolean|{when: Record<string, string>}} serverSafe
//                                     false → CLI only (cron and admin "Run" answer 409 cli_only).
//                                     `{ when }` decides per connection from its config (campusonline:
//                                     `{ when: { transport: "co-oauth" } }`, its public `ee-public`
//                                     transport is CLI-only). Declarative, so the cron filters in SQL
// @property {boolean|((config: object) => boolean)} [requiresSecret]
//                                     true → runs refuse (409 secret_missing) until a secret is set
// @property {(config: object) => string|null} configSchema   error text or null; secrets never go in config
// @property {(config: object) => string[]} hosts             safeHttp allowlist
// @property {(ctx: ConnectorContext, entity: string, cursor: object|null) =>
//   Promise<{records: object[], next: object|null, skipped?: Record<string, number>}>} fetchPage
//                                     next = null on the last page; `skipped` = inputs the connector
//                                     dropped before normalising (cached, not_found, …), counted per reason
// @property {(ctx: ConnectorContext, entity: string, raw: object) =>
//   ({ok: true, record: object} | {ok: false, reason: string, externalId?: string})} normalise
//                                     a failure that still knows the record's id names it, so
//                                     the row stays "seen" and is never a retirement candidate
// @property {(config: object, entity: string) => {termIds: number[]}|undefined} [retireScope]
//                                     the timetable terms a pass of `entity` reads in full
//                                     (e.g. config.timetableTermId); without it the scope is
//                                     the terms of the records delivered. Rows of other terms
//                                     are never retired.
//
// @typedef {object} ConnectorContext
// @property {{select: Function}} db  read-only (select only)
// @property {object} tenant          the connection's tenant
// @property {object} connection      the connection row WITHOUT its secret
// @property {object} config          connection.config
// @property {() => Promise<string|null>} secret   opens the sealed secret on demand
// @property {object} http            a safeHttp client bound to hosts(config)
// @property {() => number} now
// @property {number} deadline        epoch ms the slice must finish by
// @property {(msg: string) => void} log
//
// Contract for timetable entities: a page carries every session (or exam)
// record of each (term, course) it touches. (The core still refuses to pair a
// row an earlier page of the same run claimed, so a split degrades to creates,
// never to wrong updates.)
//
// Secrets: a connector reads its credential only through ctx.secret(). The
// cursor it returns (`next`) and every record field end up in
// integration_runs (cursor, preview) and are shown to the tenant's admins, so
// neither may ever carry the secret or a URL that embeds it.

import campusonline from "./providers/campusonline/index.js";
import fixture from "./providers/fixture.js";
import navigatum from "./providers/navigatum.js";
import timetableFeed from "./providers/timetableFeed.js";

const CONNECTORS = { campusonline, fixture, navigatum, "timetable-feed": timetableFeed };

/** The connector for a provider, or null. */
export function getConnector(provider) {
  return Object.hasOwn(CONNECTORS, provider) ? CONNECTORS[provider] : null;
}

/**
 * Whether a connection of this connector may run inside a Vercel function (the CLI always may).
 * `serverSafe` is a boolean or `{ when: { key: value } }` (every config key must equal its value).
 */
export function isServerSafe(connector, config) {
  if (!connector) return false;
  const safe = connector.serverSafe;
  if (safe && typeof safe === "object") return Object.entries(safe.when || {}).every(([k, v]) => config?.[k] === v);
  return safe === true;
}

/**
 * The server-safe connections, for the cron's WHERE: [{ provider, when }] where
 * `when` is null (every connection) or the config values the connection must hold.
 */
export const serverSafeScope = () =>
  Object.keys(CONNECTORS).flatMap((provider) => {
    const safe = CONNECTORS[provider].serverSafe;
    if (safe === true) return [{ provider, when: null }];
    if (safe && typeof safe === "object") return [{ provider, when: { ...safe.when } }];
    return [];
  });

/** Whether a connection of this connector refuses to run until its secret is set. */
export function needsSecret(connector, config) {
  if (!connector) return false;
  return typeof connector.requiresSecret === "function"
    ? connector.requiresSecret(config || {}) === true
    : connector.requiresSecret === true;
}

/** external_ids.namespace is varchar(96) (migration 0069). */
export const MAX_NAMESPACE = 96;

/** external_ids.namespace for this connection, or null when the connector derives an unusable one. */
export function namespaceOf(connector, connection) {
  const ns =
    typeof connector.namespace === "function"
      ? connector.namespace(connection.config || {}, connection)
      : connector.namespace;
  return typeof ns === "string" && ns.length > 0 && ns.length <= MAX_NAMESPACE ? ns : null;
}

const SECRET_KEY = /secret|token|password|passwd|api[-_]?key|private/i;

function secretKeyIn(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return null;
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEY.test(k)) return k;
    const nested = secretKeyIn(v, depth + 1);
    if (nested) return nested;
  }
  return null;
}

/** Validates a connection config: the provider's schema, and no secret-looking key anywhere. */
export function validateConnectorConfig(connector, config) {
  const key = secretKeyIn(config);
  if (key) return `config may not hold secrets (key "${key}"); use --secret-stdin`;
  return connector.configSchema(config);
}
