const STOP_WORDS = new Set([
  "and",
  "the",
  "for",
  "with",
  "from",
  "into",
  "your",
  "course",
  "student",
  "engineer",
  "engineering",
]);

function tokens(value) {
  return (
    String(value || "")
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g)
      ?.filter((token) => !STOP_WORDS.has(token)) || []
  );
}

function intentTokens(intent) {
  return new Set(
    [
      intent?.ambitions,
      intent?.ambitionDetail,
      intent?.skills,
      intent?.profession?.name,
      intent?.profession?.desc,
      ...(intent?.profession?.skills || []),
    ].flatMap(tokens)
  );
}

function courseTokens(course) {
  return new Set([course?.name, course?.desc, course?.category, ...(course?.tags || [])].flatMap(tokens));
}

export function attachSuggestionQuality({
  suggestions,
  allCourses,
  plan,
  intent,
  rulesConfig,
  completedCodes = new Set(),
}) {
  const coursesByCode = new Map((allCourses || []).map((course) => [course.code, course]));
  const goals = intentTokens(intent);
  const plannedCodes = new Set((plan || []).map((entry) => entry?.course?.code).filter(Boolean));
  for (const suggestion of suggestions || []) plannedCodes.add(suggestion.code);
  const quarterLoads = new Map();
  for (const entry of plan || []) {
    const q = Number(entry.assignedQ);
    if (!q) continue;
    quarterLoads.set(q, (quarterLoads.get(q) || 0) + Number(entry.course?.ec || 0));
  }
  const overload = Number(rulesConfig?.quarterOverloadEC) || 19;

  return (suggestions || []).map((suggestion) => {
    const course = coursesByCode.get(suggestion.code);
    const content = courseTokens(course);
    const matches = [...goals].filter((token) => content.has(token));
    const relevance = goals.size === 0 ? 0 : Math.min(1, matches.length / Math.min(6, goals.size));
    const q = Number(suggestion.assignedQ ?? suggestion.q ?? course?.quarters?.[0]);
    const scheduleFit = q ? (quarterLoads.get(q) || 0) + Number(course?.ec || 0) <= overload : true;
    const prereqs = Array.isArray(course?.prereqs) ? course.prereqs : [];
    const prereqsMet = prereqs.every((code) => plannedCodes.has(code) || completedCodes.has(code));
    const score = Math.round(55 + relevance * 30 + (scheduleFit ? 10 : 0) + (prereqsMet ? 5 : 0));

    return {
      ...suggestion,
      quality: {
        score,
        label:
          goals.size === 0
            ? "valid_option"
            : score >= 80
              ? "strong_match"
              : score >= 65
                ? "good_match"
                : "valid_option",
        signals: {
          careerMatches: matches.slice(0, 5),
          scheduleFit,
          prerequisitesMet: prereqsMet,
        },
      },
    };
  });
}
