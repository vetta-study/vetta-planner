// The shared lexical vocabulary: one definition of what a word *means* for
// both surfaces that match student text against course text.
//
// Extracted verbatim from api/_lib/courseRetrieval.js (behaviour-preserving —
// see docs/course-search-plan.md §3) so the client-side course search and the
// server-side AI retrieval tokenize identically. Building a second tokenizer
// beside the server's would mean the two disagree about what a word means:
// "uav" would find Unmanned Aerial Systems when the AI suggests it, and
// nothing when a student types it.
//
// What lives here is the *lexicon*, not the *scorer*. Field weights, length
// normalization, accept-rate boosting and the dismissed-course penalty stay in
// api/_lib/courseRetrieval.js — those are tuned for scoring courses against
// interest keywords, and the browse surface legitimately weighs a typed query
// differently. Everything in this file is pure: no DB, no I/O, no config.
//
// Import direction is api/ -> src/, never the reverse (precedent:
// api/_lib/suggestionVerifier.js importing src/lib/planSolver.js).

// Minimal stopword list for tokenizing course text/queries. Deliberately NOT
// api/_lib/keywords.js's extractKeywords: that helper drops tokens of length
// <=3, which would silently discard exactly the short technical acronyms
// (ML, AI, CFD, FEA) that tags/queries in this domain rely on most.
export const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "into",
  "your",
  "are",
  "was",
  "were",
  "has",
  "have",
  "had",
  // H2 — German function words. TUM catalogue content is partly German
  // (Kernkompetenzen, Semesterarbeit, Masterarbeit, module descriptions in
  // German), and these were previously scored/length-counted like any other
  // term: they never contribute lexical relevance (they're function words,
  // not domain terms) but did inflate docLen, which distorts the BM25-lite
  // length normalizer against otherwise well-matched German content.
  "der",
  "die",
  "das",
  "und",
  "für",
  "über",
  "während",
  "mit",
  "von",
  "im",
  "des",
  "den",
  "eine",
  "einen",
  "zur",
  "zum",
  "oder",
  "ist",
  "sich",
  "auch",
  "sind",
]);

// H2 — domain acronym <-> multi-word-phrase expansion, applied at tokenize
// time so a query in one form matches catalogue text in the other (e.g.
// query "machine learning" vs. a course tagged "ML", or vice versa). Seeded
// from real aerospace/CS/engineering terms this catalogue's tags/names use.
// Deliberately excludes short common English words as acronyms (e.g. no
// "me"->"mechanical engineering", no "ee"->"electrical engineering") since
// those would silently misfire on ordinary prose.
export const ACRONYM_EXPANSIONS = new Map([
  ["ml", ["machine", "learning"]],
  ["ai", ["artificial", "intelligence"]],
  ["cfd", ["computational", "fluid", "dynamics"]],
  ["fea", ["finite", "element", "analysis"]],
  ["fem", ["finite", "element", "method"]],
  ["gnc", ["guidance", "navigation", "control"]],
  ["cad", ["computer", "aided", "design"]],
  ["cam", ["computer", "aided", "manufacturing"]],
  ["uav", ["unmanned", "aerial", "vehicle"]],
  ["uas", ["unmanned", "aerial", "system"]],
  ["hpc", ["high", "performance", "computing"]],
  ["nlp", ["natural", "language", "processing"]],
  ["vr", ["virtual", "reality"]],
  ["ar", ["augmented", "reality"]],
  ["ux", ["user", "experience"]],
  ["ui", ["user", "interface"]],
  ["rf", ["radio", "frequency"]],
  ["gps", ["global", "positioning", "system"]],
  ["cnc", ["computer", "numerical", "control"]],
  ["rl", ["reinforcement", "learning"]],
  ["dl", ["deep", "learning"]],
  ["cv", ["computer", "vision"]],
  ["hci", ["human", "computer", "interaction"]],
  ["atc", ["air", "traffic", "control"]],
  ["ndt", ["non", "destructive", "testing"]],
  ["lca", ["life", "cycle", "assessment"]],
]);

// Inverse of ACRONYM_EXPANSIONS, keyed by the stemmed expansion phrase
// (space-joined) so a query/doc written out in full also picks up the
// acronym form. Each word is passed through foldSuffix here too — the actual
// token stream this is matched against has already been suffix-folded
// (e.g. "dynamics" -> "dynamic"), so the lookup key must match that folded
// form or the phrase would never hit. Built once at module load.
export const PHRASE_TO_ACRONYM = new Map(
  Array.from(ACRONYM_EXPANSIONS.entries()).map(([acronym, words]) => [
    words.map((w) => foldSuffix(w)).join(" "),
    acronym,
  ])
);
const MAX_PHRASE_LEN = Math.max(...Array.from(ACRONYM_EXPANSIONS.values(), (w) => w.length));
// The first word of every phrase above. expandSynonyms() only builds a window
// string where one starts: most tokens start no phrase, and slicing + joining
// a window at every position was half of Browse's index build (07 §5 S1.9).
const PHRASE_FIRST_WORDS = new Set(Array.from(PHRASE_TO_ACRONYM.keys(), (phrase) => phrase.split(" ")[0]));

// UK/US spelling pairs relevant to a European catalogue rendered partly in
// British English — every UK form normalizes to its US canonical, so either
// spelling matches the other without needing a reverse entry.
export const SPELLING_TO_CANONICAL = new Map([
  ["optimisation", "optimization"],
  ["optimise", "optimize"],
  ["optimised", "optimized"],
  ["optimising", "optimizing"],
  ["modelling", "modeling"],
  ["colour", "color"],
  ["analyse", "analyze"],
  ["analysed", "analyzed"],
  ["analysing", "analyzing"],
  ["catalogue", "catalog"],
  ["licence", "license"],
  ["programme", "program"],
  ["behaviour", "behavior"],
  ["centre", "center"],
  ["fibre", "fiber"],
  ["aerofoil", "airfoil"],
]);

// H2 — light suffix-fold, not a full Porter stemmer: strips a trailing "es"
// or "s" plural only when the remaining stem is long enough (>4 chars) to be
// unambiguous ("dynamics"->"dynamic", "aerodynamics"->"aerodynamic"). Short
// words are left untouched, and "ss" endings (e.g. "class") are guarded
// against so those aren't mis-stemmed to "clas". Known, accepted imprecision
// (cheap normalization, not real morphology): a handful of words that
// already end in "is"/"us"/etc. also get an "s" stripped (e.g.
// "analysis"->"analysi") — harmless for matching quality since the exact
// same fold is applied uniformly to every query and every document.
export function foldSuffix(word) {
  if (word.length > 6 && word.endsWith("es")) {
    const stem = word.slice(0, -2);
    if (stem.length > 4) return stem;
  }
  if (word.length > 5 && word.endsWith("s") && !word.endsWith("ss")) {
    const stem = word.slice(0, -1);
    if (stem.length > 4) return stem;
  }
  return word;
}

// Additive: appends the acronym/expansion tokens a phrase or single token
// implies, on top of (never instead of) the tokens already present, so both
// the acronym form and the spelled-out form end up sharing overlapping
// tokens regardless of which one a document/query actually used.
export function expandSynonyms(tokens) {
  const out = tokens.slice();
  for (const token of tokens) {
    const expansion = ACRONYM_EXPANSIONS.get(token);
    // Fold each expansion word the same way tokenize() folds every other
    // token, so e.g. "cfd" expands to the same "dynamic" (not "dynamics")
    // that a literal "...dynamics" query would produce — otherwise the two
    // forms could drift apart on exactly the terms this is meant to unify.
    if (expansion) out.push(...expansion.map((w) => foldSuffix(w)));
  }
  for (let n = MAX_PHRASE_LEN; n >= 2; n--) {
    for (let i = 0; i + n <= tokens.length; i++) {
      if (!PHRASE_FIRST_WORDS.has(tokens[i])) continue;
      const acronym = PHRASE_TO_ACRONYM.get(tokens.slice(i, i + n).join(" "));
      if (acronym) out.push(acronym);
    }
  }
  return out;
}

/**
 * Lowercase and strip diacritics ("Strömung" -> "stromung", "Straße" ->
 * "strasse"). Runs before the [^a-z0-9] split below: without it every
 * accented letter was a word boundary, so "Strömungsmechanik" tokenized to
 * "str" + "mungsmechanik" and matched neither itself typed on an English
 * keyboard nor anything else. ß has no NFKD decomposition, hence the explicit
 * "ss".
 * @param {string} text
 * @returns {string}
 */
export function foldDiacritics(text) {
  return String(text)
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
}

// STOPWORDS holds "für"; tokenize() compares already-folded words.
const FOLDED_STOPWORDS = new Set([...STOPWORDS].map(foldDiacritics));

// A vowel or q directly before "ue" keeps it: "neue", "Quelle", "Steuer".
const KEEPS_UE = new Set(["a", "e", "i", "o", "u", "q"]);

/**
 * German2 digraph normalisation (Lucene GermanNormalizationFilter): "ae" ->
 * "a", "oe" -> "o", and "ue" -> "u" unless it follows a vowel or "q". This is
 * how a German keyboard-less student writes an umlaut ("Stroemung" for
 * "Strömung"), and foldDiacritics() already turns the umlaut itself into the
 * bare vowel, so both spellings meet at "stromung".
 *
 * NOT part of the default tokenize(): applied to English it damages words
 * ("blue" -> "blu", "true" -> "tru"). Browse applies it to German index fields
 * only and tries it as an extra form on query words (engine.js), and the
 * server-side AI retrieval never applies it.
 * @param {string} word an already-lowercased, diacritic-folded word
 * @returns {string}
 */
export function foldGermanDigraphs(word) {
  if (!/[aou]e/.test(word)) return word;
  let out = "";
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    const digraph = word[i + 1] === "e" && (ch === "a" || ch === "o" || (ch === "u" && !KEEPS_UE.has(word[i - 1])));
    out += ch;
    if (digraph) i++;
  }
  return out;
}

/**
 * Lowercase, fold diacritics, split on non-alphanumeric, drop 1-char tokens
 * and stopwords (English + German — H2), fold plural suffixes, normalize
 * UK/US spelling variants, and expand domain acronyms <-> their spelled-out
 * phrases in both directions (H2). Applied identically to catalogue text and
 * to queries, so every expansion/normalization step is automatically
 * bidirectional.
 *
 * `options.lang === "de"` additionally applies foldGermanDigraphs() to every
 * word before the stopword check, so "fuer" is dropped like "für". Callers
 * that pass no options (the server AI ranker) get exactly the pre-option
 * behaviour.
 * @param {string|null|undefined} text
 * @param {{lang?: string}} [options]
 * @returns {string[]}
 */
export function tokenize(text, options) {
  return expandSynonyms(baseTokens(text, options));
}

/**
 * tokenize() without the acronym/phrase expansion step: the words the text
 * actually contains, normalised. Browse indexes these in the text's own
 * field and the expansions in a separate, lower-weight field (07 §5 S1.5),
 * so "dynamics" stops ranking a course that only ever wrote "CFD" first.
 *
 * `options.cache`, a Map the caller owns, memoises the per-word steps: a
 * catalogue repeats the same few thousand words hundreds of thousands of
 * times, and Browse's index build tokenizes all of them (07 §5 S1.9). One
 * cache per `lang` — the German reading of a word differs.
 * @param {string|null|undefined} text
 * @param {{lang?: string, cache?: Map<string, string>}} [options]
 * @returns {string[]}
 */
export function baseTokens(text, options) {
  if (!text) return [];
  const german = options?.lang === "de";
  const cache = options?.cache;
  const base = [];
  for (const raw of foldDiacritics(text).split(/[^a-z0-9]+/)) {
    let token = cache?.get(raw);
    if (token === undefined) {
      token = normalizeWord(raw, german);
      cache?.set(raw, token);
    }
    if (token) base.push(token);
  }
  return base;
}

// One already diacritic-folded word -> its token, or "" when it is dropped.
function normalizeWord(raw, german) {
  const word = german ? foldGermanDigraphs(raw) : raw;
  if (word.length < 2 || FOLDED_STOPWORDS.has(word)) return "";
  const folded = foldSuffix(word);
  return SPELLING_TO_CANONICAL.get(folded) || folded;
}

// Moved here from validation.js. Deliberately NOT tokenize() above: no
// stop-words, no synonym expansion, length > 3 — see the doc comment.
/**
 * Tiny tokenizer for computeRemovalPlan's interest-alignment ranking — mirrors
 * api/_lib/keywords.js's extractKeywords rules (lowercase, strip non-alpha,
 * length>3) without importing that server-only module from this
 * client-bundled file, and without its stop-word list: a ranking *heuristic*
 * tolerates the occasional stop-word overlap fine, it doesn't need
 * extractKeywords' DB-write-bounding precision. Exported so src/App.jsx can
 * build a matching `interestKeywords` array from the student's free-text
 * ambitions/skills fields client-side — same rules the server applies via
 * extractKeywords, so a course ranks the same regardless of which path
 * suggested its removal.
 *
 * @param {...(string|null|undefined)} parts free-text fields
 * @returns {string[]}
 */
export function tokenizeInterests(...parts) {
  const text = parts.filter(Boolean).join(" ");
  if (!text) return [];
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^a-z\s-]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 3)
    )
  );
}
