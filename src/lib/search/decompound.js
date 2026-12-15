// Corpus-derived German decompounding (docs/studyguide/07 §5 S1.2).
//
// German glues nouns together — "Strömungsmechanik" is "Strömung" + "s" +
// "Mechanik" — so a student who types "Mechanik" never matches the compound,
// and one who types a compound the catalogue spells differently finds nothing.
// Decompounding is the most effective German retrieval technique in the
// literature (Braschler & Ripplinger 2004).
//
// The method is Koehn & Knight (2003): try every split of a word into known
// parts, allowing the linking elements -s-, -es-, -n-, -en- between parts, and
// score a split by the geometric mean of its parts' corpus frequencies. The
// word stays whole when its own frequency beats the best split — unless every
// part of that split is an established word (see splitCompound()).
//
// "Known" comes from the catalogue itself, not an external dictionary: every
// token of a German field with length >= 4 that occurs at least twice. A
// vocabulary of a few thousand words is enough, and there is nothing to
// license or ship.
//
// Pure: no minisearch, no DOM, no lexicon import. Callers hand in tokens that
// lexicon.tokenize() already normalised, so parts come out in the same form.

const MIN_PART_LENGTH = 4;
export const MIN_COMPOUND_LENGTH = 10;
const MIN_PART_FREQUENCY = 2;
const MAX_PARTS = 4;
// Tried in this order at every seam; "" is the plain join.
const LINKING_ELEMENTS = ["", "s", "es", "n", "en"];
const LETTERS_ONLY = /^[a-z]+$/;

/**
 * Part vocabulary from tokenized German text: token -> frequency, keeping
 * letters-only tokens of MIN_PART_LENGTH or more seen at least twice.
 * @param {Iterable<string[]>} tokenLists
 * @returns {Map<string, number>}
 */
export function buildPartVocabulary(tokenLists) {
  const counts = new Map();
  for (const tokens of tokenLists) countPartCandidates(counts, tokens);
  return keepFrequentParts(counts);
}

/**
 * The two halves of buildPartVocabulary(), for a caller that counts as it
 * goes (engine.js builds the index in slices): add one token list's
 * candidates to `counts`, then, once everything is counted, drop the rare ones.
 * @param {Map<string, number>} counts
 * @param {string[]} tokens
 */
export function countPartCandidates(counts, tokens) {
  for (const token of tokens) {
    if (token.length < MIN_PART_LENGTH || !LETTERS_ONLY.test(token)) continue;
    counts.set(token, (counts.get(token) || 0) + 1);
  }
}

/**
 * @param {Map<string, number>} counts countPartCandidates() output, pruned in place
 * @returns {Map<string, number>}
 */
export function keepFrequentParts(counts) {
  for (const [token, count] of counts) {
    if (count < MIN_PART_FREQUENCY) counts.delete(token);
  }
  return counts;
}

// Every way to cut `word` from `start` into vocabulary parts, each followed
// by an optional linking element unless it is the last part. Returns arrays
// of parts; bounded by MAX_PARTS, and by MIN_PART_LENGTH on every part.
function splitsFrom(word, start, vocab, depth) {
  const out = [];
  if (depth > MAX_PARTS) return out;
  for (let end = start + MIN_PART_LENGTH; end <= word.length; end++) {
    const part = word.slice(start, end);
    if (!vocab.has(part)) continue;
    if (end === word.length) {
      out.push([part]);
      continue;
    }
    for (const link of LINKING_ELEMENTS) {
      const next = end + link.length;
      if (word.length - next < MIN_PART_LENGTH || word.slice(end, next) !== link) continue;
      for (const rest of splitsFrom(word, next, vocab, depth + 1)) out.push([part, ...rest]);
    }
  }
  return out;
}

// A part is "established" when it is at least as frequent as 90% of the
// vocabulary — a rank, not a count, so it holds as the catalogue grows. On
// the TUM catalogue that is 16 occurrences: Strömung (21), Mechanik (30) and
// Thermo|Dynamik pass; fragments like "lagen" (grund|lagen) or "nehmen"
// (unter|nehmen) do not. 0.8 (9 occurrences) also split Medizin|Technik and
// Raum|Fahrzeug, and measured a typo-bucket tie flip (npm run eval:search).
// A word seen only the minimum number of times is never established, so a
// toy vocabulary keeps the plain Koehn & Knight rule.
const ESTABLISHED_PART_QUANTILE = 0.9;
const establishedFrequencyCache = new WeakMap();

function establishedFrequency(vocab) {
  let threshold = establishedFrequencyCache.get(vocab);
  if (threshold === undefined) {
    const freqs = [...vocab.values()].sort((a, b) => a - b);
    const atQuantile = freqs[Math.floor(ESTABLISHED_PART_QUANTILE * (freqs.length - 1))] || 0;
    threshold = Math.max(MIN_PART_FREQUENCY + 1, atQuantile);
    establishedFrequencyCache.set(vocab, threshold);
  }
  return threshold;
}

function geometricMean(parts, vocab) {
  let logSum = 0;
  for (const part of parts) logSum += Math.log(vocab.get(part));
  return Math.exp(logSum / parts.length);
}

/**
 * The best split of one normalised token, or null when it should stay whole:
 * too short, not purely alphabetic, no split into known parts, or its own
 * frequency beats the best split (Koehn & Knight's "whole word wins" rule)
 * while some part of that split is not an established word.
 *
 * The veto alone is not stable as the catalogue grows: every new mention of
 * "Strömungsmechanik" raises the whole word's count but not its parts', so a
 * compound split yesterday stays whole tomorrow (it happened when #245 added
 * German texts). Its job is to stop splits into fragments ("grund|lagen"),
 * so it only applies when a part is uncommon. The index keeps the whole word
 * either way — the parts are an extra field, not a replacement.
 * @param {string} word a lexicon-normalised token
 * @param {Map<string, number>} vocab buildPartVocabulary() output
 * @returns {string[]|null}
 */
export function splitCompound(word, vocab) {
  if (typeof word !== "string" || word.length < MIN_COMPOUND_LENGTH || !LETTERS_ONLY.test(word)) return null;
  let best = null;
  let bestScore = 0;
  for (const parts of splitsFrom(word, 0, vocab, 1)) {
    if (parts.length < 2) continue;
    const score = geometricMean(parts, vocab);
    if (score > bestScore) {
      best = parts;
      bestScore = score;
    }
  }
  if (!best || bestScore > (vocab.get(word) || 0)) return best;
  const established = establishedFrequency(vocab);
  return best.every((part) => vocab.get(part) >= established) ? best : null;
}

/**
 * Every part of every splittable token in `tokens`, in order — the content of
 * a document's `<field>Parts_de` index field. Memoised per build through the
 * caller's `cache`, since the same compound recurs across courses.
 * @param {string[]} tokens
 * @param {Map<string, number>} vocab
 * @param {Map<string, string[]|null>} cache
 * @returns {string[]}
 */
export function compoundParts(tokens, vocab, cache) {
  const out = [];
  for (const token of tokens) {
    if (token.length < MIN_COMPOUND_LENGTH) continue;
    let parts = cache.get(token);
    if (parts === undefined) {
      parts = splitCompound(token, vocab);
      cache.set(token, parts);
    }
    if (parts) out.push(...parts);
  }
  return out;
}
