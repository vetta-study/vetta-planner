// drizzle-orm's DrizzleQueryError message is `Failed query: <sql>\nparams: <values>`
// (node_modules/drizzle-orm/errors.js). The values are whatever the query was
// bound with — user ids, plan contents, calendar tokens — so an error message
// must never leave the process with them attached. The SQL text stays: it is
// what makes an incident diagnosable, and it holds placeholders, not data.

const PARAMS_MARKER = /\n\s*params:[\s\S]*$/;

export function stripQueryParams(message) {
  if (typeof message !== "string") return message;
  return message.replace(PARAMS_MARKER, "\nparams: [redacted]");
}
