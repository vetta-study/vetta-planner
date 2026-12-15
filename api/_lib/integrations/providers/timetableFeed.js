// Generic tenant timetable feed (docs/integrations/03-spec.md §I2c): a CSV
// (the SESSION_CSV_HEADER contract) or an iCalendar file at a URL the tenant
// controls, read into timetable sessions of ONE existing timetable term.
//
//   provider  timetable-feed       namespace  feed:<connection id>
//   secret    the feed URL (it may carry a token in its path or query), sealed;
//             config.hosts is the allowlist and holds no secret
//   config    { format: "csv"|"ics", timetableTermId, hosts: ["host"],
//               icsCodePattern?: "generic"|"tum"|"tudelft", icsCodePrefix?,
//               icsKindMap?, minIntervalMs? }
//
// The whole body is downloaded, parsed and planned before the first record is
// handed to the core: any problem rejects the feed (FeedError, fatal at once),
// so a half-wrong file writes nothing. Pages are chunks of courses (a page
// carries every session of the courses it touches, the adapters' contract).
//
// No conditional GET: a 304 would return no records, and a complete pass with
// no records retires every session of the feed. The body is ≤ 5 MB and fetched
// at most once per slice.
//
// An empty feed is also refused (feed_empty): "the file is blank" must never
// read as "every session was cancelled".

import { IcsError } from "../../../../src/lib/timetable/icsParse.js";
import { CODE_PATTERNS, feedToRecords } from "./feedPlan.js";
import { loadKnownCodes, loadTermById } from "./tenantData.js";

const PAGE_COURSES = 25;
const FORMATS = new Set(["csv", "ics"]);
const KINDS = new Set(["lecture", "tutorial", "lab"]);
const KEYS = new Set([
  "format",
  "timetableTermId",
  "hosts",
  "icsCodePattern",
  "icsCodePrefix",
  "icsKindMap",
  "minIntervalMs",
]);
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const ACCEPT = "text/calendar, text/csv, text/plain;q=0.8, */*;q=0.5";
const MAX_PROBLEMS = 20;

/** A feed problem that cannot get better by retrying: the runner fails the run at once. */
export class FeedError extends Error {
  constructor(code, message, details = []) {
    super(message);
    this.name = "FeedError";
    this.code = code;
    this.fatal = true;
    this.details = details;
  }
}

// ---- config --------------------------------------------------------------

// The module code is read with a VETTED pattern the admin picks by name
// (feedPlan.js CODE_PATTERNS), optionally behind a literal prefix. A free
// regular expression is refused outright: it is tenant-admin input run against
// every event of a 5 MB feed in a shared serverless function, and no static
// check tells a safe one from one that backtracks for minutes ((a+)+$, but also
// adjacent quantifiers like (\w*\w*\w*X), which a nested-group guard missed).
const PATTERN_NAMES = Object.keys(CODE_PATTERNS);
// Letters, digits, space and a little punctuation; it is escaped before use.
const PREFIX = /^[\p{L}\p{N} .:#/-]{1,20}$/u;

function codeErrors(config) {
  const out = [];
  if (config.icsCodeRegex !== undefined)
    out.push(`icsCodeRegex is not supported: pick icsCodePattern (${PATTERN_NAMES.join(", ")}) and icsCodePrefix`);
  const pattern = config.icsCodePattern;
  if (pattern !== undefined && !(typeof pattern === "string" && Object.hasOwn(CODE_PATTERNS, pattern)))
    out.push(`icsCodePattern must be one of ${PATTERN_NAMES.join(", ")}`);
  const prefix = config.icsCodePrefix;
  if (prefix !== undefined && !(typeof prefix === "string" && PREFIX.test(prefix)))
    out.push("icsCodePrefix must be 1..20 letters, digits, spaces or . : # / -");
  return out;
}

function kindMapErrors(map) {
  if (!map || typeof map !== "object" || Array.isArray(map) || Object.keys(map).length > 20)
    return ["icsKindMap must be an object of at most 20 entries"];
  const out = [];
  for (const [k, v] of Object.entries(map)) {
    if (!/^[\p{L}]{1,20}$/u.test(k)) out.push(`icsKindMap key ${k}: letters only, 1..20`);
    else if (!KINDS.has(v)) out.push(`icsKindMap ${k}: kind must be lecture, tutorial or lab`);
  }
  return out;
}

// Every problem of the config at once, so an admin fixes it in one round.
function configSchema(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return "config must be an object";
  const errors = Object.keys(config)
    .filter((k) => !KEYS.has(k) && k !== "icsCodeRegex")
    .map((k) => `unknown config key ${k}`);
  if (!FORMATS.has(config.format)) errors.push('format must be "csv" or "ics"');
  if (!Number.isInteger(config.timetableTermId) || config.timetableTermId < 1)
    errors.push("timetableTermId must be the id of an existing timetable term");
  const hosts = config.hosts;
  if (!Array.isArray(hosts) || hosts.length < 1 || hosts.length > 3 || !hosts.every((h) => HOST.test(h)))
    errors.push("hosts must be 1..3 lower-case hostnames (no IP addresses, no scheme or path)");
  errors.push(...codeErrors(config));
  if (config.icsKindMap !== undefined) errors.push(...kindMapErrors(config.icsKindMap));
  const gap = config.minIntervalMs;
  if (gap !== undefined && !(Number.isInteger(gap) && gap >= 1000 && gap <= 60000))
    errors.push("minIntervalMs must be an integer 1000..60000");
  return errors.length ? errors.join("; ") : null;
}

async function loadTerm(ctx) {
  const term = await loadTermById(ctx, ctx.config.timetableTermId);
  if (!term) throw new FeedError("term_missing", `No timetable term ${ctx.config.timetableTermId} for this tenant`);
  return term;
}

// ---- the plan: one download per slice ------------------------------------

async function download(ctx) {
  const url = await ctx.secret();
  if (!url) throw new FeedError("secret_missing", "The feed URL is not set for this connection");
  return ctx.http.getText(url, { accept: ACCEPT });
}

async function buildPlan(ctx) {
  const term = await loadTerm(ctx);
  const text = await download(ctx);
  const knownCodes = await loadKnownCodes(ctx);
  let out;
  try {
    out = feedToRecords(text, {
      format: ctx.config.format,
      term,
      knownCodes,
      codePattern: ctx.config.icsCodePattern,
      codePrefix: ctx.config.icsCodePrefix,
      kindMap: ctx.config.icsKindMap,
    });
  } catch (err) {
    if (err instanceof IcsError) throw new FeedError(err.code, `The feed is not a usable calendar (${err.code})`);
    throw err;
  }
  if (out.errors.length) {
    const details = out.errors.slice(0, MAX_PROBLEMS);
    throw new FeedError("feed_invalid", `Feed rejected: ${out.errors.length} problem(s), nothing imported`, details);
  }
  if (!out.records.length) throw new FeedError("feed_empty", "The feed holds no sessions for this catalogue");
  const byCode = new Map();
  for (const r of out.records) byCode.set(r.courseCode, [...(byCode.get(r.courseCode) || []), r]);
  return { codes: [...byCode.keys()].sort(), byCode, skipped: out.skipped };
}

const plans = new WeakMap(); // ctx (one per slice) -> Promise<plan>

function planOf(ctx) {
  if (!plans.has(ctx)) {
    plans.set(
      ctx,
      buildPlan(ctx).catch((err) => {
        plans.delete(ctx); // a retry of the page downloads again
        throw err;
      })
    );
  }
  return plans.get(ctx);
}

async function fetchPage(ctx, entity, cursor) {
  if (entity !== "session") return { records: [], next: null };
  const plan = await planOf(ctx);
  const rest = plan.codes.filter((c) => c > (cursor?.after ?? ""));
  const chunk = rest.slice(0, PAGE_COURSES);
  return {
    records: chunk.flatMap((c) => plan.byCode.get(c)),
    next: rest.length > PAGE_COURSES ? { after: chunk[chunk.length - 1] } : null,
    skipped: cursor ? undefined : plan.skipped,
  };
}

export default {
  provider: "timetable-feed",
  // By connection id, not slug: a renamed slug would orphan every link, and a
  // slug-based namespace has to fit external_ids.namespace (varchar(96),
  // migration 0069; namespaceOf refuses a longer one). "feed:" + an int is short.
  namespace: (_config, connection) => {
    if (!Number.isSafeInteger(connection?.id)) throw new Error("timetable-feed namespace needs the connection id");
    return `feed:${connection.id}`;
  },
  entities: ["session"],
  serverSafe: true,
  requiresSecret: true,
  configSchema,
  hosts: (config) => config.hosts || [],
  // A pass reads the whole of ONE term: only that term's sessions can be retired.
  retireScope: (config) => ({ termIds: [config.timetableTermId] }),
  fetchPage,
  normalise: (_ctx, _entity, raw) => ({ ok: true, record: raw }),
};
