// Entity adapters the I1 core can diff and apply. An entity a connector
// declares but that has no adapter here (offering, org_unit, programme, …) is
// fetched, counted `unsupported_target` and never applied (02-data-model §4.6).

import { courseAdapter } from "./course.js";
import { roomAdapter } from "./room.js";
import { examAdapter, sessionAdapter } from "./timetable.js";

export const ADAPTERS = {
  course: courseAdapter,
  room: roomAdapter,
  session: sessionAdapter,
  exam: examAdapter,
};
