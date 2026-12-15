// Results-page state lives in the URL (06-spec §2.2, R4), so a search is
// shareable and Back works: ?q=&period=1,3&ec=5&lang=en&track=DFI&assess=project&sort=relevance.
// Unknown or malformed values are dropped, never trusted.

import { parseGuideYear } from "./asOf.js";
import { EMPTY_FILTERS, FACETS } from "./facets.js";

const NUMERIC = new Set(["period", "ec"]);
const VALUE_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SORTS = ["programme", "relevance"];

export function parseGuideUrl(search) {
  const params = new URLSearchParams(search || "");
  const filters = { ...EMPTY_FILTERS };
  for (const facet of FACETS) {
    const raw = params.get(facet);
    if (!raw) continue;
    const values = raw
      .split(",")
      .filter((v) => VALUE_RE.test(v))
      .map((v) => (NUMERIC.has(facet) ? Number(v) : v))
      .filter((v) => (NUMERIC.has(facet) ? Number.isFinite(v) : true));
    filters[facet] = [...new Set(values)].slice(0, 20);
  }
  const q = (params.get("q") || "").slice(0, 200);
  const sortRaw = params.get("sort");
  const sort = SORTS.includes(sortRaw) ? sortRaw : null;
  return { q, filters, sort };
}

// S3 (studyguide-next §8.3): the academic year a page shows lives in `?year=`.

/** The `?year=` of a guide URL ("2025-26"), or null when absent or malformed — never trusted. */
export function readYearParam(search) {
  const raw = new URLSearchParams(search || "").get("year");
  return raw && parseGuideYear(raw) ? raw : null;
}

/** `search` with `year` set, or removed when null; every other parameter stays. */
export function withYearParam(search, year) {
  const params = new URLSearchParams(search || "");
  if (year) params.set("year", year);
  else params.delete("year");
  const s = params.toString();
  return s ? `?${s}` : "";
}

export function buildGuideSearch({ q, filters, sort }) {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  for (const facet of FACETS) {
    const values = filters?.[facet] || [];
    if (values.length) params.set(facet, values.join(","));
  }
  if (sort) params.set("sort", sort);
  const s = params.toString();
  return s ? `?${s}` : "";
}
