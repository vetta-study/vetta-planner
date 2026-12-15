// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Per-tenant localStorage persistence for the student planner. Moved verbatim
// out of src/App.jsx (2026-09-24 cleanup, B7); App is the only importer.
//
// The blob belongs to ONE account: it carries the Clerk user id as `ownerId`
// (docs/plans/2026-09-27-signout-clears-planner.md). Without it, a student who
// signed in on a computer another student had just left opened on that
// student's plan, and the first save put it in their own account.
import {storage} from "./storage.js";
import {getActiveTenantSlug} from "./tenant.js";

var STORAGE_KEY="aePlanner."+getActiveTenantSlug()+".v1";
// Everything that is one person's planner data, for every tenant on the device:
// the plan blob and the two AI-exclusion mirrors (src/lib/aiExclusions.js).
// Device settings (consent, language, guide-seen, ID-account keys) stay.
// savedSig.v1 is usePlanSync's fingerprint of the last accepted save — not
// readable, but it belongs to the plan it fingerprints.
var PLANNER_DATA_PATTERN=/^aePlanner\.[a-z0-9-]+\.(v1|savedSig\.v1|dismissedCourses|aiShownNotTaken)$/;
function loadStored(){var s;try{s=storage.get(STORAGE_KEY);return s?JSON.parse(s):null;}catch(_e){return null;}}
var _stored=loadStored()||{};
// Set by a sign-out until the page navigates away: the planner is still
// mounted, and its persistence effect would otherwise write the plan straight
// back, without an owner, for the next account to adopt.
var _forgotten=false;
export function _g(k,d){return _stored[k]!==undefined?_stored[k]:d;}
// Merge, never replace. The single call site enumerates 29 known keys, so a
// plain overwrite silently dropped anything written under this key that the
// list does not mention — including any field added later and wired up
// everywhere except that literal. Reading fresh (not the module-level _stored
// snapshot) keeps a value written after load from being clobbered.
export function saveStored(obj){
  var prev;
  if(_forgotten)return;
  try{prev=loadStored()||{};}catch(_e){prev={};}
  storage.set(STORAGE_KEY,JSON.stringify(Object.assign({},prev,obj)));
}
// Plan reset: the plan goes, the owner stays.
export function clearStored(){
  var owner=_stored.ownerId;
  storage.remove(STORAGE_KEY);
  _stored={};
  if(owner)stampOwner(owner);
}
function stampOwner(userId){
  _stored.ownerId=userId;
  saveStored({ownerId:userId});
}
function wipePlannerData(){
  storage.removeMatching(PLANNER_DATA_PATTERN);
  _stored={};
}
// Sign-out: remove this device's planner data and ignore saves until the page
// is left (a full load resets the module).
export function forgetPlannerData(){
  wipePlannerData();
  _forgotten=true;
}
// Called by SignInGate before the planner mounts. "match": the blob is this
// account's. "adopted": no owner recorded yet (an empty device, or a blob from
// before owners existed) — stamped now. "foreign": another account's — wiped,
// then stamped for this one.
export function claimStoredPlanner(userId){
  var owner=_stored.ownerId;
  if(owner===userId)return "match";
  if(owner){
    wipePlannerData();
    stampOwner(userId);
    return "foreign";
  }
  stampOwner(userId);
  return "adopted";
}
