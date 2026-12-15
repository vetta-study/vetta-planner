// The one file in this codebase allowed to import minisearch
// (docs/course-search-plan.md §4). Everything the search feature knows about
// an inverted index lives behind `getIndex()`; swapping minisearch for another
// engine is a rewrite of this file and nothing else.
//
// Three decisions here are load-bearing and are NOT free to move:
//
//   1. The import is dynamic (`await import("minisearch")`). BrowseElectives is
//      statically imported at src/App.jsx:58, so a static import would put the
//      library in the entry chunk and download it for every student on the
//      landing page, including everyone who never opens Browse (§12). The build
//      is already deferred to browser idle (§13), so the await costs nothing.
//   2. The index is memoised by ARRAY IDENTITY in a module-level WeakMap, and
//      nothing is wired into useCatalogue or App.jsx (§5, "Index lifecycle —
//      no lifecycle code"). This used to be load-bearing for a second reason:
//      useCatalogue had a TU Delft branch that called setCatalogueReady(true)
//      WITHOUT calling applyCourses, so an index built inside the fetch's
//      success path would silently not have existed there. That branch is gone
//      (#125 — it was serving a stale seed catalogue with wrong prereqs), so
//      today there is one path, not two. Memoising on the array the component
//      renders is still the right shape: it needs no lifecycle code at all and
//      rebuilds for free whenever that array is reassigned.
//   3. Tokenizing routes through src/lib/lexicon.js, the same vocabulary the
//      server-side AI retrieval uses, so both surfaces agree on what a word
//      means: "uav" finds a course whose description says "unmanned aerial
//      vehicle" here for exactly the reason it does there.
//
// This module returns COURSE CODES PLUS MATCH METADATA, never text (§4). The
// component already holds the localized course objects; the index must not
// become a second, staler copy of them — hence `storeFields: []`.
//
// No React, no DOM, no tenant branch.

import {
  baseTokens,
  expandSynonyms,
  foldDiacritics,
  foldGermanDigraphs,
  foldSuffix,
  SPELLING_TO_CANONICAL,
  tokenize,
} from "../lexicon.js";
import {
  compoundParts,
  countPartCandidates,
  keepFrequentParts,
  MIN_COMPOUND_LENGTH,
  splitCompound,
} from "./decompound.js";
import { EXPANSIONS_FIELD, extractSearchDoc, weightForField } from "./fields.js";

// German2 digraph folding (07 §5 S1.1) runs on German index fields and as an
// extra form of each query word — never on English text, where it would turn
// "blue" into "blu". lexicon.tokenize() without options stays byte-identical
// for the server-side AI ranker.
const GERMAN = Object.freeze({ lang: "de" });

function isGermanField(field) {
  return field.endsWith("_de");
}

// §6.2. minisearch v7.2.0's own defaults are { k: 1.2, b: 0.7, d: 0.5 }
// (node_modules/minisearch/dist/es/index.js:1918). We keep k and d and cap b:
// descriptions in the larger catalogue span 0–5,009 characters, and at b = 0.7
// the length normaliser lets short stubs systematically outrank substantial
// entries. Set once, on the constructor's searchOptions, so there is exactly
// one definition of the scoring model rather than one per query pass.
const BM25 = Object.freeze({ k: 1.2, b: 0.5, d: 0.5 });

// §6.3. Fuzzy matching is switched OFF at or below this length. minisearch
// computes maxDistance as Math.round(term.length * fuzzy) (:1591), which is 1
// even for a 3-character term — enough for "cfd" to match "cad", "cdf" and most
// other three-letter codes in the catalogue. The guard applies to the rescue
// pass too: a wrong course under "closest matches" is still a wrong course.
const MIN_FUZZY_TERM_LENGTH = 4;

// 07 §5 S1.4. Prefix matching on the word under the cursor starts at this
// length: two letters prefix-match too much of any vocabulary to rank on.
const MIN_PREFIX_LENGTH = 3;

// ...unless those two letters are no word the catalogue writes. "KI" is a real
// term (the AI courses say it) and stays exact; "pr" in "research pr" is only
// ever the start of a word, and without a prefix it ANDed the query to nothing
// — the commonest zero result of the TUM pilot. Algolia, Meilisearch and
// Typesense all prefix the last word from its first letter.
const SHORT_PREFIX_LENGTH = 2;

// The number part of a module code: "1000" of LRG1000, "001" of AE4ASM001,
// "000219" of WI000219_E — the last run of digits.
const CODE_NUMBER = /(\d+)[a-z_]*$/;

// 07 §5 S1.5: "weight 0.4–0.5" for query terms the acronym lexicon added.
const EXPANSION_QUERY_BOOST = 0.45;

const STRICT_FUZZY = 0.2;
const RESCUE_FUZZY = 0.3;

// Keyed by the courses array itself, so a component that re-renders with the
// same `C` reference gets the same index and a reassigned `C` gets a new one.
// WeakMap, not Map: when the old array is dropped, so is its index.
const INDEX_CACHE = new WeakMap();

// A non-array argument still needs an object to key the WeakMap on. Everything
// degrades to this one shared, permanently empty index rather than throwing —
// a search box that finds nothing is recoverable, a render that throws is not.
const NO_COURSES = Object.freeze([]);

// §13: off the first-paint critical path. requestIdleCallback where it exists,
// setTimeout everywhere else (Safari, and Node under test).
function scheduleIdle(run) {
  const idle = globalThis.requestIdleCallback;
  if (typeof idle === "function") {
    idle(run, { timeout: 2000 });
    return;
  }
  setTimeout(run, 0);
}

// ── Building in slices (07 §5 S1.9) ───────────────────────────────────────
// The build used to be ONE main-thread task of 0.5–0.9 s on a laptop, several
// seconds on a phone: a student typing into the box while it ran saw the page
// freeze. It now gives the main thread back every SLICE_MS, so input and
// paint interleave with it, and never runs a single task much longer than
// that. A Web Worker was measured and not taken: handing the finished index
// back (toJSON, structured clone, loadJS) cost ~250–450 ms of main-thread
// work in one or two tasks for TUM, and a module-worker bundle cannot be
// verified under Vitest/jsdom.
const SLICE_MS = 12;
const now = () => globalThis.performance?.now?.() ?? Date.now();
const yieldToMain = () => new Promise((resolve) => setTimeout(resolve, 0));

async function inSlices(items, fn) {
  let sliceStart = now();
  for (let i = 0; i < items.length; i++) {
    fn(items[i]);
    if (now() - sliceStart > SLICE_MS) {
      await yieldToMain();
      sliceStart = now();
    }
  }
}

// Every key extractSearchDoc emits is indexed, `id` excluded because it merely
// duplicates `code`. The `<field>_<locale>` keys are discovered here at runtime
// rather than hardcoded: fields.js grows a slot for whatever languages a course
// actually carries, and a locale added later must not need an edit here.
function collectFields(docs) {
  const fields = new Set();
  for (const doc of docs) {
    for (const key of Object.keys(doc)) {
      if (key !== "id") fields.add(key);
    }
  }
  return Array.from(fields);
}

// The last word the student typed, normalised the same way lexicon.tokenize()
// normalises every other token, so it can be compared against the terms
// minisearch is about to look up.
//
// Why not simply "the last term": lexicon.tokenize() APPENDS acronym/phrase
// expansions to the end of the token stream, so for the query "cfd" the last
// term is "dynamic", not "cfd". Prefixing the expansion instead of the word
// under the cursor is not what §6.3 asks for.
// Splits on the same non-alphanumeric boundary lexicon.tokenize() splits on,
// so a word here corresponds to the token (or tokens) the lexicon makes of it.
function splitWords(text) {
  return foldDiacritics(text).split(/[^a-z0-9]+/);
}

// Both readings of the last word — as typed, and with its German digraphs
// folded — so "stroemung" prefix-matches "stromungsmechanik" in a German
// field while "stroemung" itself stays the English-side term.
function lastTypedTerms(query) {
  const words = splitWords(query);
  let last = "";
  for (const word of words) {
    if (word) last = word;
  }
  const terms = new Set();
  if (!last) return terms;
  for (const form of [last, foldGermanDigraphs(last)]) {
    const folded = foldSuffix(form);
    terms.add(SPELLING_TO_CANONICAL.get(folded) || folded);
  }
  return terms;
}

// German fields whose compounds are split into a `<field>Parts_de` sibling
// (07 §5 S1.2). Assessment and prerequisite prose is left alone: its compounds
// ("Prüfungsleistung", "Grundlagenkenntnisse") are what nobody searches for.
const PART_SOURCE_FIELDS = ["name_de", "tags_de", "desc_de"];

// "desc_de" -> "descParts_de". fields.js weighs a Parts field at
// DECOMPOUND_WEIGHT times its source field, so the split parts never compete
// with the words the course actually wrote.
function partsFieldOf(field) {
  const at = field.indexOf("_");
  return `${field.slice(0, at)}Parts${field.slice(at)}`;
}

// Every field of every document through the lexicon, exactly once: German
// fields with digraph folding, everything else plain. Each field keeps the
// words it actually contains; what the acronym lexicon ADDS ("cfd" ->
// "computational fluid dynamic", and back) goes to the one EXPANSIONS_FIELD
// (07 §5 S1.5). Then the decompounder's vocabulary from the German tokens,
// the Parts fields from it, and every term's document frequency (the soft-AND
// pass and the compound splitter both ask it).
async function tokenizeDocs(docs, textFields) {
  const germanFields = textFields.filter(isGermanField);
  // One word cache per reading for the whole build (lexicon.baseTokens).
  const plain = { cache: new Map() };
  const german = { ...GERMAN, cache: new Map() };
  // The frequency counts use the full lexicon reading — words plus expansions
  // — which predates the separate field and keeps meaning "courses this term
  // reaches".
  const tokenDocs = [];
  const docFrequency = new Map();
  const partCounts = new Map();
  await inSlices(docs, (doc) => {
    const out = { id: doc.id, [EXPANSIONS_FIELD]: [] };
    const seen = new Set();
    for (const field of textFields) {
      const words = baseTokens(doc[field], isGermanField(field) ? german : plain);
      const all = expandSynonyms(words);
      out[field] = words;
      for (let i = words.length; i < all.length; i++) out[EXPANSIONS_FIELD].push(all[i]);
      for (const term of all) seen.add(term);
      if (germanFields.includes(field)) countPartCandidates(partCounts, all);
    }
    // term -> number of courses whose text reaches it, in any field or language.
    for (const term of seen) docFrequency.set(term, (docFrequency.get(term) || 0) + 1);
    tokenDocs.push(out);
  });

  const partVocab = keepFrequentParts(partCounts);
  const sources = PART_SOURCE_FIELDS.filter((field) => textFields.includes(field));
  const cache = new Map();
  await inSlices(tokenDocs, (tokenDoc) => {
    for (const field of sources) tokenDoc[partsFieldOf(field)] = compoundParts(tokenDoc[field], partVocab, cache);
  });
  return { tokenDocs, docFrequency, partFields: sources.map(partsFieldOf), partVocab };
}

async function buildIndex(courses) {
  // The single dynamic import this whole feature is built around. minisearch
  // ships only a default export (`export { MiniSearch as default }`, :2004).
  const { default: MiniSearch } = await import("minisearch");

  const docs = [];
  const codeByQuery = new Map();
  const codesByNumber = new Map();
  const seen = new Set();
  for (const course of courses) {
    const doc = extractSearchDoc(course);
    const code = doc.code;
    // minisearch throws on a duplicate or missing id, which would take down
    // the whole index over one bad catalogue row.
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const lowered = code.trim().toLowerCase();
    codeByQuery.set(lowered, code);
    const number = lowered.match(CODE_NUMBER)?.[1];
    if (number) codesByNumber.set(number, [...(codesByNumber.get(number) || []), code]);
    docs.push(doc);
  }

  const textFields = collectFields(docs);
  const { tokenDocs, docFrequency, partFields, partVocab } = await tokenizeDocs(docs, textFields);
  const fields = [...textFields, ...partFields, EXPANSIONS_FIELD];
  const mini = new MiniSearch({
    // `id` (= the code) rather than `code`, because `code` is also a searched
    // field and its value here is a token array, not the identifier.
    idField: "id",
    fields,
    // §4: the index never owns display. It hands back codes; rendering reads
    // the localized course object the component already has.
    storeFields: [],
    // Every field arrives ALREADY TOKENIZED (tokenizeDocs below): the lexicon
    // runs once per field, and the decompounder needs those tokens anyway.
    // Tokenizing through the whole-string lexicon rather than minisearch's
    // per-term processTerm matters for two reasons, both checked against
    // minisearch v7.2.0's source:
    //   - the lexicon's phrase->acronym step reads a WINDOW of tokens
    //     ("computational fluid dynamics" -> "cfd"), and processTerm is only
    //     ever handed one term at a time, with no view of its neighbours;
    //   - index-time field length is `new Set(tokens).size` computed from the
    //     tokenize() output BEFORE processTerm runs (:718-721), so terms added
    //     by a processTerm expansion would be scored but never counted, and
    //     BM25's length normalisation would be wrong for exactly the documents
    //     that expanded the most.
    // At search time minisearch hands this hook the query string (:1567) —
    // the rescue pass's flat OR — and the plain lexicon reading applies.
    stringifyField: (value) => value,
    tokenize: (value) => (Array.isArray(value) ? value : tokenize(value)),
    // Identity, deliberately: the default processTerm lowercases, and the
    // lexicon has already lowercased, folded and canonicalised every token.
    processTerm: (term) => term,
    searchOptions: { bm25: BM25 },
  });
  await inSlices(tokenDocs, (tokenDoc) => mini.add(tokenDoc));

  return {
    mini,
    fields,
    codeByQuery,
    codesByNumber,
    size: docs.length,
    docFrequency,
    partVocab,
    splitCache: new Map(),
    vocabByInitial: null,
  };
}

function cloneMatch(match) {
  const out = {};
  for (const term of Object.keys(match)) {
    out[term] = match[term].slice();
  }
  return out;
}

function fieldsOf(match) {
  const fields = new Set();
  for (const term of Object.keys(match)) {
    for (const field of match[term]) fields.add(field);
  }
  return Array.from(fields);
}

// minisearch's result carries `match` (derived term -> the fields it was found
// in), `terms` (those derived terms) and `queryTerms` (the terms the query
// produced before prefix/fuzzy widened them) — :1284-1296. Feature J needs all
// three to say why a course matched, and none of them is course text.
function toHit(result) {
  const match = cloneMatch(result.match);
  return {
    code: result.id,
    score: result.score,
    match,
    matchedTerms: result.terms.slice(),
    queryTerms: result.queryTerms.slice(),
    fields: fieldsOf(match),
    pinned: false,
  };
}

// §6.1. A trimmed query equal (case-insensitively) to a course code pins that
// course first regardless of score — a student who typed a module code wants
// that module, not whatever else scored well on the same string.
//
// 07 §5 S1.4: also with the spaces taken out. "MW 0007" (how some TUM PDFs
// print it) used to reach MW2315 through a fuzzy "0007" ~ "0067"; the de-spaced
// form is the code the student meant. A multi-word topic query de-spaces to
// something that is no course code, so it never pins.
function pinExactCode(hits, built, trimmed) {
  const lowered = trimmed.toLowerCase();
  const code = built.codeByQuery.get(lowered) ?? built.codeByQuery.get(lowered.replace(/\s+/g, ""));
  if (!code) return hits;
  const at = hits.findIndex((hit) => hit.code === code);
  const existing = at === -1 ? null : hits.splice(at, 1)[0];
  const pinned = existing || {
    code,
    score: 0,
    // Not present in `match` when the code never scored (a code that tokenizes
    // to nothing, say), so feature J still gets a field label to render.
    match: { [trimmed.toLowerCase()]: ["code"] },
    matchedTerms: [trimmed.toLowerCase()],
    queryTerms: [trimmed.toLowerCase()],
    fields: ["code"],
  };
  hits.unshift({ ...pinned, pinned: true });
  return hits;
}

// One OR-group per word the student actually typed, each group holding that
// word's lexicon-equivalent forms.
//
// This is what "multi-term queries combine with AND" (§6.3) has to mean once a
// shared lexicon is in play. A flat AND over lexicon.tokenize()'s output would
// AND the EXPANSIONS together: "uav" becomes ["uav", "unmanned", "aerial",
// "vehicle"] and would then demand all four, which no real course satisfies —
// "Fundamentals of Aircraft Operations" writes "unmanned aerial vehicles",
// whose plural folds to "vehicl", and the lexicon's reverse phrase map is keyed
// on "vehicle", so that course never gets a "uav" token either. Verified
// against lexicon.js, not assumed. Grouping instead reads as "every word you
// typed must be there, in any of its forms", which is the promise §6.3 makes.
//
// A hyphenated module code therefore contributes one required group per part.
//
// Each word also carries its German reading (07 §5 S1.1): the terms its
// digraph-folded form produces that the plain form does not. Those are only
// ever searched against German fields — see groupSpec(). A word that is a
// stopword in either reading ("fuer" is "für") is not a word the student
// needs matched.
//
// Query-only fillers (07 §5 S1.3) are dropped too, as long as a word that is
// not one remains: "courses about sustainability" asks for sustainability, and
// no course description says "courses about". They are not lexicon stopwords
// — "module" and "course" are real words in course text, just never the thing
// a student is looking for.
//
// A query that is NOTHING but "des" still being typed (no space after it yet)
// keeps it as a literal prefix term: pilot students typing "Design" got an
// empty list at its third letter, because the whole query had been dropped as
// a German article. Only stopwords in PREFIX_STOPWORDS: "die", "the", "for" or
// "und" typed alone are whole words far more often, and as prefixes they
// listed 450–600 courses on every pause.
const PREFIX_STOPWORDS = new Set(["des"]);

function queryWords(trimmed, built, typing) {
  const raws = splitWords(trimmed).filter(Boolean);
  const words = [];
  for (const raw of raws) {
    const word = makeWord(raw, built);
    if (word) words.push(word);
  }
  const last = raws[raws.length - 1];
  if (!words.length && typing && PREFIX_STOPWORDS.has(last)) words.push(literalWord(last));
  const content = words.filter((word) => !QUERY_FILLERS.has(word.raw));
  return content.length ? content : words;
}

// One typed word -> its OR-group material, or null when the lexicon drops it
// (a stopword in either reading, a single character).
function makeWord(raw, built) {
  const base = baseTokens(raw);
  const terms = expandSynonyms(base);
  const germanTerms = tokenize(raw, GERMAN);
  if (!terms.length || !germanTerms.length) return null;
  return {
    raw,
    base,
    terms,
    german: germanTerms.filter((term) => !terms.includes(term)),
    ...compoundSplits(terms, germanTerms, built),
  };
}

function literalWord(raw) {
  return { raw, base: [raw], terms: [raw], german: [], splits: [], tailSplits: [] };
}

// 07 §5 S1.3's EN / DE / NL list, plus plurals, in foldDiacritics() form
// ("über" is "uber", and is a lexicon stopword already). "to" and "is" are not
// lexicon stopwords either, and as required words they matched "Introduction
// to …" in nearly every title: "I want to learn about satellites" ranked
// Biological Imaging 4th on "to" plus a fuzzy "stellt".
const QUERY_FILLERS = new Set([
  "course",
  "courses",
  "about",
  "how",
  "do",
  "what",
  "want",
  "learn",
  "to",
  "is",
  "class",
  "classes",
  "module",
  "modules",
  "kurs",
  "kurse",
  "uber",
  "vorlesung",
  "vorlesungen",
  "modul",
  "wie",
  "was",
  "vak",
  "vakken",
  "over",
  "hoe",
]);

// 07 §5 S1.2, query side: a long word the catalogue rarely writes verbatim
// ("Faserverbundwerkstoffe" when the course titles say "Faserverbundstrukturen"
// and "Verbundwerkstoffe") is split with the same corpus vocabulary the Parts
// fields were built from, and the split joins that word's OR-group as an AND
// of its parts: every part must appear, in any field.
//
// Two measured departures from 07's wording (npm run eval:search, tum):
//   - "Rarely", not "never": TUM's long German descriptions contain nearly
//     every compound SOMEWHERE, so a zero-hit trigger never fired on the
//     golden set (compound nDCG@10 stayed .676). Splitting below five writing
//     courses measured .809, with no other bucket moving.
//   - An AND of the parts, not the loose parts in the OR-group: loose parts
//     measured .816 but turned "Leichtbaustrukturen" from 5 results into 168
//     and "Flugfuhrung" from 8 into 105 — every course that says "Flug".
//
// At or above five writing courses the split still runs, but as a TAIL: its
// courses are appended below everything the verbatim word found (splitTail()).
// A count is not a property of the word — #245 added German texts, a fifth
// course wrote "Satellitennavigation", and the GNSS course that only says
// "Satelliten" and "Navigation" dropped out of the results altogether. Mixing
// the split into the scores of a common compound instead measured worse:
// courses with both parts somewhere in a long description outranked the ones
// that name the compound.
const SPLIT_BELOW_DOC_FREQUENCY = 5;

// How many courses write this word verbatim, in either of its readings.
function coursesWriting(term, terms, built) {
  let most = built.docFrequency.get(term) || 0;
  for (const t of terms) most = Math.max(most, built.docFrequency.get(t) || 0);
  return most;
}

// { splits, tailSplits }: the splits of the rarely written compounds, which
// join the word's OR-group, and of the commonly written ones, for the tail.
function compoundSplits(terms, germanTerms, built) {
  const splits = [];
  const tailSplits = [];
  for (const term of germanTerms) {
    if (term.length < MIN_COMPOUND_LENGTH) continue;
    let parts = built.splitCache.get(term);
    if (parts === undefined) {
      parts = splitCompound(term, built.partVocab);
      built.splitCache.set(term, parts);
    }
    if (!parts) continue;
    if (coursesWriting(term, terms, built) < SPLIT_BELOW_DOC_FREQUENCY) splits.push(parts);
    else tailSplits.push(parts);
  }
  return { splits, tailSplits };
}

// One word -> its OR-group. The German-only forms go in a nested query scoped
// to the German fields: minisearch merges a nested query's own options over
// the surrounding ones (:1560), so `fields` there narrows just that branch.
// `withSplits` is false for the code pass: a module code has no compound parts.
function groupSpec(word, germanFields, withSplits) {
  const queries = [...word.terms];
  if (word.german.length && germanFields.length) {
    queries.push({ combineWith: "OR", queries: word.german, fields: germanFields });
  }
  if (withSplits) {
    for (const parts of word.splits) queries.push({ combineWith: "AND", queries: parts });
  }
  return { combineWith: "OR", queries };
}

// Strict: every word the student typed must match, in any of its forms.
// minisearch takes nested query specs and pushes the surrounding options down
// into each one (:1560-1562), so the per-term fuzzy/prefix predicates still
// apply inside every group. The code pass never gets the German forms — a
// module code has no German reading ("ae4202" is not "a4202").
//
// Grouping per word loses the lexicon's PHRASE step: "finite element method"
// read word by word never becomes "fem". Once expansions stopped being indexed
// at title weight (07 §5 S1.5), "FEM for Turbomachinery" fell down that query,
// so the phrase-level acronyms come back as an OR alternative to the AND.
function strictSpecs(words, germanFields) {
  const all = { combineWith: "AND", queries: words.map((word) => groupSpec(word, germanFields, true)) };
  const perWord = new Set(words.flatMap((word) => word.terms));
  const phrase = tokenize(words.map((word) => word.raw).join(" ")).filter((term) => !perWord.has(term));
  return {
    textSpec: phrase.length ? { combineWith: "OR", queries: [all, { combineWith: "OR", queries: phrase }] } : all,
    codeSpec: { combineWith: "AND", queries: words.map((word) => groupSpec(word, [], false)) },
  };
}

// §7's rescue pass is a flat OR over everything the query implies: the
// lexicon reading of the student's words (filler words left out) with its
// phrase-level expansions ("machine learning" -> "ml"), plus the German forms
// and compound parts, the German forms scoped to German fields.
function rescueSpecs(plan) {
  const queries = [...plan.rescueTerms];
  const german = plan.words.flatMap((word) => word.german);
  if (german.length && plan.germanFields.length) {
    queries.push({ combineWith: "OR", queries: german, fields: plan.germanFields });
  }
  const parts = plan.words.flatMap((word) => word.splits.flat());
  if (parts.length) queries.push({ combineWith: "OR", queries: parts });
  return {
    textSpec: { combineWith: "OR", queries },
    codeSpec: { combineWith: "OR", queries: plan.rescueTerms },
  };
}

function runSearch(built, query, mode, config) {
  const raw = String(query ?? "");
  const trimmed = raw.trim();
  const outcome = { mode, query: trimmed, hits: [] };
  if (!trimmed) return outcome;

  // The box value arrives untrimmed: no trailing space means the student is
  // still typing the last word.
  const typing = !/\s$/.test(raw);
  const plan = planSearch(built, trimmed, mode, config, typing);
  if (mode !== "strict") {
    const { textSpec, codeSpec } = rescueSpecs(plan);
    outcome.hits = pinExactCode(executeSpecs(built, plan, textSpec, codeSpec), built, trimmed);
    return outcome;
  }

  let hits = splitTail(built, plan, executeStrict(built, plan, plan.words));
  const typedWords = plan.words;
  if (!hits.length && repairPlan(built, plan, trimmed, typing)) {
    hits = splitTail(built, plan, executeStrict(built, plan, plan.words));
    // A repaired query never reaches relax(): dropping the student's real
    // word and keeping the guessed one stacks a second guess on the first.
    if (hits.length) {
      outcome.hits = pinExactCode(hits, built, trimmed);
      return outcome;
    }
    // Nothing found: back to exactly what was typed for relax and the codes.
    plan.words = typedWords;
    plan.repairPrefixes.clear();
    plan.repairTerms.clear();
  }
  if (!hits.length) hits = retryCode(built, trimmed);
  outcome.hits = pinExactCode(hits, built, trimmed);
  return relax(built, plan, outcome);
}

// ── Zero-result repair (TUM pilot, Oct 2026) ──────────────────────────────
// Runs only when the strict pass found NOTHING, so a query that already
// matches is never touched — "germ" keeps its results, and a correctly
// spelled word never has a look-alike ORed in. A word no catalogue term
// supports gets, in order of preference:
//   - the vocabulary words one adjacent transposition away. minisearch's
//     fuzzy is plain Levenshtein, where "fligth" -> "flight" costs 2 and so
//     misses below eight letters; Typesense counts it as 1 (Damerau).
//   - for the word still being typed, every vocabulary START one edit away
//     ("advn" -> "adva…", "dynama" -> "dynami…"), searched as a prefix exactly
//     as if the student had typed it: fuzzy only compares whole words, and
//     prefix only exact starts.
//   - the two vocabulary words it can be cut into ("stabilityand").
// A word nothing qualifies for is left alone; the strict AND then stays empty
// and the rescue list takes over, as before.
const MAX_REPAIR_PREFIXES = 12;
// A lone word this short one edit off is a guess, not a correction: "fulda"
// is one letter from "funda…" and would list every Fundamentals course.
const MIN_LONE_TYPO_LENGTH = 6;
// After complete words, still four letters: one edit off three letters is
// any of hundreds of starts ("zzz" -> "zuz…" found "zuzuordnen").
const MIN_TYPO_LENGTH = 4;
// Two letters are prefixed only when they start a real share of the
// vocabulary: "pr" starts 264 TUM terms, "lr" the 24 LRG codes, "xy" one
// word ("xylole") — and "thermo xy" listed that one chemistry course.
const MIN_SHORT_PREFIX_TERMS = 10;

function startsManyTerms(built, raw) {
  let count = 0;
  for (const term of vocabStarting(built, raw)) {
    if (term !== raw && term.startsWith(raw) && ++count >= MIN_SHORT_PREFIX_TERMS) return true;
  }
  return false;
}
const MIN_SPLIT_LENGTH = 7;
const MIN_SPLIT_PART = 3;

function repairPlan(built, plan, trimmed, typing) {
  const raws = splitWords(trimmed).filter(Boolean);
  const lastRaw = raws[raws.length - 1];
  let changed = false;
  const out = [];
  plan.words.forEach((word, i) => {
    const inProgress = typing && i === plan.words.length - 1 && word.raw === lastRaw;
    const fixed = repairWord(built, plan, word, inProgress);
    if (fixed) changed = true;
    out.push(...(fixed || [word]));
  });
  if (changed) plan.words = out;
  return changed;
}

function repairWord(built, plan, word, inProgress) {
  const raw = word.raw;
  if (/\d/.test(raw)) return null;
  const alone = plan.words.length === 1;
  // "selected topics in li": "li" is a word the catalogue writes, so it was
  // matched exactly; after complete words it is the start of one.
  if (inProgress && !alone && !plan.afterNumber && raw.length === SHORT_PREFIX_LENGTH) {
    if (!startsManyTerms(built, raw)) return null;
    for (const term of word.base) plan.repairPrefixes.add(term);
    return [word];
  }
  if (raw.length < MIN_PREFIX_LENGTH || isSupported(built, word, inProgress)) return null;
  const prefixes =
    inProgress && raw.length >= (alone ? MIN_LONE_TYPO_LENGTH : MIN_TYPO_LENGTH) ? typoPrefixes(built, raw) : [];
  // A swapped word the prefixes already reach would be scored twice.
  const swaps = transpositions(built, raw).filter((term) => !prefixes.some((p) => term.startsWith(p)));
  if (!prefixes.length && !swaps.length) return splitInTwo(built, raw);
  for (const term of [...prefixes, ...swaps]) plan.repairTerms.add(term);
  for (const p of prefixes) plan.repairPrefixes.add(p);
  return [{ ...word, terms: [...word.terms, ...prefixes, ...swaps] }];
}

// Does any catalogue term carry this word as written (or, still being typed,
// start with it)?
function isSupported(built, word, inProgress) {
  if ([...word.terms, ...word.german].some((term) => built.docFrequency.has(term))) return true;
  return inProgress && vocabStarting(built, word.raw).some((term) => term.startsWith(word.raw));
}

// Every catalogue term, bucketed by first letter, built the first time a
// query needs it (most sessions never do). Code-shaped terms are included —
// "lr" is the start of LRG1000 — and typoPrefixes() skips them itself.
function vocabStarting(built, raw) {
  if (!built.vocabByInitial) {
    built.vocabByInitial = new Map();
    for (const term of built.docFrequency.keys()) {
      const bucket = built.vocabByInitial.get(term[0]);
      if (bucket) bucket.push(term);
      else built.vocabByInitial.set(term[0], [term]);
    }
  }
  return built.vocabByInitial.get(raw[0]) || [];
}

function transpositions(built, raw) {
  const found = new Set();
  for (let i = 0; i + 1 < raw.length; i++) {
    if (raw[i] === raw[i + 1]) continue;
    const term = baseTokens(`${raw.slice(0, i)}${raw[i + 1]}${raw[i]}${raw.slice(i + 2)}`)[0];
    if (term && built.docFrequency.has(term)) found.add(term);
  }
  return [...found];
}

// Vocabulary starts one edit from the typed word, shortest first, each kept
// only if no shorter kept start already covers it ("adva" covers "advan"),
// so no catalogue term is reached — and scored — twice. The typo may also
// have eaten or added a letter: "seyste" is "syste…".
function typoPrefixes(built, raw) {
  const n = raw.length;
  const lengths = n > MIN_FUZZY_TERM_LENGTH ? [n - 1, n, n + 1] : [n, n + 1];
  const reach = new Map();
  for (const term of vocabStarting(built, raw)) {
    // A module code is never "corrected" into a neighbouring one.
    if (/\d/.test(term)) continue;
    for (const len of lengths) {
      if (term.length < len) continue;
      const start = term.slice(0, len);
      if (withinOneEdit(raw, start)) reach.set(start, (reach.get(start) || 0) + 1);
    }
  }
  const kept = [];
  for (const start of [...reach.keys()].sort((a, b) => a.length - b.length || reach.get(b) - reach.get(a))) {
    if (!kept.some((p) => start.startsWith(p))) kept.push(start);
  }
  return kept.slice(0, MAX_REPAIR_PREFIXES);
}

// Optimal-string-alignment distance <= 1: one insertion, deletion,
// substitution or adjacent transposition.
function withinOneEdit(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

// "stabilityand" -> "stability" (+ the stopword "and"): the cut where both
// halves are catalogue words, or one is a stopword, longest first half first.
function splitInTwo(built, raw) {
  if (raw.length < MIN_SPLIT_LENGTH) return null;
  let best = null;
  for (let at = raw.length - MIN_SPLIT_PART; at >= MIN_SPLIT_PART; at--) {
    const halves = [raw.slice(0, at), raw.slice(at)];
    const tokens = halves.map((half) => baseTokens(half));
    // A half the lexicon drops is a stopword (both are >= 3 letters).
    if (!tokens.every((t) => !t.length || built.docFrequency.has(t[0]))) continue;
    const content = tokens.filter((t) => t.length).length;
    if (!content) continue;
    if (!best || content > best.content) best = { halves, content };
    if (content === 2) break;
  }
  return best ? best.halves.map((half) => makeWord(half, built)).filter(Boolean) : null;
}

// Last resort for a code-shaped query. Codes stay exact (no fuzzy — see
// looksLikeCode), but two mistakes are unambiguous enough to answer:
//   - the number alone ("1000" for LRG1000), matched against each code's
//     whole last digit run, never a part of it;
//   - one character too many ("ed1101113" for ED110113): every one-character
//     deletion that is exactly a code. The code reached by the most deletion
//     points comes first — a doubled key inside a run of the same digit.
function retryCode(built, trimmed) {
  const typed = trimmed.toLowerCase().replace(/\s+/g, "");
  if (!/^[a-z0-9_]+$/.test(typed) || !/\d/.test(typed)) return [];
  if (/^\d{3,}$/.test(typed)) return (built.codesByNumber.get(typed) || []).map((code) => codeHit(code, typed));
  if (!/[a-z]/.test(typed)) return [];
  const votes = new Map();
  for (let i = 0; i < typed.length; i++) {
    const code = built.codeByQuery.get(typed.slice(0, i) + typed.slice(i + 1));
    if (code) votes.set(code, (votes.get(code) || 0) + 1);
  }
  return [...votes.entries()].sort((a, b) => b[1] - a[1]).map(([code]) => codeHit(code, typed));
}

function codeHit(code, typed) {
  return {
    code,
    score: 0,
    match: { [typed]: ["code"] },
    matchedTerms: [typed],
    queryTerms: [typed],
    fields: ["code"],
    pinned: false,
  };
}

// The commonly written compounds' splits, run once more with every split in
// its word's OR-group; only courses the verbatim pass missed are appended.
function splitTail(built, plan, hits) {
  if (!plan.words.some((word) => word.tailSplits.length)) return hits;
  const withTails = plan.words.map((word) => ({ ...word, splits: [...word.splits, ...word.tailSplits] }));
  const have = new Set(hits.map((hit) => hit.code));
  const extra = executeStrict(built, plan, withTails).filter((hit) => !have.has(hit.code));
  return extra.length ? [...hits, ...extra] : hits;
}

// ── Soft AND (07 §5 S1.3) ─────────────────────────────────────────────────
// Strict AND returns nothing the moment one word misses: "machine learning
// for aircraft" found 2 courses, one of them Automotive Air Conditioning.
// Meilisearch's `frequency` matching strategy is the fix: when strict finds
// fewer than RELAX_BELOW courses, drop the word group that the most courses
// contain — the least informative one — and search again, appending the new
// courses BELOW the strict ones. At most MAX_RELAX_STEPS extra passes (07's
// latency budget), never below one word, and never for a query carrying a
// digit: "MW 0007" relaxed to "MW" would list a whole faculty.
const RELAX_BELOW = 3;
const MAX_RELAX_STEPS = 2;

function relax(built, plan, outcome) {
  let words = plan.words;
  let hits = outcome.hits;
  for (let step = 0; step < MAX_RELAX_STEPS && hits.length < RELAX_BELOW && canRelax(words); step++) {
    words = withoutMostFrequent(words, built);
    const have = new Set(hits.map((hit) => hit.code));
    const extra = executeStrict(built, plan, words).filter((hit) => !have.has(hit.code));
    if (extra.length) {
      hits = [...hits, ...extra];
      outcome.mode = "relaxed";
    }
  }
  outcome.hits = hits;
  return outcome;
}

function canRelax(words) {
  return words.length > 1 && words.every((word) => !/\d/.test(word.raw));
}

// A word group's document frequency: the most courses any of its terms
// appears in. Ties drop the LATER word, the one the student typed last.
function withoutMostFrequent(words, built) {
  let drop = -1;
  let most = -1;
  words.forEach((word, i) => {
    let df = 0;
    for (const term of [...word.terms, ...word.german]) df = Math.max(df, built.docFrequency.get(term) || 0);
    if (df >= most) {
      most = df;
      drop = i;
    }
  });
  return words.filter((_, i) => i !== drop);
}

function executeStrict(built, plan, words) {
  if (!words.length) return [];
  const { textSpec, codeSpec } = strictSpecs(words, plan.germanFields);
  return executeSpecs(built, plan, textSpec, codeSpec);
}

function executeSpecs(built, plan, textSpec, codeSpec) {
  const rawText = plan.textFields.length ? built.mini.search(textSpec, plan.textOptions) : [];
  const rawCode = plan.codeFields.length ? built.mini.search(codeSpec, plan.codeOptions) : [];
  return mergeResults(rawText, rawCode);
}

// Everything a query needs besides its specs: the searched fields with their
// weights, the per-pass options, and the student's words.
function planSearch(built, trimmed, mode, config, typing) {
  // Weights are a QUERY-time option in minisearch (`boost`), not an index-time
  // one, which is why the index can be memoised on the courses array alone and
  // still honour a tenant that re-weights its fields.
  //
  // A zero weight has to be expressed by dropping the field from the searched
  // set, not by a zero boost: minisearch reads boosts as
  // `getOwnProperty(options.boost, field) || 1` (:1579), so a 0 falls through
  // the `||` and silently becomes a boost of ONE — the exact opposite of what a
  // tenant writing `weights: { desc: 0 }` asked for.
  const boost = {};
  const searchFields = [];
  for (const field of built.fields) {
    const weight = weightForField(config, field);
    if (!(weight > 0)) continue;
    boost[field] = weight;
    searchFields.push(field);
  }

  const strict = mode === "strict";
  const lastTerms = strict ? lastTypedTerms(trimmed) : new Set();
  // Two letters after a number are a unit, not the start of a word: "5 EC"
  // must not become "5 economics" (golden constraint query "propulsion 5 EC").
  const raws = splitWords(trimmed).filter(Boolean);
  const afterNumber = raws.length > 1 && /^\d+$/.test(raws[raws.length - 2]);
  // Narrowed below, once the words are known: two letters the lexicon reads
  // as a catalogue term in any form ("AR" -> augmented reality, "KI") are a
  // word, not the start of one.
  let shortPrefix = !afterNumber;

  // Prefix narrows the list as the student types, so it belongs to the term
  // under the cursor and to no other. The rescue pass has no cursor to speak
  // of — it runs after the strict pass already came back empty (§7) — and
  // §6.3 scopes prefix to the strict pass alone.
  //
  // 07 §5 S1.4: and never on a term shorter than MIN_PREFIX_LENGTH. "KI"
  // prefix-matched Kinematics and Kinetic Theory ahead of the AI courses
  // that actually say KI. Two letters the catalogue never writes as a word
  // ("pr", "lr") are prefixed after all — see SHORT_PREFIX_LENGTH.
  // The zero-result repair (repairPlan) fills the two repair sets: starts it
  // searches as prefixes, and every term it added, which never goes fuzzy —
  // a correction of a correction is a guess.
  const repairPrefixes = new Set();
  const repairTerms = new Set();
  const prefix = lastTerms.size
    ? (term) =>
        repairPrefixes.has(term) ||
        (lastTerms.has(term) &&
          (term.length >= MIN_PREFIX_LENGTH ||
            (shortPrefix && term.length === SHORT_PREFIX_LENGTH && !built.docFrequency.has(term))))
    : false;

  const baseOptions = { combineWith: strict ? "AND" : "OR", boost, prefix };

  // ── Why this runs as TWO passes ──────────────────────────────────────────
  // A module code is an identifier, not a topic: it is either the one the
  // student typed or it is not, and "close enough" is never what they meant.
  // Typing MW0007 used to return twelve courses — the right one pinned first,
  // then MW0097, MW0006, MW0004 and friends, because a two-character edit is
  // within STRICT_FUZZY on a six-character token. Rank 2 for an exact-code
  // query was "Layout Planning of Logistical Systems".
  //
  // minisearch's `fuzzy` option is per-TERM, not per-field (it is called with
  // the term alone, :1591), so there is no way to say "tolerate typos
  // everywhere except here" inside a single query. Hence: the text fields run
  // with fuzzy as before, `code` runs exact-or-prefix, and the two result sets
  // are merged. Prefix survives on `code` deliberately — typing "AE4ASM" to
  // see that family is a real thing students do; guessing at a code is not.
  const codeFields = searchFields.filter(isCodeField);
  const textFields = searchFields.filter((field) => !isCodeField(field));

  // Splitting the fields is necessary but not sufficient: module codes also
  // appear inside prose. TUM writes prerequisites as free text, so the
  // `expectedKnowledge` of MW0571 names other modules by code, and fuzzy on a
  // text field found "mw0007" ≈ "mw0571" there — the same wrong answer arriving
  // through a different door. So the identifier rule follows the TERM, not the
  // field: a token mixing letters and digits is something the student copied,
  // not something they might have misspelled, and it is matched exactly
  // wherever it appears. Plain words are unaffected.
  const fuzzyFor = (term) => {
    if (term.length < MIN_FUZZY_TERM_LENGTH || looksLikeCode(term) || repairTerms.has(term)) return false;
    return strict ? STRICT_FUZZY : RESCUE_FUZZY;
  };

  // With every field weighted to zero the tenant has switched ranked search off
  // field by field, and nothing is searched — but an exact module code still
  // pins (§6.1), because that promise is about identity, not relevance.
  const words = searchFields.length ? queryWords(trimmed, built, strict && typing) : [];
  const typed = words[words.length - 1];
  if (
    typed &&
    typed.raw === raws[raws.length - 1] &&
    typed.raw.length === SHORT_PREFIX_LENGTH &&
    ([...typed.terms, ...typed.german].some((term) => built.docFrequency.has(term)) ||
      !startsManyTerms(built, typed.raw))
  ) {
    shortPrefix = false;
  }
  const germanFields = textFields.filter(isGermanField);
  const rescueTerms = strict ? [] : tokenize(words.map((word) => word.raw).join(" "));

  // 07 §5 S1.5, query side: a term only the acronym lexicon put there
  // ("computational", "fluid", "dynamic" for a typed "CFD") scores at
  // EXPANSION_QUERY_BOOST, so the word the student typed outranks what the
  // lexicon guessed they might also mean.
  // German forms and compound parts are readings of what was typed, not
  // guesses, and keep full weight; everything else a spec carries (per-word
  // and phrase-level acronym expansions) is the lexicon's guess.
  const literal = new Set(
    words.flatMap((word) => [...word.base, ...word.german, ...word.splits.flat(), ...word.tailSplits.flat()])
  );
  const boostTerm = (term) => (literal.has(term) ? 1 : EXPANSION_QUERY_BOOST);

  // Every term the specs carry is ALREADY a lexicon token, so minisearch must
  // not tokenize it again: the index-side hook would re-expand "cfd" into
  // "cfd computational fluid dynamic" inside its own group and count each
  // expansion twice — the scores in the thousands 07 §2.4 measured.
  const tokenizeTerm = (term) => [term];
  const textOptions = { ...baseOptions, fields: textFields, fuzzy: fuzzyFor, boostTerm, tokenize: tokenizeTerm };
  const codeOptions = { ...baseOptions, fields: codeFields, fuzzy: false, boostTerm, tokenize: tokenizeTerm };
  return {
    words,
    germanFields,
    textFields,
    codeFields,
    textOptions,
    codeOptions,
    rescueTerms,
    repairPrefixes,
    repairTerms,
    afterNumber,
  };
}

// Is this one of the code fields? Covers the `_<locale>` siblings for free,
// even though a module code reads the same in every language and fields.js
// does not currently emit one — a future catalogue that did would otherwise
// quietly reintroduce fuzzy code matching through the back door.
function isCodeField(field) {
  return field === "code" || field.startsWith("code_");
}

// Does this term read as an identifier rather than a word? Every module code in
// both catalogues mixes letters with digits (MW0007, AE4ASM, ED110100, LRG2200)
// and essentially no English or German course vocabulary does. Terms shorter
// than MIN_FUZZY_TERM_LENGTH never reach this — "co2" and "1st" are already
// exempt from fuzzy on length alone.
//
// 07 §5 S1.4: a digits-only term of three or more digits is an identifier too
// — the number half of a code typed with a space ("MW 0007"), or a year.
// "0007" fuzzy-matched "0067" and "0097" inside other codes.
function looksLikeCode(term) {
  return (/[a-z]/.test(term) && /\d/.test(term)) || /^\d{3,}$/.test(term);
}

// Fold the code pass into the text pass. A course can legitimately appear in
// both (its code matched AND its description did), and when it does its two
// scores are summed and its match metadata merged, which is what a single
// query would have produced anyway. Re-sorted at the end because merging
// breaks minisearch's ordering.
function mergeResults(textResults, codeResults) {
  if (!codeResults.length) return textResults.map(toHit);
  if (!textResults.length) return codeResults.map(toHit);

  const byCode = new Map();
  for (const result of [...textResults, ...codeResults]) {
    const hit = toHit(result);
    const seen = byCode.get(hit.code);
    if (!seen) {
      byCode.set(hit.code, hit);
      continue;
    }
    seen.score += hit.score;
    for (const [term, fields] of Object.entries(hit.match)) {
      seen.match[term] = [...new Set([...(seen.match[term] || []), ...fields])];
    }
    seen.matchedTerms = [...new Set([...seen.matchedTerms, ...hit.matchedTerms])];
    seen.queryTerms = [...new Set([...seen.queryTerms, ...hit.queryTerms])];
    seen.fields = fieldsOf(seen.match);
  }
  return [...byCode.values()].sort((a, b) => b.score - a.score);
}

/**
 * The index for one courses array, memoised by that array's identity.
 *
 * Returns SYNCHRONOUSLY and always: building happens on idle, so the handle is
 * live before the index is. Callers ask `isReady()` and fall back to whatever
 * they were doing before while it is false — writing that fallback is the
 * caller's job, not this module's.
 *
 * @param {Array} courses the exact array the component renders
 * @param {{weights?: Record<string, number>}} [config] resolved search config;
 *   omitted or partial falls back to the defaults in fields.js. Held as the
 *   default for searches through this handle and overridable per search, which
 *   is sound because field weights are applied at query time.
 */
export function getIndex(courses, config) {
  const key = Array.isArray(courses) ? courses : NO_COURSES;
  const cached = INDEX_CACHE.get(key);
  if (cached) {
    if (config !== undefined) cached.config = config;
    return cached;
  }

  let built = null;
  const handle = {
    config,
    buildError: null,
    isReady: () => built !== null,
    // Resolves with the handle whether the build succeeded or failed — a
    // caller awaiting readiness wants to re-render either way, and a rejected
    // promise nobody catches is a console error on a page that still works.
    whenReady: () => ready,
    get fields() {
      return built ? built.fields.slice() : [];
    },
    get size() {
      return built ? built.size : 0;
    },
    // §6.3: AND, prefix on the last typed term, fuzzy 0.2 above the short-term
    // guard. Returns null while the index is still building.
    searchStrict: (query, options) =>
      built ? runSearch(built, query, "strict", options?.config ?? handle.config) : null,
    // §7: the relaxed pass behind "No exact match. Closest courses:" — OR and
    // fuzzy 0.3, so a query that satisfies no single course completely still
    // surfaces the nearest ones.
    searchRescue: (query, options) =>
      built ? runSearch(built, query, "rescue", options?.config ?? handle.config) : null,
  };

  const ready = new Promise((resolve) => {
    scheduleIdle(() => {
      buildIndex(key)
        .then((result) => {
          built = result;
        })
        .catch((err) => {
          // A failed dynamic import (offline, blocked chunk) must leave the
          // handle permanently not-ready rather than half-built, so the caller
          // keeps using its fallback instead of showing an empty result list.
          handle.buildError = err;
        })
        .finally(() => resolve(handle));
    });
  });

  INDEX_CACHE.set(key, handle);
  return handle;
}
