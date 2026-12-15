import { moduleColumn } from "./courseHelpers.js";

// Validates AI-suggested mastermodule codes against the column rules before
// they're shown as "Suggested by AI Coach" tags: drops codes that don't
// exist in the mastermodule catalogue, and — processing suggestions in the
// order the AI returned them — stops accepting more picks for a column once
// its running EC total would exceed that column's max.
export function validateColumnSuggestions(rawSuggestions, mmCourses, columns) {
  var courseByCode = {};
  (mmCourses || []).forEach((c) => {
    if (c.category === "mastermodule") courseByCode[c.code] = c;
  });
  var colMax = {};
  (columns || []).forEach((col) => {
    colMax[col.key] = col.max;
  });
  var colTotals = {};
  var seen = {};
  var result = {};
  (rawSuggestions || []).forEach((s) => {
    if (!s?.code || seen[s.code]) return;
    var course = courseByCode[s.code];
    if (!course) return;
    var col = moduleColumn(course);
    var colKey = col ? col.key : null;
    var max = colKey != null ? colMax[colKey] : null;
    var running = colTotals[colKey] || 0;
    if (max != null && running + (course.ec || 0) > max) return;
    colTotals[colKey] = running + (course.ec || 0);
    seen[s.code] = true;
    result[s.code] = typeof s.reason === "string" ? s.reason : "";
  });
  return result;
}
