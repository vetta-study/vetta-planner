import { createContext } from "react";
import { EMPTY_CLASHES } from "../../lib/timetable/clash.js";

// Map<courseCode, clash[]> for the student's plan, computed by useTimetable.
// A context rather than a prop so PlanCard (rendered from five call sites in
// PlannerPeriodGrid/SemesterGrid) needs no threading. Time clashes are
// warnings: they never enter `conflicts`, which drives blocking.
export const TimetableClashContext = createContext(EMPTY_CLASHES);
