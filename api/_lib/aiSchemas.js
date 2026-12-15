// C2 — structured output on the agent path. Single source of truth for the
// {reasoning, courses, remove} shape the model's forced-final text (see
// api/_lib/agentLoop.js's runAgent) and the corrective-retry call (api/agent.js)
// must produce. Mirrors the exact wire shape both callers already ask for in
// their OUTPUT_INSTRUCTION / corrective-message text: courses is
// {code, reason?}[]; remove is ALSO {code, reason?}[] (not plain strings —
// verified against api/agent.js's OUTPUT_INSTRUCTION and
// api/_lib/suggestionVerifier.js's normalizeItem, both of which read
// item.code/item.reason off `remove` entries).
//
// Wire-format note: Gemini's OpenAI-compatible endpoint's exact support for
// strict `json_schema` mode (`response_format:{type:"json_schema",
// json_schema:{name,schema,strict}}`, matching OpenAI's structured-outputs
// contract) is NOT yet verified against this project's production traffic.
// SUGGESTION_RESPONSE_FORMAT is therefore env-gated: it stays on the
// already-proven `{type:"json_object"}` mode by default (the same mode
// api/chat.js has used successfully since the flash-lite malformed-JSON fix),
// and only switches to strict `json_schema` mode when AI_STRUCTURED_OUTPUT="1".
// SUGGESTION_OUTPUT_SCHEMA is the exact contract every caller relies on and is
// what the json_schema branch feeds Gemini as its `schema` field.
//
// TODO(structured-output): AI_STRUCTURED_OUTPUT is OFF by default and must not
// be flipped blind. Before enabling it in an environment, verify Gemini honors
// the json_schema wire shape end-to-end with a live run:
//   EVAL_LIVE=1 AI_STRUCTURED_OUTPUT=1 node scripts/eval-suggestions.mjs
// (needs GEMINI_API_KEY). Only once every case parses+verifies cleanly, set
// AI_STRUCTURED_OUTPUT=1 in Vercel and watch the prod canary; rollback = unset.
export const SUGGESTION_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    reasoning: { type: "string" },
    courses: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          code: { type: "string" },
          reason: { type: "string" },
        },
        required: ["code"],
      },
    },
    remove: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          code: { type: "string" },
          reason: { type: "string" },
          // Removals become swaps: the code of the add (in `courses`) this
          // removal is paired with, when removing it alone would take the plan
          // total below the minimum. suggestionVerifier.js checks the pair.
          swapFor: { type: "string" },
        },
        required: ["code"],
      },
    },
    // Re-placements: a course already in the plan that should sit in a
    // different period. `to` is the target period number. This is how the model
    // says "keep this course, just not in semester 1" — the answer to a plan
    // whose modules all landed in the first two terms. The deterministic solver
    // (src/lib/planSolver.js) produces these too, and is the authority on which
    // ones survive.
    move: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          code: { type: "string" },
          to: { type: "integer" },
          reason: { type: "string" },
        },
        required: ["code", "to"],
      },
    },
  },
  required: ["courses", "remove"],
};

// Lenient-normalizing, not reject-all. This function decides whether the
// model's answer is usable, and returning null is expensive: the caller
// (api/_lib/agentHandler.js) treats it as schemaInvalid, spends a full
// corrective retry, and — if that also fails — falls back to deterministic
// picks the student never asked for. Rejecting an otherwise perfect suggestion
// because the model volunteered an extra key (`confidence`, `notes`, `ec`) or
// happened to name the same course in both `courses` and `remove` throws away
// real work over cosmetics that the code below can simply drop.
//
// What still returns null is anything that leaves NO trustworthy suggestion:
// a non-object, `courses` not being an array, or an item with no usable code.
// Everything else is normalized: unknown keys are stripped, non-string
// reasoning/reason values are discarded, malformed items are skipped, and a
// code appearing in both lists is kept as an add (the model's positive intent)
// and dropped from `remove`. The rules engine (suggestionVerifier.js) is the
// authority on whether the surviving codes are actually safe, so being
// permissive here never lets a bad suggestion reach a student — it only stops
// a good one from being thrown away.
export function validateSuggestionOutput(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!Array.isArray(value.courses)) return null;
  if (value.remove != null && !Array.isArray(value.remove)) return null;
  if (value.move != null && !Array.isArray(value.move)) return null;

  // keepSwapFor: only a removal may carry swapFor (the add it is paired with —
  // removals become swaps, see suggestionVerifier.js). A non-string or empty
  // value is dropped, same as an unusable reason.
  const normalizeItems = (items, { keepSwapFor = false } = {}) => {
    const normalized = [];
    for (const item of items) {
      // A bare code string is a shape the models do emit; accept it.
      const code = typeof item === "string" ? item : item && !Array.isArray(item) ? item.code : null;
      if (typeof code !== "string" || !code.trim()) continue;
      const reason = typeof item === "object" && typeof item?.reason === "string" ? item.reason.trim() : "";
      const swapFor = keepSwapFor && typeof item?.swapFor === "string" ? item.swapFor.trim() : "";
      normalized.push(swapFor ? { code: code.trim(), reason, swapFor } : { code: code.trim(), reason });
    }
    return normalized;
  };
  const courses = normalizeItems(value.courses);
  const seen = new Set();
  const dedupedCourses = courses.filter((item) => !seen.has(item.code) && seen.add(item.code));
  const remove = normalizeItems(value.remove || [], { keepSwapFor: true }).filter(
    (item) => !seen.has(item.code) && seen.add(item.code)
  );
  // A move needs a target period to mean anything; anything else is dropped
  // rather than guessed at. Codes already being added or removed are skipped —
  // moving a course you are also dropping is incoherent.
  const move = [];
  for (const item of value.move || []) {
    const code = typeof item?.code === "string" ? item.code.trim() : "";
    const to = Number(item?.to ?? item?.assignedQ ?? item?.q);
    if (!code || seen.has(code) || !Number.isInteger(to)) continue;
    seen.add(code);
    move.push({ code, to, reason: typeof item?.reason === "string" ? item.reason.trim() : "" });
  }
  return {
    reasoning: typeof value.reasoning === "string" ? value.reasoning.trim() : "",
    courses: dedupedCourses,
    remove,
    move,
  };
}

export const SUGGESTION_RESPONSE_FORMAT =
  process.env.AI_STRUCTURED_OUTPUT === "1"
    ? {
        type: "json_schema",
        json_schema: { name: "course_suggestion", schema: SUGGESTION_OUTPUT_SCHEMA, strict: true },
      }
    : { type: "json_object" };

/**
 * Same contract as SUGGESTION_RESPONSE_FORMAT, but able to cap `courses` at the
 * number of courses that actually fit in the plan's remaining EC headroom.
 *
 * Telling the model the cap in prose is not sufficient. Measured live on
 * tum-08-target-category, the model restated the instruction verbatim in its own
 * reasoning — "The student needs 5 EC ... and has room for at most 1 more
 * course" — and then returned two 5 EC courses anyway. An instruction it can
 * paraphrase and still violate is not a constraint; `maxItems` is, because the
 * decoder cannot emit a third element.
 *
 * Only takes effect under AI_STRUCTURED_OUTPUT=1 (strict json_schema mode) —
 * plain `json_object` mode sends no schema at all, so there is nothing to
 * enforce and this returns the same value it always did. Either way,
 * suggestionVerifier/repairSuggestions remains the authority that a suggestion
 * fits: this narrows how often the repair has to fire, it does not replace it.
 *
 * @param {object} [opts]
 * @param {number} [opts.maxCourses]  cap for `courses`; ignored unless a positive integer
 * @returns {object} an OpenAI-compatible response_format
 */
export function buildSuggestionResponseFormat({ maxCourses } = {}) {
  if (process.env.AI_STRUCTURED_OUTPUT !== "1") return { type: "json_object" };
  if (!Number.isInteger(maxCourses) || maxCourses <= 0) return SUGGESTION_RESPONSE_FORMAT;
  const schema = {
    ...SUGGESTION_OUTPUT_SCHEMA,
    properties: {
      ...SUGGESTION_OUTPUT_SCHEMA.properties,
      courses: { ...SUGGESTION_OUTPUT_SCHEMA.properties.courses, maxItems: maxCourses },
    },
  };
  return { type: "json_schema", json_schema: { name: "course_suggestion", schema, strict: true } };
}

// Profession-lookup agent (api/_lib/professionAgent.js) forced-final output
// contract. Per-skill provenance ("taxonomy"|"postings"|"ai_estimate") is the
// mechanism that lets api/_lib/professionAgent.js's validateAndTagProfile()
// check the model's claims against what its tools actually returned — see
// that file for the enforcement logic. `postings.count`/`sources[].url` are
// likewise checked against ctx.evidence before being persisted or shown to a
// student, so a demoted/nulled field here reflects the model's claim, not a
// guaranteed-true fact.
export const PROFESSION_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    error: { type: "string" }, // set to "not_a_profession" instead of the fields below when input isn't a role
    escoUri: { type: ["string", "null"] },
    escoTitle: { type: ["string", "null"] },
    category: { type: "string" },
    desc: { type: "string" },
    descDe: { type: ["string", "null"] },
    nameDe: { type: ["string", "null"] },
    skills: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          nameDe: { type: ["string", "null"] },
          provenance: { type: "string", enum: ["taxonomy", "postings", "ai_estimate"] },
          evidence: { type: ["string", "null"] },
        },
        required: ["name", "provenance"],
      },
    },
    postings: {
      type: ["object", "null"],
      properties: {
        query: { type: "string" },
        count: { type: "integer" },
        source: { type: "string" },
      },
    },
    sources: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["esco", "arbeitsagentur", "web"] },
          title: { type: "string" },
          url: { type: "string" },
        },
      },
    },
  },
  required: ["skills"],
};

export const PROFESSION_RESPONSE_FORMAT =
  process.env.AI_STRUCTURED_OUTPUT === "1"
    ? {
        type: "json_schema",
        json_schema: { name: "profession_profile", schema: PROFESSION_OUTPUT_SCHEMA, strict: true },
      }
    : { type: "json_object" };
