// Postgres error classification that survives drizzle's wrapping (the driver
// error sits in `cause`).

const codeOf = (err) => err?.code ?? err?.cause?.code;

/** 42P01 undefined_table: the code shipped before its migration did. */
export const isUndefinedTable = (err) => codeOf(err) === "42P01";

/**
 * 22012 division_by_zero. The "pin" statements (`SELECT 1 / count(*)`) abort a whole batch with it
 * when the row they guard changed since it was read; a driver that drops the code still says so in the message.
 */
export const isDivisionByZero = (err) =>
  codeOf(err) === "22012" || /division by zero/i.test(String(err?.message || ""));
