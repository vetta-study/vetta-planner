// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Plan-edit handlers for Plan A and Plan B — add / remove / move a course, the
// AI accept paths and their single-slot undo, the thesis-split toggle and the
// atomic restructure. Moved out of src/App.jsx (2026-09-24 cleanup, B7).
//
// Every value the handlers read is passed in under the SAME name App uses, so
// the bodies below are App's code unchanged. App calls this hook above its
// `if(step===0)return` guard (App.stepHookOrder.dom.test.jsx): it calls
// useRef/useState/useCallback, and hooks must run on every render.
import {useRef, useState, useCallback} from "react";
import {t} from "../lib/i18n.js";
import {trackEvent} from "../lib/track.js";
import {_aiInBrowse, _isTUM, isYearLayout, qLabel} from "../lib/tenantFlags.js";
import {findNewValidationFindings, findRemovalBlockingFindings, findAddBlockingFindings, findSwapBlockingFindings, pairedRemovalsForAdd, buildRestructurePrompt, AI_ADD_TOLERATED_FINDINGS} from "../lib/validation.js";
import {withSpanOverrides, pinThesis, previewRestructureMoves, buildRestructuredPlan} from "../lib/planStructure.js";
import {mkPlanEntry} from "../lib/planHelpers.js";
import {swapPartnerFor} from "../lib/applySuggestions.js";
import {findingReasonText} from "../lib/findingText.js";

// Finding types an AI-accepted *add* is allowed to introduce — see
// AI_ADD_TOLERATED_FINDINGS in src/lib/validation.js, which the server's
// suggestion verifier reads from too so the two ends of the pipeline can never
// disagree on what makes a suggestion unacceptable. A lone removal is judged by
// findRemovalBlockingFindings, the helper the server's removalNeedsSwap wraps.
var ADD_IGNORED_FINDINGS=AI_ADD_TOLERATED_FINDINGS;

export function usePlanEdits(deps){
  var {plan,setPlan,planA,setPlanA,planB,setPlanB,activePlan,yv,yvB,n,intakeOffset,effectiveSplitCodes,getRulesConfig,completedCredits,completedCodes,aiSug,aiRemoveSug,setAiRemoveSug,setAiNotice,aiPromptVersion,aiQuality,aiProvenance,aiTargetQ,setAiSug,setAiMoveSug,reconcileAfterAccept,confirmRemove,setConfirmRemove,splitCourseCodes,setSplitCourseCodes,periodCount,setPeriodCount,structureMode,setYv,periodsPerYear,hasRemoteId,commitPlanChange,setToast,setRefinePrompt,setRestructureOpen,setBrowse,onCourseRemoved}=deps;
  // Single-slot, single-level undo for AI-accepted changes (Plan A only).
  // Captures the pre-mutation `plan` before an AI-sourced add/removal, so
  // undoLastAiChange() can restore it. Any manual (non-AI) mutation path
  // invalidates the ref so undo never resurrects stale state.
  var aiUndoRef=useRef(null);
  var [aiUndoAvailable,setAiUndoAvailable]=useState(false);
  function undoLastAiChange(){
    if(!aiUndoRef.current)return;
    var restored=aiUndoRef.current;
    setPlan(function(){return restored;});
    clearAiUndo();
    trackEvent("ai_change_undone",{plan_variant:activePlan});
  }
  // The ref and the flag are one invariant ("is there a plan to restore?") —
  // both directions live here so no mutation path can set one without the
  // other. Every manual (non-AI) edit clears the slot, so undo can never
  // resurrect a plan the student has since changed by hand.
  function setAiUndo(prevPlan){aiUndoRef.current=prevPlan;setAiUndoAvailable(true);}
  function clearAiUndo(){aiUndoRef.current=null;setAiUndoAvailable(false);}
  // Shared AI-apply guard for both plans and both directions. Re-runs the
  // deterministic validation against the post-change plan and returns true —
  // after surfacing the notice and the ai_apply_blocked event — when the change
  // would introduce new findings, in which case the caller must abort.
  //
  // NOTE: this is a plain per-render function, deliberately NOT in the
  // useCallback dep arrays of addToPlan/addToPlanB (that would defeat the
  // React.memo boundary on BrowseElectives). Safe only because both callbacks
  // already list everything it reads — getRulesConfig, completedCredits,
  // completedCodes, setAiNotice, activePlan, n, effectiveSplitCodes, and
  // (for aiAddDecision below) aiRemoveSug/setAiRemoveSug. Add a new state
  // read here and you MUST add it to those dep arrays too, or they close
  // over stale values.
  function aiApplyBlocked(prevPlan,nextPlan,opts){
    // The removal branch does not read nextPlan: it removes opts.code from prevPlan itself.
    var removing=opts.action==="remove";
    // Both directions use the server verifier's own helper, so a card the server
    // approved is one this click applies. A removal goes through
    // findRemovalBlockingFindings (what removalNeedsSwap asks: an over-max plan
    // stepping down into the soft band, or a period left light, is fine; a new
    // total_ec_low or category shortfall is not). An add goes through
    // findAddBlockingFindings, which also tolerates a period overload the course
    // had no way to avoid.
    var spanPrev=withSpanOverrides(prevPlan,effectiveSplitCodes);
    var newFindings=removing
      ?findRemovalBlockingFindings(spanPrev,spanPrev.filter(function(p){return p.course.code===opts.code;}),getRulesConfig(),completedCredits,completedCodes,n,intakeOffset)
      :findAddBlockingFindings(spanPrev,withSpanOverrides(nextPlan,effectiveSplitCodes),[opts.code],getRulesConfig(),completedCredits,completedCodes,ADD_IGNORED_FINDINGS,n,intakeOffset);
    if(newFindings.length===0)return false;
    var types=newFindings.map(function(f){return f.type;});
    var reason=findingReasonText(newFindings);
    setAiNotice(removing
      ?t("Removing {code} is no longer safe for your current plan. It would create: {reason}. Regenerate the repair.",{code:opts.code,reason:reason})
      :t("{code} couldn't be added at that quarter. It would create: {reason}. Try a different quarter or Regenerate.",{code:opts.code,reason:reason}));
    trackEvent("ai_apply_blocked",{code:opts.code,...(removing?{action:"remove"}:{}),findings:types,plan_variant:opts.variant});
    return true;
  }
  // Accept-time decision for an AI-suggested ADD. The server verifies a
  // suggestion as a PACKAGE (its apply-guard baseline already has the suggested
  // removals applied), but the student gets separate Add and Remove buttons and
  // can only press one at a time. Judging the add against the plan with those
  // removals still unspent refused cards the server had legitimately approved —
  // TUM's 11 EC Term Project against the 120/124 EC cap being the case that
  // cannot be worked around in any click order. So: if the add only fits once
  // the AI's own paired removals happen, apply them together.
  // Same dep-array caveat as aiApplyBlocked above.
  function aiAddDecision(prevPlan,addEntry,variant){
    var candidates=(aiRemoveSug||[])
      .map(function(r){return prevPlan.find(function(p){return p.course.code===r.code;});})
      // Never auto-drop a thesis or a compulsory entry: tryRemove refuses the
      // first outright and routes the second through an explicit confirm.
      .filter(function(e){return e&&e.course.category!=="thesis"&&!e.compulsory;});
    var removals=pairedRemovalsForAdd(withSpanOverrides(prevPlan,effectiveSplitCodes),[addEntry],candidates,getRulesConfig(),completedCredits,completedCodes,ADD_IGNORED_FINDINGS,n,intakeOffset);
    if(removals)return{ok:true,removals:removals};
    aiApplyBlocked(prevPlan,prevPlan.concat([addEntry]),{code:addEntry.course.code,variant:variant});
    return{ok:false,removals:[]};
  }
  // The plan entry an add lands as, for the Plan B add and the swap paths (Plan
  // A's add also balances across periods, so it builds its own). `yearOpts`
  // carries the year-layout placement (IDE spec S3.3) for a Plan A AI accept,
  // same keys addToPlan passes; Plan B never had year-aware placement.
  function placedEntry(course,preferQ3,targetQ,yearOpts){
    return mkPlanEntry(course,Object.assign({isTUM:_isTUM,preferQ3:preferQ3,targetQ:targetQ,periodCount:n,offset:intakeOffset},yearOpts));
  }
  // Removals become swaps. A suggested removal the plan total cannot afford on
  // its own arrives with `swapFor`: the suggested add it must be applied with.
  // swapPartnerFor (src/lib/applySuggestions.js) is the one rule for when that
  // swap is still open; the two surfaces that render it use it too.
  // Same dep-array caveat as aiApplyBlocked above.
  function pendingSwapPartner(prevPlan,code){
    return swapPartnerFor((aiRemoveSug||[]).find(function(x){return x.code===code;}),prevPlan,aiSug);
  }
  // Applies a swap: the removal and its paired add land in ONE plan update and
  // ONE undo step. Judged by findSwapBlockingFindings, the verdict the server
  // verifier used to approve the pair (api/_lib/suggestionVerifier.js
  // swapRemovalDefects) — same helper, same tolerated findings, same baseline.
  // Plan B keeps its divergence: no undo slot. Same dep-array caveat as above.
  // `surface` is the card's surface ("browse"/"panel"), for ai_accepted.
  function applyAiSwap(variant,outEntry,addCourse,surface){
    var isB=variant==="B";
    var prevPlan=isB?(planB||[]):plan;
    var code=outEntry.course.code;
    var addEntry=placedEntry(addCourse,(isB?yvB:yv)===2,aiTargetQ[addCourse.code],isB?undefined:{yearAware:isYearLayout(),activeYear:yv,periodsPerYear:periodsPerYear,targetIsPeriod:true});
    var blocking=findSwapBlockingFindings(withSpanOverrides(prevPlan,effectiveSplitCodes),[outEntry],[addEntry],getRulesConfig(),completedCredits,completedCodes,ADD_IGNORED_FINDINGS,n,intakeOffset);
    var planVariant=isB?"B":activePlan;
    var types=blocking.map(function(f){return f.type;});
    if(types.length>0){
      setAiNotice(t("Swapping {out} for {in} is no longer safe for your current plan. It would create: {reason}. Regenerate the repair.",{out:code,in:addCourse.code,reason:findingReasonText(blocking)}));
      trackEvent("ai_apply_blocked",{code:code,action:"swap",swapFor:addCourse.code,findings:types,plan_variant:planVariant});
      return;
    }
    addEntry.aiSuggestion={promptVersion:aiPromptVersion,quality:aiQuality[addCourse.code]||null};
    var swapped=function(pv){return (pv||[]).filter(function(p){return p.course.code!==code;}).concat([addEntry]);};
    if(isB)setPlanB(swapped);
    else{setAiUndo(plan);setPlan(swapped);}
    setAiSug(function(pv){return pv.filter(function(x){return x.code!==addCourse.code;});});
    setAiRemoveSug(function(pv){return pv.filter(function(x){return x.code!==code;});});
    // The add half is an accepted AI suggestion: counted only once it landed,
    // on both plans (same shape as each plan's own accept path).
    trackEvent("ai_accepted",isB
      ?{code:addCourse.code,from:"planB",promptVersion:aiPromptVersion,provenance:aiProvenance[addCourse.code]||"ai",qualityScore:aiQuality[addCourse.code]?.score||null}
      :{code:addCourse.code,from:"planA",source:surface||"panel",promptVersion:aiPromptVersion,provenance:aiProvenance[addCourse.code]||"ai",qualityScore:aiQuality[addCourse.code]?.score||null});
    trackEvent("course_removed",{code:code,source:"ai_swap",plan_variant:planVariant,wasAiSuggested:!!outEntry.aiSuggestion});
    trackEvent("course_added",{code:addCourse.code,source:"ai_swap",quarter:addEntry.assignedQ,plan_variant:planVariant,promptVersion:aiPromptVersion,qualityScore:aiQuality[addCourse.code]?.score||null});
    // The confirmation goes through reconcileAfterAccept, which would
    // otherwise overwrite it with "Suggestions updated…" for this very swap.
    reconcileAfterAccept(swapped(prevPlan),{acceptedCodes:[code],notice:t("Swapped {out} for {in}.",{out:code,in:addCourse.code})});
  }
  // The Plan A entry an add of `c` lands as. addToPlan builds its entry here,
  // and Browse's fit preview (previewAddEntry below, browse-relevance spec
  // §6.2) asks the very same question, so a card's "Sem 2 would be 36 EC"
  // talks about the semester the course will actually land in.
  function addEntryFor(c,targetQ,balance,targetIsPeriod){
    return mkPlanEntry(c,{isTUM:_isTUM,preferQ3:!balance&&yv===2,targetQ:targetQ,balanceAcross:balance?plan:undefined,periodCount:n,offset:intakeOffset,yearAware:isYearLayout(),activeYear:yv,periodsPerYear:periodsPerYear,targetIsPeriod:targetIsPeriod});
  }
  // A plain Browse add (no balance, not an AI period): stable identity so the
  // memoised fit context in App.jsx only changes when placement can.
  // biome-ignore lint/correctness/useExhaustiveDependencies: addEntryFor is a per-render function whose non-balance branch reads exactly yv, n, intakeOffset and periodsPerYear (plan is read only when balance is true, which this never passes)
  var previewAddEntry=useCallback(function(c,targetQ){return addEntryFor(c,targetQ,false,false);},[yv,n,intakeOffset,periodsPerYear]);
  // useCallback: passed as the `onAdd` prop into React.memo'd BrowseElectives
  // — a plain function declaration would get a new identity every App render
  // and defeat the memo boundary.
  // biome-ignore lint/correctness/useExhaustiveDependencies: aiAddDecision/setAiUndo/clearAiUndo are plain per-render functions, deliberately excluded — see the "Same dep-array caveat as aiApplyBlocked above" comment on aiAddDecision; this array already lists everything they transitively read (getRulesConfig, completedCredits, completedCodes, aiRemoveSug, n, effectiveSplitCodes), so it stays correct without forcing a new closure every render
  var addToPlan=useCallback(function(c,source,targetQ,opts){
    var newPlan=plan,balance,entry,dropped,decision,pairedNotice,result=null;
    if(!plan.find(function(p){return p.course.code===c.code;})){
      // opts.balance spreads the pick across the semesters the course actually
      // runs in (see pickBalancedQuarter). ONLY the module-columns onboarding
      // page passes it: that page shows no semesters at all, so the student has
      // no way to place anything and every pick would otherwise stack into
      // Year 1. It deliberately does NOT key off source==="module-column",
      // because BrowseElectives tags mastermodule adds with that same source —
      // and on the planner the Browse card visibly names the semester it is
      // about to add to, so silently overriding it would make the card lie.
      balance=!!opts?.balance;
      // Year layout (IDE spec S3.3): place into the year tab the student is on,
      // and keep an AI accept's server-stamped period. Off for TUM/TU Delft.
      entry=addEntryFor(c,targetQ,balance,source==="ai_accepted");
      newPlan=plan.concat([entry]);
      dropped=null;
      if(source==="ai_accepted"){
        decision=aiAddDecision(plan,entry,activePlan);
        if(!decision.ok)return null;
        entry.aiSuggestion={promptVersion:aiPromptVersion,quality:aiQuality[c.code]||null};
        setAiUndo(plan);
        if(decision.removals.length>0){
          dropped=new Set(decision.removals.map(function(e){return e.course.code;}));
          newPlan=plan.filter(function(p){return !dropped.has(p.course.code);}).concat([entry]);
          setAiRemoveSug(function(pv){return pv.filter(function(x){return !dropped.has(x.code);});});
          // Handed to reconcileAfterAccept below, which used to overwrite it.
          pairedNotice=t("Added {code} together with the AI's paired removal: {removed}. It does not fit otherwise.",{code:c.code,removed:Array.from(dropped).join(", ")});
          trackEvent("ai_paired_removal_applied",{code:c.code,removed:Array.from(dropped),plan_variant:activePlan});
        }
      }
      else clearAiUndo();
      setPlan(dropped
        ?function(pv){return pv.filter(function(p){return !dropped.has(p.course.code);}).concat([entry]);}
        :function(pv){return pv.concat([entry]);});
      trackEvent("course_added",{code:c.code,source:source||"browse",quarter:entry.assignedQ,plan_variant:activePlan,promptVersion:entry.aiSuggestion?.promptVersion||null,qualityScore:entry.aiSuggestion?.quality?.score||null});
      // Returned to the caller (BrowseCard, via BrowseElectives/ResultList's
      // pass-through onAdd wrappers, which return whatever this call returns)
      // so the card can confirm the ACTUAL period the course landed in — the
      // plan grid is off-screen while Browse is open, so this is the only way
      // the student learns where it went (Shneiderman: visible + reversible).
      // `undo` closes over this exact course code + assignedQ, not "the last
      // thing added", so it stays correct if the student adds a second course
      // before the first confirmation times out.
      result={period:entry.assignedQ,undo:function(){
        setPlan(function(pv){return pv.filter(function(p){return !(p.course.code===c.code&&p.assignedQ===entry.assignedQ);});});
      }};
    }
    setAiSug(function(pv){return pv.filter(function(x){return x.code!==c.code;});});
    if(newPlan!==plan)reconcileAfterAccept(newPlan,pairedNotice?{acceptedCodes:Array.from(dropped),notice:pairedNotice}:undefined);
    return result;
  },[plan,setPlan,_isTUM,yv,activePlan,setAiSug,reconcileAfterAccept,getRulesConfig,completedCredits,completedCodes,setAiNotice,aiPromptVersion,aiQuality,aiRemoveSug,setAiRemoveSug,n,intakeOffset,effectiveSplitCodes,periodsPerYear]);
  // Several plain adds as ONE plan change (the TUMonline calendar sheet's
  // "Add {n} courses to my plan"). Calling addToPlan n times in one event
  // would hand reconcileAfterAccept n plans that each hold only one of the new
  // courses — it reads the pre-click `plan` every time — so the suggestion and
  // target state would end up computed for a plan missing all but the last.
  // Placement is addToPlan's (addEntryFor, no balance, not an AI period), so a
  // column the course is not offered in is ignored exactly as for a Browse add.
  // items: [{course, targetQ}] → the codes added.
  // biome-ignore lint/correctness/useExhaustiveDependencies: addEntryFor/clearAiUndo are plain per-render functions; addEntryFor's non-balance branch reads exactly yv, n, intakeOffset and periodsPerYear, listed here
  var addManyToPlan=useCallback(function(items,source){
    var have=new Set(plan.map(function(p){return p.course.code;}));
    var entries=[];
    items.forEach(function(item){
      var c=item.course;
      if(!c||have.has(c.code))return;
      have.add(c.code);
      entries.push(addEntryFor(c,item.targetQ,false,false));
    });
    if(!entries.length)return [];
    clearAiUndo();
    var addedCodes=new Set(entries.map(function(e){return e.course.code;}));
    setPlan(function(pv){return pv.concat(entries);});
    entries.forEach(function(e){trackEvent("course_added",{code:e.course.code,source:source||"browse",quarter:e.assignedQ,plan_variant:activePlan,promptVersion:null,qualityScore:null});});
    setAiSug(function(pv){return pv.filter(function(x){return !addedCodes.has(x.code);});});
    reconcileAfterAccept(plan.concat(entries));
    return Array.from(addedCodes);
  },[plan,setPlan,activePlan,setAiSug,reconcileAfterAccept,yv,n,intakeOffset,periodsPerYear]);
  // One remove path and one move path for both plans. The Plan A and Plan B
  // handlers began as copies and drifted apart. Which behaviour is intended is
  // a founder decision not yet made (docs/plans/2026-09-24-code-cleanup-plan.md
  // §5, decision 1), so each variant branch below reproduces that variant's
  // pre-merge behaviour exactly, and every difference is tagged DIVERGENCE(A/B).
  function removeEntry(variant,entry,source,surface){
    var newPlan;
    // A compulsory thesis is never removable. One added by mistake from another
    // programme (IDE spec S6: a Browse add carries compulsory:false) is. Keyed
    // on an EXPLICIT false, so an entry that predates the field stays locked.
    if(entry.course.category==="thesis"&&entry.compulsory!==false)return;
    // An AI removal paired with an add is a swap: both land together, or
    // neither does. Never for a compulsory entry — Plan A confirms those first.
    var swapPartner=source==="ai_removal_accepted"?pendingSwapPartner(variant==="B"?(planB||[]):plan,entry.course.code):null;
    if(swapPartner){applyAiSwap(variant,entry,swapPartner,surface);return;}
    if(variant==="B"){
      // DIVERGENCE(A/B): no compulsory-course confirm on Plan B. A compulsory
      // entry is removed at once; Plan A routes it through confirmRemove.
      newPlan=(planB||[]).filter(function(p){return p.course.code!==entry.course.code;});
      if(source==="ai_removal_accepted"){
        if(aiApplyBlocked(planB||[],newPlan,{code:entry.course.code,action:"remove",variant:"B"}))return;
        // DIVERGENCE(A/B): Plan B never touches the AI-undo slot (Plan A sets it
        // on an AI removal and clears it on a manual one), and it reconciles the
        // AI suggestion lists only after an AI removal, before the plan update.
        // Plan A reconciles after every non-compulsory removal.
        reconcileAfterAccept(newPlan);
      }
      // DIVERGENCE(A/B): Plan B writes the computed plan; Plan A uses a
      // functional update.
      setPlanB(newPlan);
      // DIVERGENCE(A/B): course_removed carries `source` (default "planner") on
      // Plan B but `was_compulsory:false` on Plan A, and plan_variant is the
      // literal "B" here but activePlan on Plan A.
      trackEvent("course_removed",{code:entry.course.code,source:source||"planner",plan_variant:"B",wasAiSuggested:!!entry.aiSuggestion});
      // DIVERGENCE(A/B): ai_suggestion_removed_later is skipped for an AI
      // removal on Plan B and carries plan_variant; Plan A fires it for any
      // removal of an AI-suggested entry, without plan_variant.
      if(entry.aiSuggestion&&source!=="ai_removal_accepted"){
        trackEvent("ai_suggestion_removed_later",{code:entry.course.code,plan_variant:"B",promptVersion:entry.aiSuggestion.promptVersion||null,qualityScore:entry.aiSuggestion.quality?.score||null});
      }
      return;
    }
    if(entry.compulsory){setConfirmRemove(entry);}
    else{
      newPlan=plan.filter(function(p){return p.course.code!==entry.course.code;});
      if(source==="ai_removal_accepted"){
        if(aiApplyBlocked(plan,newPlan,{code:entry.course.code,action:"remove",variant:activePlan}))return;
        setAiUndo(plan);
      }
      else clearAiUndo();
      setPlan(function(pv){return pv.filter(function(p){return p.course.code!==entry.course.code;});});
      // A manual remove is one click with no confirm, so it gets a 6 s undo
      // (App.jsx's neutral toast). AI removals keep their own undo slot above.
      if(source!=="ai_removal_accepted"&&typeof onCourseRemoved==="function")onCourseRemoved(entry,function(){restoreRemoved(entry);});
      trackEvent("course_removed",{code:entry.course.code,was_compulsory:false,plan_variant:activePlan,wasAiSuggested:!!entry.aiSuggestion});
      if(entry.aiSuggestion)trackEvent("ai_suggestion_removed_later",{code:entry.course.code,promptVersion:entry.aiSuggestion.promptVersion||null,qualityScore:entry.aiSuggestion.quality?.score||null});
      reconcileAfterAccept(newPlan);
    }
  }
  // Undo of a manual Plan A removal: put THAT entry back, leaving every add or
  // move made since untouched (a whole-plan snapshot would discard them).
  function restoreRemoved(entry){
    setPlan(function(pv){return pv.some(function(p){return p.course.code===entry.course.code;})?pv:pv.concat([entry]);});
    trackEvent("course_remove_undone",{code:entry.course.code,plan_variant:activePlan});
  }
  function tryRemove(entry,source,surface){removeEntry("A",entry,source,surface);}
  function removePlanBEntry(entry,source){removeEntry("B",entry,source);}
  function confirmYes(){
    var newPlan,removed;
    if(confirmRemove){
      newPlan=plan.filter(function(p){return p.course.code!==confirmRemove.course.code;});
      clearAiUndo();
      setPlan(function(pv){return pv.filter(function(p){return p.course.code!==confirmRemove.course.code;});});
      // After "Yes, remove it" the checklist only says "Missing: {code}" with
      // no way back — the undo toast is that way back.
      if(typeof onCourseRemoved==="function"){removed=confirmRemove;onCourseRemoved(removed,function(){restoreRemoved(removed);});}
      trackEvent("course_removed",{code:confirmRemove.course.code,was_compulsory:true,plan_variant:activePlan});
      setConfirmRemove(null);
      reconcileAfterAccept(newPlan);
    }
  }
  // Accept an AI re-placement: same course, different period. Cheapest repair
  // there is — nothing is added or given up — so it only has to clear the same
  // guard every other AI-applied edit does.
  function applyAiMove(code,to,variant){
    var source=variant==="B"?(planB||[]):plan;
    var entry=source.find(function(p){return p.course.code===code;});
    if(!entry)return;
    var nextPlan=source.map(function(p){return p.course.code===code?{...p,assignedQ:to}:p;});
    var newFindings=findNewValidationFindings(withSpanOverrides(source,effectiveSplitCodes),withSpanOverrides(nextPlan,effectiveSplitCodes),getRulesConfig(),completedCredits,completedCodes,ADD_IGNORED_FINDINGS,n,intakeOffset);
    if(newFindings.length>0){
      setAiNotice(t("Moving {code} there is no longer safe. It would create: {reason}. Regenerate the repair.",{code:code,reason:findingReasonText(newFindings)}));
      trackEvent("ai_apply_blocked",{code:code,action:"move",findings:newFindings.map(function(f){return f.type;}),plan_variant:variant});
      return;
    }
    if(variant==="B")setPlanB(nextPlan);
    else{setAiUndo(plan);setPlan(function(pv){return pv.map(function(p){return p.course.code===code?{...p,assignedQ:to}:p;});});}
    setAiMoveSug(function(pv){return pv.filter(function(m){return m.code!==code;});});
    trackEvent("ai_move_accepted",{code:code,to:to,plan_variant:variant});
    // course_moved is the COMPLETE census of quarter changes; ai_move_accepted
    // is the AI-suggestion funnel's accept step, which happens to be a labelled
    // subset of it. Both fire here on purpose — they answer different questions
    // ("how much re-sequencing happens, and how much of it is AI-driven" vs
    // "what share of AI move suggestions are taken"). They must never be summed.
    trackCourseMoved(code,entry.assignedQ,to,"ai",variant);
    reconcileAfterAccept(nextPlan);
  }
  // W5's intent half. The plan called this `course_quarter_changed`; the name
  // used is `course_moved`, which was ALREADY in ALLOWED_CLIENT_EVENTS
  // (api/analytics.js) beside course_added/course_removed and means exactly the
  // same thing — it had simply never been fired from anywhere. Adding a second
  // name would have left a synonym pair in the allowlist forever.
  function trackCourseMoved(code,fromQ,toQ,trigger,variant){
    // A picker click that re-selects the current quarter is not a move. And a
    // move whose origin could not be read is dropped rather than sent with a
    // null from_q — an unattributable row would only dilute the from/to matrix
    // this event exists to build.
    if(!Number.isInteger(fromQ)||!Number.isInteger(toQ)||fromQ===toQ)return;
    trackEvent("course_moved",{course_code:code,from_q:fromQ,to_q:toQ,trigger:trigger,plan_variant:variant});
  }
  function moveEntry(variant,code,q){
    var prev;
    if(variant==="B"){
      prev=(planB||[]).find(function(p){return p.course.code===code;});
      trackCourseMoved(code,prev?prev.assignedQ:null,q,"manual","B");
      // DIVERGENCE(A/B): a manual move on Plan B leaves the AI-undo slot alone;
      // on Plan A it clears it. plan_variant is "B" here, activePlan on Plan A.
      setPlanB(function(pv){return(pv||[]).map(function(p){return p.course.code===code?{...p,assignedQ:q}:p;});});
      return;
    }
    prev=plan.find(function(p){return p.course.code===code;});
    trackCourseMoved(code,prev?prev.assignedQ:null,q,"manual",activePlan);
    clearAiUndo();setPlan(function(pv){return pv.map(function(p){return p.course.code===code?{...p,assignedQ:q}:p;});});
  }
  function chQ(code,q){moveEntry("A",code,q);}
  function chQPlanB(code,q){moveEntry("B",code,q);}
  // ── Multi-semester plan structure: thesis split + restructure (§6/§11) ──────
  var [restructureAnnouncement,setRestructureAnnouncement]=useState("");
  // The restructure question on its way into Plan A's Browse search box
  // (BrowseElectives' seedSearch). BrowseElectives hands it back as null once
  // applied, so it is never re-applied on a later remount.
  var [restructureSeed,setRestructureSeed]=useState(null);
  function toggleThesisSplit(code){
    var has=splitCourseCodes.indexOf(code)>=0;
    var next=has?splitCourseCodes.filter(function(c){return c!==code;}):splitCourseCodes.concat([code]);
    setSplitCourseCodes(next);
    // Splitting shortens the legal start window by one period, so the pinned
    // thesis has to slide back from n to n-1 (and forward again on unsplit) —
    // without this the toggle would be permanently unusable on a pinned
    // thesis, since its own start already sits at the last period.
    setPlanA(function(prev){return pinThesis(prev,n,next,intakeOffset);});
    setPlanB(function(prev){return prev?pinThesis(prev,n,next,intakeOffset):prev;});
    trackEvent("thesis_split_toggled",{code:code,split:!has});
  }
  // Atomic restructure command: usePlanSync's commitPlanChange bypasses the
  // debounce and resolves {ok:false} on server rejection so confirmRestructure
  // can revert its snapshot. Guests (no remote plan yet) resolve ok locally.
  function applyRestructure(nextPlanA,nextPlanB,extras){
    if(!hasRemoteId)return Promise.resolve({ok:true});
    return commitPlanChange(nextPlanA,nextPlanB,extras);
  }
  function confirmRestructure(m){
    var movesA=previewRestructureMoves(planA,m,splitCourseCodes,intakeOffset);
    var movesB=planB?previewRestructureMoves(planB,m,splitCourseCodes,intakeOffset):[];
    var nextPlanA=buildRestructuredPlan(planA,movesA);
    var nextPlanB=planB?buildRestructuredPlan(planB,movesB):planB;
    var unsplitCodes={};
    movesA.concat(movesB).forEach(function(mv){if(mv.unsplit)unsplitCodes[mv.code]=true;});
    var nextSplitCodes=splitCourseCodes.filter(function(code){return !unsplitCodes[code];});
    var snapshot={planA:planA,planB:planB,periodCount:periodCount,splitCourseCodes:splitCourseCodes,yv:yv};
    setPlanA(nextPlanA);
    setPlanB(nextPlanB);
    setPeriodCount(m);
    setSplitCourseCodes(nextSplitCodes);
    // Clamp the visible year tab on shrink: viewing Year 4 while shrinking
    // 8->4 would otherwise leave a phantom tab state with Sem 7/8 cards one
    // click away. Restored from the snapshot on server rejection below.
    setYv(Math.min(yv,Math.max(1,Math.ceil(m/periodsPerYear))));
    var movedCount=movesA.concat(movesB).filter(function(mv){return mv.moved;}).length;
    // structureMode must ride along: commitPlanChange sends these extras as
    // the plan's complete state, so omitting it would drop the stored mode
    // until the next debounced save — a reload in that window would reopen
    // the plan as fullTime while keeping the restructured period count.
    applyRestructure(nextPlanA,nextPlanB,{periodCount:m,structureMode:structureMode,splitCourseCodes:nextSplitCodes}).then(function(res){
      if(!res?.ok){
        setPlanA(snapshot.planA);
        setPlanB(snapshot.planB);
        setPeriodCount(snapshot.periodCount);
        setSplitCourseCodes(snapshot.splitCourseCodes);
        setYv(snapshot.yv);
        setToast(t("Change not saved. Your plan is unchanged."));
        setRestructureAnnouncement(t("Structure change failed. Nothing was moved."));
        return;
      }
      trackEvent("structure_changed",{from:n,to:m,moved:movedCount});
      // Mitigation 4 (plan §6): hand the student a ready-made question instead of
      // leaving them to look at placements they did not choose. PRE-FILL only —
      // askAI() spends one of the 50 monthly AI calls and would collide with an
      // in-flight request, and a restructure is a layout action, not an AI one.
      // Seeded only after the server confirms: the revert path above would
      // otherwise advertise moves it just undid.
      // Built from movesA only: a Plan B fold would ask the model about
      // courses that are not in the plan the student is looking at.
      var restructurePrompt=buildRestructurePrompt(movesA,n,m,qLabel,t);
      // The box this used to pre-fill lived in the "AI Recommendations"
      // accordion, deleted 2026-09-22. Plan A's prompt is now the Browse search
      // box — ✦ Suggest for me sends whatever is in it (AiSuggestButton.jsx) —
      // so the question goes there: Browse opens, BrowseElectives fills,
      // scrolls to and focuses the box, and the student reads, edits or sends
      // it. The catalogue under it shows "No exact match. Closest courses:"
      // while the question sits there; that is the price of one box doing both
      // jobs. Only with aiInBrowse on: without the ✦ button nothing could send
      // it. refinePrompt is still seeded for Plan B's own box, as it always was.
      var seededBrowse=!!restructurePrompt&&_aiInBrowse;
      if(restructurePrompt)setRefinePrompt(restructurePrompt);
      if(seededBrowse){setRestructureSeed(restructurePrompt);setBrowse(true);}
      setRestructureAnnouncement(movedCount>0?(seededBrowse?t("Structure updated. {count} courses moved. A question about them is ready in the Browse search box.",{count:movedCount}):t("Structure updated. {count} courses moved.",{count:movedCount})):t("Structure updated. No placements changed."));
      setRestructureOpen(false);
    });
  }
  // useCallback: passed as `onAdd` into React.memo'd BrowseElectives (Plan B panel).
  // biome-ignore lint/correctness/useExhaustiveDependencies: aiAddDecision is a plain per-render function, deliberately excluded — see the "Same dep-array caveat as aiApplyBlocked above" comment on aiAddDecision; this array already lists everything it transitively reads (getRulesConfig, completedCredits, completedCodes, aiRemoveSug, n, effectiveSplitCodes), so it stays correct without forcing a new closure every render
  var addToPlanB=useCallback(function(c,source,targetQ){
    var entry,newPlan,decision,droppedB,result=null;
    if(!(planB||[]).find(function(p){return p.course.code===c.code;})){
      entry=placedEntry(c,yvB===2,targetQ);
      newPlan=(planB||[]).concat([entry]);
      if(source==="ai_accepted"){
        decision=aiAddDecision(planB||[],entry,"B");
        if(!decision.ok)return null;
        entry.aiSuggestion={promptVersion:aiPromptVersion,quality:aiQuality[c.code]||null};
        if(decision.removals.length>0){
          droppedB=new Set(decision.removals.map(function(e){return e.course.code;}));
          newPlan=(planB||[]).filter(function(p){return !droppedB.has(p.course.code);}).concat([entry]);
          setAiRemoveSug(function(pv){return pv.filter(function(x){return !droppedB.has(x.code);});});
          setAiNotice(t("Added {code} together with the AI's paired removal: {removed}. It does not fit otherwise.",{code:c.code,removed:Array.from(droppedB).join(", ")}));
          trackEvent("ai_paired_removal_applied",{code:c.code,removed:Array.from(droppedB),plan_variant:"B"});
        }
      }
      setPlanB(newPlan);
      trackEvent("course_added",{code:c.code,source:source||"browse",quarter:entry.assignedQ,plan_variant:"B",promptVersion:entry.aiSuggestion?.promptVersion||null,qualityScore:entry.aiSuggestion?.quality?.score||null});
      if(source==="ai_accepted")reconcileAfterAccept(newPlan);
      // Same contract as addToPlan above — the Plan B Browse panel renders the
      // identical BrowseCard, so its confirmation/undo needs the same shape.
      result={period:entry.assignedQ,undo:function(){
        setPlanB(function(pv){return (pv||[]).filter(function(p){return !(p.course.code===c.code&&p.assignedQ===entry.assignedQ);});});
      }};
    }
    setAiSug(function(pv){return pv.filter(function(x){return x.code!==c.code;});});
    return result;
  },[planB,setPlanB,_isTUM,yvB,setAiSug,getRulesConfig,completedCredits,completedCodes,setAiNotice,aiPromptVersion,aiQuality,reconcileAfterAccept,aiRemoveSug,setAiRemoveSug,n,intakeOffset,effectiveSplitCodes]);

  // A course from another Master's programme, typed by the student. Bypasses
  // mkPlanEntry on purpose: that helper resolves a placement against the
  // CATALOGUE's `quarters` for the course, and a custom course has no catalogue
  // row — its only quarter is the one the student just picked in the dialog.
  // Everything downstream (EC totals, the workload strip, the submission gate)
  // reads `course.ec`/`assignedQ` the same way it does for a catalogue course,
  // so a custom entry needs no special-casing past this point.
  function onAddCustom(cc,q){
    setPlan(function(pv){return pv.concat([{course:cc,assignedQ:q,displayType:"custom",compulsory:false}]);});
  }
  // One accept path for an AI-suggested course, shared by the panel above
  // Browse and — behind featureFlags.aiInBrowse — the block inside it, so the
  // ai_accepted row is emitted from exactly one place.
  // `source` is the surface the card was on — "browse" behind aiInBrowse,
  // "panel" for the accordion — and pairs with ai_suggested's own `source`, so
  // accept rate can be read per surface without a second event name.
  var acceptSuggestion=useCallback(function(c,source){
    trackEvent("ai_accepted",{code:c.code,from:"planA",source:source||"panel",promptVersion:aiPromptVersion,provenance:aiProvenance[c.code]||"ai",qualityScore:aiQuality[c.code]?.score||null});
    addToPlan(c,"ai_accepted",aiTargetQ[c.code]);
  },[addToPlan,aiPromptVersion,aiProvenance,aiQuality,aiTargetQ]);
  // The matching accept path for a suggested REMOVAL. A plain declaration, not
  // a useCallback: it closes over tryRemove, which is itself a plain
  // declaration, so wrapping it would only hide a dependency that genuinely
  // changes every render. Lives here so ai_removal_accepted has exactly one
  // emit site and carries the same `source` as ai_accepted — the two consumers
  // used to each emit their own copy, one of them without it.
  // A swap is accepted through this same path (removeEntry applies the pair);
  // `swapFor` on the event tells a swap from a plain removal. The add half
  // fires ai_accepted from applyAiSwap once the swap has landed.
  function acceptRemoval(entry,source){
    var partner=pendingSwapPartner(plan,entry.course.code);
    trackEvent("ai_removal_accepted",{code:entry.course.code,from:"planA",source:source||"panel",...(partner?{swapFor:partner.code}:{})});
    tryRemove(entry,"ai_removal_accepted",source||"panel");
  }

  return {aiUndoAvailable,undoLastAiChange,clearAiUndo,addToPlan,addManyToPlan,previewAddEntry,tryRemove,confirmYes,applyAiMove,chQ,addToPlanB,removePlanBEntry,chQPlanB,onAddCustom,acceptSuggestion,acceptRemoval,toggleThesisSplit,confirmRestructure,restructureAnnouncement,restructureSeed,setRestructureSeed};
}
