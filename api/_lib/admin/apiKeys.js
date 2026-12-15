// Admin API-key actions (docs/integrations/03-spec.md §I4.6), routed by
// api/admin/[action].js as integrations-api-keys (GET), integrations-api-key-create
// and integrations-api-key-revoke (POST). ctx comes from requireAdmin: the
// caller administers ctx.tenant (or is the verified platform owner), and every
// key is created for, listed from and revoked within ctx.tenant only — the
// body can never name another tenant (founder decision F6: keys go to the
// tenant's own university).
//
// Creating a key 404s unless featureFlags.integrations AND featureFlags.publicApi
// are exactly true, checked before any read (the integrations guard, with this
// feature's flag test). Listing and revoking need only requireAdmin: /api/v1
// answers on publicApi alone and a flag can be switched off (and on again) while
// keys are live, so a leaked key must stay revocable whatever the flags say.
// Then an IP limit in the actions' OWN buckets, never the
// "integrations" one that run ticks use — a running sync must not block
// creating or revoking a key. Revoking is the emergency action (a leaked key),
// so it gets a bucket of its own and a far higher limit than create/list.
// The full key is in the create response only; no other response carries it
// or its hash.

import { schema } from "../../../db/client.js";
import { publicApiEnabled } from "../oeapi/auth.js";
import { createApiKey, isKeyId, keyOut, listApiKeys, revokeApiKey, validateKeyInput } from "../oeapi/keys.js";
import { guard, integrationsEnabled } from "./integrations.js";

const canIssue = (tenant) => integrationsEnabled(tenant) && publicApiEnabled(tenant);
const always = () => true;

const ISSUE = { enabled: canIssue, bucket: "api-keys", limit: 60 };
const LIST = { enabled: always, bucket: "api-keys", limit: 60 };
const REVOKE = { enabled: always, bucket: "api-key-revoke", limit: 300 };
async function logEvent(ctx, type, payload) {
  await ctx.db.insert(schema.events).values({ tenantId: ctx.tenant.id, userId: ctx.user?.id ?? null, type, payload });
}

export async function handleApiKeys(req, res, ctx) {
  if (!(await guard(req, res, ctx, "GET", LIST))) return;
  const keys = await listApiKeys(ctx.db, ctx.tenant.id);
  return res.status(200).json({ keys: keys.map((k) => keyOut(k)) });
}

export async function handleApiKeyCreate(req, res, ctx) {
  if (!(await guard(req, res, ctx, "POST", ISSUE))) return;
  const input = validateKeyInput(req.body || {});
  if (input.error) return res.status(400).json({ error: input.error });
  const created = await createApiKey(ctx.db, ctx.tenant.id, { ...input.value, createdBy: ctx.user?.id || "admin" });
  if (created.error) return res.status(409).json({ error: created.error });
  await logEvent(ctx, "api_key_create", { keyId: created.row.id, keyPrefix: created.row.keyPrefix });
  res.setHeader("Cache-Control", "no-store");
  return res.status(201).json({ key: created.key, apiKey: keyOut(created.row) });
}

export async function handleApiKeyRevoke(req, res, ctx) {
  if (!(await guard(req, res, ctx, "POST", REVOKE))) return;
  const id = Number(req.body?.id);
  if (!isKeyId(id)) return res.status(400).json({ error: "id must be a key id" });
  const row = await revokeApiKey(ctx.db, ctx.tenant.id, id);
  if (!row) return res.status(404).json({ error: "Key not found" });
  await logEvent(ctx, "api_key_revoke", { keyId: row.id, keyPrefix: row.keyPrefix });
  return res.status(200).json({ apiKey: keyOut(row) });
}
