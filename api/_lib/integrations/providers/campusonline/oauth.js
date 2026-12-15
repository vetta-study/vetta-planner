// OAuth2 client credentials against CAMPUSonline Public REST (docs/integrations/
// 03-spec.md §I2a "co-oauth"). Inert until TUM grants a client: with no sealed
// client secret nothing here runs (the runner refuses first, 409 secret_missing).
//
// - The client secret is read through ctx.secret() and sent only in the body of
//   the token POST (safeHttp.postForm: allowlisted https host, no redirect).
// - The access token lives in memory for the slice that asked for it — a
//   WeakMap on ctx — and is never stored, logged, put in a cursor or an error.
//   (safeHttp errors carry { code, status, host } only.)
// - One refresh and one retry when a resource call answers 401.

import { SafeHttpError } from "../../safeHttp.js";
import { listOf, listPaging } from "./oauthFields.js";

const EXPIRY_MARGIN_MS = 30_000;
const DEFAULT_LIFETIME_S = 300; // NavigaTUM's scraper reports 300 s [D]
export const PAGE_SIZE = 100;
export const MAX_RECORDS = 20_000; // a list longer than this is a server ignoring `offset`, not data
// listPage starts no page with less than this left before the slice deadline.
const LIST_PAGE_RESERVE_MS = 5_000;

/** An authorisation problem a retry cannot fix (no secret, token refused): fails the run at once. */
export class OAuthError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
    this.fatal = true;
  }
}

const tokens = new WeakMap(); // ctx -> { value, expiresAt }

async function requestToken(ctx) {
  const secret = await ctx.secret();
  if (!secret) throw new OAuthError("secret_missing", "The client secret is not set for this connection");
  const { clientId, scopes } = ctx.config;
  const fields = { grant_type: "client_credentials", client_id: clientId, client_secret: secret };
  if (scopes?.length) fields.scope = scopes.join(" ");
  let body;
  try {
    body = await ctx.http.postForm(ctx.config.authUrl, fields);
  } catch (err) {
    if (err?.code === "http_status" && [400, 401, 403].includes(err.status))
      throw new OAuthError("auth_refused", `CAMPUSonline refused the client credentials (${err.status})`);
    throw err;
  }
  if (typeof body?.access_token !== "string" || !body.access_token)
    throw new OAuthError("auth_refused", "The token response held no access token");
  const lifetime = Number(body.expires_in) > 0 ? Number(body.expires_in) : DEFAULT_LIFETIME_S;
  return { value: body.access_token, expiresAt: ctx.now() + lifetime * 1000 - EXPIRY_MARGIN_MS };
}

async function accessToken(ctx, { fresh = false } = {}) {
  const have = tokens.get(ctx);
  if (!fresh && have && have.expiresAt > ctx.now()) return have.value;
  const token = await requestToken(ctx);
  tokens.set(ctx, token);
  return token.value;
}

/** GET one resource page as JSON; refreshes the token once on 401. */
export async function apiGet(ctx, url) {
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken(ctx, { fresh: attempt > 0 });
    try {
      return await ctx.http.getJson(url, { authorization: `Bearer ${token}` });
    } catch (err) {
      if (err?.code === "http_status" && err.status === 401 && attempt === 0) continue;
      if (err?.code === "http_status" && (err.status === 401 || err.status === 403))
        throw new OAuthError("auth_refused", `CAMPUSonline refused the request (${err.status})`);
      throw err;
    }
  }
}

// baseUrl keeps its own path ("…/tumonline") and the resource path is appended to it.
const resourceUrl = (config, path, params) => {
  const url = new URL(`${config.baseUrl.replace(/\/+$/, "")}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  return url.toString();
};

/**
 * One page of a list resource. `cursor` is { offset } (opaque to the core); `extra` are further
 * query parameters (the term, config.filters), which never override offset/limit.
 *
 * Where the list ends: at the response's record total when it carries one, else where its next
 * link says, else at the first EMPTY page — a short page is not the last one, because a server
 * whose own page cap is below PAGE_SIZE answers every page short. The next offset moves by what
 * the page actually held. Starts no page with less than LIST_PAGE_RESERVE_MS left before the
 * slice deadline (SafeHttpError "deadline": the runner pauses; the next slice asks for the
 * same page again).
 * @returns {Promise<{ records: object[], next: { offset: number }|null }>}
 */
export async function listPage(ctx, path, cursor, extra = {}) {
  if (Number.isFinite(ctx.deadline) && ctx.now() + LIST_PAGE_RESERVE_MS >= ctx.deadline)
    throw new SafeHttpError("deadline");
  const offset = Number.isInteger(cursor?.offset) ? cursor.offset : 0;
  const body = await apiGet(ctx, resourceUrl(ctx.config, path, { ...extra, offset, limit: PAGE_SIZE }));
  const records = listOf(body);
  const end = offset + records.length;
  const { total, more } = listPaging(body);
  const last = !records.length || (total !== undefined ? end >= total : more === false);
  if (last) return { records, next: null };
  // A server that ignores `offset` answers every page with the same records: without
  // this the run (or a resumed slice) would page forever.
  if (end >= MAX_RECORDS)
    throw new OAuthError(
      "list_too_long",
      `${path} still has records after ${MAX_RECORDS}: check that it honours offset`
    );
  return { records, next: { offset: end } };
}
