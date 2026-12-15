// Shared keyword extractor used by chat.js, plans.js, admin.js, and the
// affinity service. One canonical implementation so analytics and learning
// see the same tokens.

// English + common academic stop-words.
const STOP = new Set([
  "i",
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "with",
  "by",
  "from",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "have",
  "has",
  "had",
  "will",
  "would",
  "could",
  "should",
  "may",
  "might",
  "do",
  "does",
  "did",
  "not",
  "no",
  "so",
  "if",
  "my",
  "me",
  "we",
  "us",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "like",
  "more",
  "also",
  "very",
  "just",
  "want",
  "am",
  "about",
  "how",
  "what",
  "which",
  "who",
  "their",
  "they",
  "he",
  "she",
  "his",
  "her",
  "our",
  "your",
  "some",
  "such",
  "can",
  "get",
  "work",
  "use",
  "using",
  "used",
  "course",
  "courses",
  "study",
  "studies",
  "really",
  "know",
  "think",
  "looking",
  "interested",
  "interesting",
  "degree",
  "master",
  "masters",
  "msc",
  "program",
  "programme",
  "university",
  "academic",
  "field",
  "other",
  "than",
  "then",
  "when",
  "where",
  "while",
  "into",
  "over",
  "under",
  "any",
  "all",
  "one",
  "two",
  "new",
  "old",
  "good",
  "great",
  "best",
  "much",
  "many",
  "topic",
  "topics",
  "area",
  "areas",
  "subject",
  "subjects",
  "learn",
  "learning",
  "year",
  "years",
  "first",
  "second",
  "third",
  "fourth",
  "next",
  "last",
  "without",
  "since",
  "because",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "between",
  "among",
  "each",
  "every",
  "most",
  "least",
  "need",
  "needs",
]);

/**
 * Extract a deduplicated list of meaningful keywords from one or more text
 * fields. Lowercased, length > 3, stop-words removed.
 *
 * @param {...(string|null|undefined)} parts free-text fields (interests, ambitions, skills…)
 * @returns {string[]} sorted unique keywords (length-capped to 30)
 */
export function extractKeywords(...parts) {
  const text = parts.filter(Boolean).join(" ");
  if (!text) return [];
  const seen = new Set();
  for (const raw of text
    .toLowerCase()
    .replace(/[^a-z\s-]/g, " ")
    .split(/\s+/)) {
    const w = raw.trim();
    // >64 would overflow course_keyword_affinity.keyword and fail the whole upsert.
    if (w.length > 3 && w.length <= 64 && !STOP.has(w)) seen.add(w);
  }
  // Cap to 30 to keep DB writes bounded.
  return Array.from(seen).slice(0, 30);
}

/**
 * Frequency map version — used by admin.js to rank keywords.
 * @param {Array<{interests?:string,ambitions?:string,skills?:string}>} rows
 * @returns {Array<{word:string,count:number}>} top 20 keywords sorted by frequency.
 */
export function extractKeywordFrequencies(rows) {
  const freq = {};
  for (const row of rows) {
    const words = extractKeywords(row.interests, row.ambitions, row.skills);
    for (const w of words) freq[w] = (freq[w] || 0) + 1;
  }
  return Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([word, count]) => ({ word, count }));
}
