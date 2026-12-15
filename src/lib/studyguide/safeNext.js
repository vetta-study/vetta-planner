// Where a student lands after joining (06-spec §4.1, S-15). A strict allowlist:
// only a path under this tenant's own study guide. Everything else — absolute
// URLs, protocol-relative `//evil`, encoded slashes, another tenant, the join
// page itself, `javascript:` — returns null and the caller falls back to the
// planner.

export function safeNext(raw, slug) {
  if (typeof raw !== "string" || raw.length > 512) return null;
  if (typeof slug !== "string" || !/^[a-z0-9-]+$/.test(slug)) return null;
  const re = new RegExp(`^/${slug}/guide(?:/[A-Za-z0-9._~%-]+)*/?(?:\\?[A-Za-z0-9._~%&=,+-]*)?$`);
  if (!re.test(raw) || raw.includes("//") || raw.includes("\\")) return null;
  // An encoded slash or backslash in the PATH could turn a segment into a new
  // root once decoded; the query string may carry them (a search for "a/b").
  const path = raw.split("?")[0];
  if (/%2f|%5c/i.test(path)) return null;
  // A "." or ".." segment (literal or %2e-encoded) is normalised away by the
  // browser, so /x/guide/../../owner would leave the guide.
  if (path.split("/").some((seg) => /^(?:\.|%2e){1,2}$/i.test(seg))) return null;
  return raw;
}
