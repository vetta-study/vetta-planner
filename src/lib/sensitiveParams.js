// Query parameters that carry a capability — the coordinator dashboard's
// 30-day token today, any key/code/ticket a later link adds. They must never
// reach an analytics or error sink (PostHog $current_url, Sentry request.url,
// breadcrumbs): register OPEN-39.
const SENSITIVE = new Set(["token", "key", "code", "ticket", "access_token", "id_token", "__clerk_ticket"]);

/**
 * Remove sensitive query parameters from a full URL, a path+query, or a bare
 * "?query". Anything that does not parse comes back unchanged.
 */
export function stripSensitiveParams(value) {
  if (typeof value !== "string" || !value.includes("?")) return value;
  const bare = value.startsWith("?");
  let url;
  try {
    url = new URL(value, "https://placeholder.invalid");
  } catch {
    return value;
  }
  let changed = false;
  for (const name of [...url.searchParams.keys()]) {
    if (SENSITIVE.has(name.toLowerCase())) {
      url.searchParams.delete(name);
      changed = true;
    }
  }
  if (!changed) return value;
  if (bare) return url.search;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return url.href;
  return url.pathname + url.search + url.hash;
}
