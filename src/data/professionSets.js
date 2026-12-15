// Which career list a tenant shows (displayConfig.professionSet, IDE spec S9).
// Aerospace is the default, so a tenant without the key gets the exact arrays
// it always had. The key list is mirrored in api/_lib/tenantConfigSchema.js
// (PROFESSION_SETS) — add a set in both places.
import { IDE_PROFESSION_FAMILIES, IDE_PROFESSIONS } from "./professions-ide.js";
import { PROFESSION_FAMILIES, PROFESSIONS } from "./professions.js";

// Null prototype, so a key like "constructor" falls back to aerospace.
const SETS = Object.assign(Object.create(null), {
  aerospace: { professions: PROFESSIONS, families: PROFESSION_FAMILIES },
  ide: { professions: IDE_PROFESSIONS, families: IDE_PROFESSION_FAMILIES },
});

function setFor(name) {
  return SETS[name] || SETS.aerospace;
}

export function professionsFor(name) {
  return setFor(name).professions;
}

export function professionFamiliesFor(name) {
  return setFor(name).families;
}
