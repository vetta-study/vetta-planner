import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { courseDetails } from "../db/schema.js";
import { DETAIL_FIELDS } from "./lib/courseDetailsBackup.mjs";

// The backup must carry EVERY course_details column (06-spec §1.2). The other
// test file mocks the schema, so only this one can notice a column added to
// db/schema.js and forgotten here — which would silently drop out of every
// backup and restore.
describe("courseDetailsBackup DETAIL_FIELDS", () => {
  it("lists every declared course_details column except id and courseId", () => {
    const declared = Object.keys(getTableColumns(courseDetails)).filter((k) => k !== "id" && k !== "courseId");
    expect([...DETAIL_FIELDS].sort()).toEqual(declared.sort());
  });
});
