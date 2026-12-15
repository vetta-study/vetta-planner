// University login (SSO) — the browser's half (docs/plans/2026-10-04-university-login-spec.md §9).
//
// SSO_SLUGS is the client routing list, like PSEUDONYMOUS_SLUGS
// (src/lib/pseudonymous.js): it lets the route guard send a signed-out visitor
// to /<slug>/login without a network call. It opens nothing on the server —
// api/sso/[action].js answers [] / 404 unless a provider row is `live`. Empty
// until a university goes live (spec §14: through scripts/sso-provider.mjs).

const SSO_SLUGS = [];

export function isSsoSlug(slug) {
  return SSO_SLUGS.includes(slug);
}

/** "TUM-Kennung" on the German UI when the provider has one, else the English label. */
export function providerDisplayName(label, locale) {
  if (!label || typeof label !== "object") return "";
  return (locale === "de" ? label.de || label.en : label.en || label.de) || "";
}

/** The start URL for one provider. A GET navigation, never a <form> (spec §8.2, CSP form-action). */
export function ssoStartUrl(slug, providerSlug, next) {
  const q = new URLSearchParams({ tenant: slug, provider: providerSlug });
  if (next) q.set("next", next);
  return `/api/sso/start?${q}`;
}

// Error codes the completion page can show; anything else reads as the generic error.
export const SSO_ERROR_CODES = [
  "state_invalid",
  "attribute_missing",
  "already_linked",
  "not_available",
  "account_gone",
  "vetta_sign_in_required",
];
