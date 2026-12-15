// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Unified Plan-B overlay (Build | Compare tabs + the choose-your-plan strip).
// Pure JSX moved out of src/App.jsx (2026-09-24 cleanup, B7); App still owns
// every piece of state and the configureOpen gate around it.
import {t} from "../lib/i18n.js";
import {P, Z, T, hd, bd} from "../lib/theme.js";
import {IntakeBadge} from "./IntakeBadge.jsx";
import {PlanBSetup} from "./PlanBSetup.jsx";
import {ConfirmDialog} from "./ConfirmDialog.jsx";
import {_isTUM, _isTUDelft, _termWord, qLabel} from "../lib/tenantFlags.js";
import {SemesterGrid} from "./SemesterGrid.jsx";
import {quartersForYear} from "../lib/planHelpers.js";
import {trackEvent} from "../lib/track.js";
import {BrowseElectives} from "./BrowseElectives.jsx";
import {AI_MONTHLY_CAP} from "../hooks/usePlanAI.js";
import {BrowseCard} from "./cards/BrowseCard.jsx";
import {AiQualityText} from "./ai/AiQualityText.jsx";
import {PlanChecklist} from "./PlanChecklist.jsx";
import {ppdEcTotal} from "../lib/validation.js";
import {withSpanOverrides} from "../lib/planStructure.js";
import {ComparePlans} from "./ComparePlans.jsx";
import {swapLabel, swapPartnerCodes, swapPartnerFor} from "../lib/applySuggestions.js";

export function PlanBOverlay({planB,planBTab,setPlanBTab,comparedRef,configureCloseRef,setConfigureOpen,setAiSug,setAiR,setAiError,setTrackB,setProfileB,intakeEnabled,studentIntake,planA,totECA,trackName,profileName,effectiveTrackB,effectiveProfileB,setPlanB,mkPlan,askAI,totECB,setDeleteBConfirm,deleteBConfirm,deletePlanB,TRACKS,n,intakeOffset,yvB,setYvB,loading,aiError,conflictsPlanB,removePlanBEntry,chQPlanB,C,browse,setBrowse,revealBrowse,browseFilterProfile,toggleFilterProfile,addToPlanB,completedCodes,completedCredits,preferenceText,peerCountByCode,aiCallsLeft,clerkUser,aiProgress,aiSug,aiRemoveSug,aiMoveSug,aiR,validationB,fixConflictsB,aiProvenance,aiQuality,aiPromptVersion,aiTargetQ,setAiTargetQ,refinePrompt,setRefinePrompt,applyAiMove,setAiRemoveSug,setAiMoveSug,effectiveSplitCodes,liveValidation,setChoosingPlan}){
  // Removals become swaps — swapPartnerFor is the one rule, shared with the
  // Plan A block (AiSuggestionsBlock.jsx) and usePlanEdits.js.
  var swapPartnerOfB=function(r){return swapPartnerFor(r,planB||[],aiSug);};
  var swapPartnerCodesB=swapPartnerCodes(aiRemoveSug,planB||[],aiSug);
  return(
      <div role="dialog" aria-modal="true" aria-label={t("Plan B")} style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:P.bg,zIndex:Z.overlay,overflowY:"auto",display:"flex",flexDirection:"column"}}>
        {/* sticky header */}
        <div className="cfg-header" style={{background:T.chromeBg,borderBottom:"1px solid "+P.border,padding:"0 20px",height:56,display:"flex",alignItems:"center",justifyContent:"space-between",position:"sticky",top:0,zIndex:Z.sticky,flexShrink:0,boxShadow:T.shadowChrome}}>
          <div style={{display:"flex",alignItems:"center",gap:16}}>
            <div style={{fontSize:15,fontWeight:700,color:P.navy,fontFamily:hd}}>{t("Plan B")}</div>
            {planB&&planB.length>0&&(
              <div role="tablist" aria-label={t("Plan B view")} style={{display:"inline-flex",background:P.bg,borderRadius:T.rMd,border:"1px solid "+P.border,overflow:"hidden"}}>
                <button type="button" role="tab" aria-selected={planBTab==="build"} onClick={function(){setPlanBTab("build");}} style={{padding:"6px 14px",fontSize:12,fontWeight:700,cursor:"pointer",border:"none",fontFamily:bd,background:planBTab==="build"?P.navy:"transparent",color:planBTab==="build"?"#fff":P.text2}}>{t("Build")}</button>
                <button type="button" role="tab" aria-selected={planBTab==="compare"} onClick={function(){comparedRef.current=true;setPlanBTab("compare");}} style={{padding:"6px 14px",fontSize:12,fontWeight:700,cursor:"pointer",border:"none",fontFamily:bd,background:planBTab==="compare"?P.navy:"transparent",color:planBTab==="compare"?"#fff":P.text2}}>{t("Compare")}</button>
              </div>
            )}
          </div>
          <div className="cfg-header-btns" style={{display:"flex",gap:8,alignItems:"center"}}>
            <button type="button" ref={configureCloseRef} onClick={function(){setConfigureOpen(false);setPlanBTab("build");setAiSug([]);setAiR("");setAiError("");if(!planB){setTrackB(null);setProfileB(null);}}} style={{padding:"6px 14px",borderRadius:T.rMd,background:"none",border:"1.5px solid "+P.border,color:P.text2,fontSize:12,fontWeight:700,cursor:"pointer",fontFamily:bd}}>{t("Close")} ×</button>
          </div>
        </div>

        <div style={{maxWidth:1400,margin:"0 auto",padding:"18px 16px",width:"100%",boxSizing:"border-box"}}>
        {/* Same badge as the planner toolbar, minus the Change button: this
            overlay sits above the picker it would open. It used to be a
            read-only note saying "Contact your coordinator to change this",
            which stopped being true when students got to change it themselves,
            and it rendered only for February students — hiding it from exactly
            the people who might have answered wrong. */}
        <div style={{marginBottom:16}}><IntakeBadge enabled={intakeEnabled} intake={studentIntake}/></div>
        {(planBTab==="build"||planB===null)&&(<>
          {/* Plan A compact summary band */}
          <div style={{background:P.navy,borderRadius:T.rMd,padding:"10px 16px",display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:16,flexWrap:"wrap",gap:10}}>
            <div>
              <div style={{fontSize:14,fontWeight:800,color:"#fff",fontFamily:hd}}>{t("Plan A")}</div>
              <div style={{fontSize:11,color:"rgba(255,255,255,.6)",fontFamily:bd,marginTop:1}}>{t("{count} courses · {ec} EC",{count:planA.length,ec:totECA.toFixed(1)})+(trackName?" · "+trackName:"")+(profileName?" · "+profileName:"")}</div>
            </div>
            <div style={{fontSize:24,fontWeight:900,color:P.cyanDk,fontFamily:hd}}>{totECA.toFixed(0)}</div>
          </div>

          {planB===null?(
            <PlanBSetup effectiveTrackB={effectiveTrackB} effectiveProfileB={effectiveProfileB} setTrackB={setTrackB} setProfileB={setProfileB} setPlanB={setPlanB} planA={planA} mkPlan={mkPlan} askAI={askAI} n={n} intakeOffset={intakeOffset}/>
          ):(
            <div className="planner-cols" style={{display:"flex",gap:20,alignItems:"flex-start"}}>
              <div style={{flex:1,minWidth:0}}>
                {/* Plan B header band */}
                <div style={{background:P.planB,borderRadius:T.rMd,padding:"12px 16px",marginBottom:12}}>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:10}}>
                    <div>
                      <div style={{fontSize:14,fontWeight:800,color:"#fff",fontFamily:hd}}>{t("Plan B")}</div>
                      <div style={{fontSize:11,color:"rgba(255,255,255,.6)",fontFamily:bd,marginTop:1}}>{t("{count} courses · {ec} EC",{count:planB.length,ec:totECB.toFixed(1)})}</div>
                    </div>
                    <div style={{display:"flex",alignItems:"center",gap:8}}>
                      <div style={{fontSize:24,fontWeight:900,color:"rgba(255,255,255,.8)",fontFamily:hd}}>{totECB.toFixed(0)}</div>
                      <button type="button" onClick={function(){setDeleteBConfirm(true);}} style={{padding:"4px 10px",borderRadius:T.rSm,background:"rgba(255,255,255,.15)",color:"#fff",border:"1px solid rgba(255,255,255,.3)",fontSize:11,fontWeight:700,cursor:"pointer",fontFamily:bd,minHeight:28}}>{t("Delete B")}</button>
                    </div>
                  </div>
                  {deleteBConfirm&&<ConfirmDialog title={t("Delete Plan B?")} body={t("This will permanently remove Plan B and all its courses. This cannot be undone.")} confirmLabel={t("Yes, delete Plan B")} onCancel={function(){setDeleteBConfirm(false);}} onConfirm={function(){deletePlanB();setDeleteBConfirm(false);}}/>}
                  {!_isTUM&&(
                    <div style={{borderTop:"1px solid rgba(255,255,255,.2)",paddingTop:10}}>
                      <div style={{fontSize:9,fontWeight:700,color:"rgba(255,255,255,.6)",fontFamily:bd,letterSpacing:1,textTransform:"uppercase",marginBottom:6}}>{t("Track")}</div>
                      <div style={{display:"flex",gap:4,flexWrap:"wrap",marginBottom:8}}>
                        {Object.entries(TRACKS).map(function(arr){var k=arr[0],v=arr[1];return(
                          <button type="button" key={k} onClick={function(){setTrackB(k);var keys=Object.keys((TRACKS[k]?.profiles)||{});if(keys.length)setProfileB(keys[0]);}}
                            style={{padding:"3px 9px",borderRadius:T.rSm,background:effectiveTrackB===k?"rgba(255,255,255,.3)":"rgba(255,255,255,.08)",color:"#fff",border:"1px solid rgba(255,255,255,.2)",fontSize:10,fontWeight:700,cursor:"pointer",fontFamily:bd}}>
                            {(v.abbr||v.name||"").split(" ")[0]}
                          </button>
                        );})}
                      </div>
                      {effectiveTrackB&&TRACKS[effectiveTrackB]&&(<>
                        <div style={{fontSize:9,fontWeight:700,color:"rgba(255,255,255,.6)",fontFamily:bd,letterSpacing:1,textTransform:"uppercase",marginBottom:6}}>{t("Profile")}</div>
                        <div style={{display:"flex",gap:4,flexWrap:"wrap",marginBottom:10}}>
                          {Object.entries(TRACKS[effectiveTrackB].profiles).map(function(arr){var k=arr[0],v=arr[1];return(
                            <button type="button" key={k} onClick={function(){setProfileB(k);}}
                              style={{padding:"3px 9px",borderRadius:T.rSm,background:effectiveProfileB===k?"rgba(255,255,255,.3)":"rgba(255,255,255,.08)",color:"#fff",border:"1px solid rgba(255,255,255,.2)",fontSize:10,fontWeight:600,cursor:"pointer",fontFamily:bd}}>
                              {v}
                            </button>
                          );})}
                        </div>
                      </>)}
                    </div>
                  )}
                  <button type="button" onClick={function(){var nextPlan=mkPlan(effectiveTrackB,effectiveProfileB,n,intakeOffset);setPlanB(nextPlan);setAiSug([]);setAiR("");setAiError("");askAI("",true,effectiveTrackB,effectiveProfileB,undefined,undefined,nextPlan);}}
                    style={{marginTop:_isTUM?0:10,padding:"5px 12px",borderRadius:T.rSm,background:"rgba(255,255,255,.15)",color:"#fff",border:"1px solid rgba(255,255,255,.25)",fontSize:10,fontWeight:700,cursor:"pointer",fontFamily:bd,minHeight:28}}>
                    {t("Regenerate Plan B")}
                  </button>
                </div>

                {_isTUM&&(
                  <div role="tablist" aria-label={t("Plan B year")} className="year-tabs" style={{display:"inline-flex",marginBottom:12,background:P.card,borderRadius:T.rMd,border:"1px solid "+P.borderLt,overflow:"hidden",width:"100%",maxWidth:380}}>
                    {[{y:1,l:t("Year 1")},{y:2,l:t("Year 2")}].map(function(item){return(<button type="button" key={item.y} role="tab" aria-selected={yvB===item.y} onClick={function(){setYvB(item.y);}} style={{flex:1,padding:"10px 16px",fontSize:13,fontWeight:700,cursor:"pointer",border:"none",fontFamily:bd,background:yvB===item.y?P.planB:P.card,color:yvB===item.y?"#fff":P.text2}}>{item.l}</button>);})}
                  </div>
                )}

                {planB.length===0&&loading&&<div role="status" aria-live="polite" style={{background:P.card,borderRadius:T.rCard,padding:"32px 16px",textAlign:"center",border:"1px solid "+P.borderLt,marginBottom:12}}><div style={{fontSize:13,color:P.text2,fontFamily:bd}}>{t("Generating Plan B…")}</div></div>}
                {planB.length===0&&!loading&&aiError&&<div style={{background:P.redLt,borderRadius:T.rCard,padding:"16px",border:"1px solid "+P.redBd,marginBottom:12}}><div style={{fontSize:12,color:P.red,fontFamily:bd,marginBottom:10}}>{aiError}</div><button type="button" onClick={function(){askAI("",true,effectiveTrackB,effectiveProfileB);}} style={{padding:"6px 14px",borderRadius:T.rSm,border:"none",background:P.planB,color:"#fff",fontSize:12,fontWeight:700,cursor:"pointer",fontFamily:bd}}>{t("Try again")}</button></div>}

                <SemesterGrid plan={planB} qNums={quartersForYear(_isTUM,yvB)} periodCount={n} offset={intakeOffset} conflicts={conflictsPlanB} onRemove={removePlanBEntry} onChangeQ={chQPlanB} accent={P.planB} catalogue={C} emptyLabel={t("No courses yet")} onBrowseClick={function(){if(!browse)trackEvent("browse_opened",{from:"empty-quarter-B"});revealBrowse();}}/>

                {/* Browse electives for Plan B */}
                <div style={{marginTop:8,marginBottom:10}}>
                  <button type="button" onClick={function(){if(!browse)trackEvent("browse_opened",{from:"panel"});setBrowse(!browse);}} style={{padding:"7px 16px",borderRadius:T.rMd,background:browse?P.planB:P.planBLt,color:browse?"#fff":P.planB,border:"1.5px solid "+P.planBBd,fontSize:12,fontWeight:700,cursor:"pointer",fontFamily:bd,minHeight:36}}>{browse?t("Close Electives"):t("Browse Electives")}</button>
                </div>
                {browse&&(<div id="browse-panel-b"><BrowseElectives courses={C} plan={planB} filterProfile={browseFilterProfile} onFilterProfileToggle={toggleFilterProfile} track={effectiveTrackB} profile={effectiveProfileB} _isTUDelft={_isTUDelft} _isTUM={_isTUM} onAdd={addToPlanB} planLabel={t("Plan B")} panel="b" passedCodes={completedCodes} completedCredits={completedCredits} periodCount={n} offset={intakeOffset} preferenceText={preferenceText} peerCounts={peerCountByCode}/></div>)}

                {/* AI section for Plan B */}
                <div style={{background:P.cyanLt,borderRadius:T.rCard,padding:14,border:"1px solid "+P.cyanMd,marginBottom:10}}>
                  <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8,flexWrap:"wrap"}}>
                    <div style={{width:22,height:22,borderRadius:T.rSm,background:P.cyan,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}><svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1l2 5h5l-4 3 1.5 5L8 11l-4.5 3L5 9 1 6h5z" fill="white"/></svg></div>
                    <span style={{fontSize:13,fontWeight:700,color:P.navy,fontFamily:hd}}>{t("AI for Plan B")}</span>
                    {aiCallsLeft!==null&&clerkUser&&<span style={{marginLeft:"auto",fontSize:10,fontWeight:600,fontFamily:bd,color:aiCallsLeft<=2?P.warn:P.text3,background:aiCallsLeft<=2?P.warnLt:P.bg,border:"1px solid "+(aiCallsLeft<=2?P.warnBd:P.borderLt),borderRadius:T.rSm,padding:"2px 8px",whiteSpace:"nowrap"}}>{t("{left} of {cap} left",{left:aiCallsLeft,cap:AI_MONTHLY_CAP})}</span>}
                  </div>
                  {loading&&<div role="status" aria-live="polite" style={{fontSize:12,color:P.text2,fontFamily:bd,padding:"8px 0"}}>{aiProgress||t("Thinking…")}</div>}
                  {aiError&&<div role="alert" style={{background:P.redLt,border:"1px solid "+P.redBd,borderRadius:T.rSm,padding:"8px 12px",fontSize:12,color:P.red,fontFamily:bd,marginBottom:8}}>{aiError}</div>}
                  {!loading&&!aiSug.length&&!aiRemoveSug.length&&!aiMoveSug.length&&!aiR&&!aiError&&planB.length>0&&(
                    <div style={{marginBottom:8,display:"flex",gap:8,flexWrap:"wrap"}}>
                      <button type="button" onClick={function(){askAI("",true,effectiveTrackB,effectiveProfileB);}} style={{padding:"7px 16px",borderRadius:T.rSm,border:"none",background:P.cyan,color:"#fff",fontSize:12,fontWeight:700,cursor:"pointer",fontFamily:bd}}>{t("Ask AI for suggestions")}</button>
                      {validationB&&(validationB.findings||[]).some(function(f){return f.blocking;})&&<button type="button" onClick={fixConflictsB} disabled={loading} style={{padding:"7px 16px",borderRadius:T.rSm,border:"none",background:P.navy,color:"#fff",fontSize:12,fontWeight:700,cursor:loading?"not-allowed":"pointer",fontFamily:bd,opacity:loading?0.5:1}}>{t("Fix Plan B issues")}</button>}
                    </div>
                  )}
                  {aiR&&<p style={{fontSize:12,color:P.text,lineHeight:1.7,margin:"0 0 10px",fontFamily:bd,background:P.card,padding:"10px 12px",borderRadius:T.rMd,border:"1px solid "+P.borderLt}}>{aiR}</p>}
                  {aiSug.map(function(c){if(swapPartnerCodesB.has(c.code))return null;var isAuto=aiProvenance[c.code]==="auto";var quality=aiQuality[c.code];return(<div key={c.code} style={{marginBottom:5}}><BrowseCard course={c} onAdd={function(cc){trackEvent("ai_accepted",{code:cc.code,from:"planB",promptVersion:aiPromptVersion,provenance:aiProvenance[cc.code]||"ai",qualityScore:aiQuality[cc.code]?.score||null});addToPlanB(cc,"ai_accepted",aiTargetQ[cc.code]);}} inPlan={!!(planB||[]).find(function(p){return p.course.code===c.code;})} catalogue={C} targetQ={aiTargetQ[c.code]} onPickQ={function(q){setAiTargetQ(function(pv){return{...pv,[c.code]:q};});}}/>{(isAuto||quality)&&<div style={{display:"flex",gap:8,alignItems:"center",padding:"0 10px 6px",marginTop:-4}}>{isAuto&&<span style={{fontSize:10,fontWeight:700,fontFamily:bd,color:P.text3,background:P.bg,border:"1px solid "+P.borderLt,borderRadius:T.rSm,padding:"1px 7px",whiteSpace:"nowrap"}}>{t("Auto-added to meet requirements")}</span>}<AiQualityText quality={quality}/></div>}</div>);})}
                  {aiRemoveSug.length>0&&(<div style={{marginTop:aiSug.length>0?8:0,marginBottom:8}}>
                    {/* A swap is a trade, not an overload fix: neutral header when one is present. */}
                    {swapPartnerCodesB.size>0
                      ?<div style={{fontSize:10,fontWeight:700,color:P.text2,fontFamily:bd,marginBottom:5,textTransform:"uppercase",letterSpacing:0.5}}>{t("Suggested changes")}</div>
                      :<div style={{fontSize:10,fontWeight:700,color:P.red,fontFamily:bd,marginBottom:5,textTransform:"uppercase",letterSpacing:0.5}}>{t("Suggested removals: overloaded")}</div>}
                  {aiRemoveSug.map(function(r){var entry=(planB||[]).find(function(p){return p.course.code===r.code;});if(!entry)return null;var partner=swapPartnerOfB(r);if(partner)return(<div key={r.code} data-testid={"ai-swap-b-"+r.code} style={{display:"flex",alignItems:"center",gap:8,justifyContent:"space-between",background:P.card,border:"1px solid "+P.cyanMd,borderRadius:T.rSm,padding:"7px 10px",marginBottom:5}}><div style={{minWidth:0}}><div style={{fontSize:12,fontWeight:700,color:P.ink,fontFamily:bd,overflowWrap:"anywhere"}}>{swapLabel(entry.course,partner,aiTargetQ[partner.code]?qLabel(aiTargetQ[partner.code]):null)}</div>{r.reason&&<div style={{fontSize:10,color:P.text2,fontFamily:bd,marginTop:1}}>{r.reason}</div>}</div><button type="button" onClick={function(){trackEvent("ai_removal_accepted",{code:r.code,from:"planB",swapFor:partner.code});removePlanBEntry(entry,"ai_removal_accepted");}} style={{flexShrink:0,padding:"5px 10px",borderRadius:T.rSm,border:"1px solid "+P.cyanMd,background:P.card,color:P.cyanDk,fontSize:10,fontWeight:700,cursor:"pointer",fontFamily:bd}}>{t("Swap")}</button></div>);return(<div key={r.code} style={{display:"flex",alignItems:"center",gap:8,justifyContent:"space-between",background:P.redLt,border:"1px solid "+P.redBd,borderRadius:T.rSm,padding:"7px 10px",marginBottom:5}}><div><div style={{fontSize:12,fontWeight:700,color:P.ink,fontFamily:bd}}>{entry.course.code+" · "+entry.course.name}</div>{r.reason&&<div style={{fontSize:10,color:P.text2,fontFamily:bd,marginTop:1}}>{r.reason}</div>}</div><button type="button" onClick={function(){trackEvent("ai_removal_accepted",{code:r.code,from:"planB"});removePlanBEntry(entry,"ai_removal_accepted");}} style={{flexShrink:0,padding:"5px 10px",borderRadius:T.rSm,border:"none",background:P.red,color:"#fff",fontSize:10,fontWeight:700,cursor:"pointer",fontFamily:bd}}>{t("Remove")}</button></div>);})}
                  </div>)}
                  <div style={{marginTop:10,background:P.card,borderRadius:T.rMd,padding:"10px 12px",border:"1px solid "+P.borderLt}}>
                    <div style={{fontSize:11,fontWeight:700,color:P.ink,fontFamily:bd,marginBottom:5}}>{t("New request")}</div>
                    <div style={{display:"flex",gap:6}}><input value={refinePrompt} onChange={function(e){setRefinePrompt(e.target.value);}} onKeyDown={function(e){if(e.key==="Enter"&&!loading)askAI(refinePrompt,true,effectiveTrackB,effectiveProfileB);}} placeholder={t("e.g. I want more control-oriented courses…")} style={{flex:1,fontSize:12,padding:"7px 10px",borderRadius:T.rSm,border:"1.5px solid "+P.border,fontFamily:bd,color:P.text}}/><button type="button" onClick={function(){askAI(refinePrompt,true,effectiveTrackB,effectiveProfileB);}} disabled={loading} style={{padding:"0 14px",borderRadius:T.rSm,border:"none",background:P.cyan,color:"#fff",fontSize:12,fontWeight:700,cursor:loading?"not-allowed":"pointer",fontFamily:bd,opacity:loading?0.5:1}}>{t("Ask")}</button></div>
                  </div>
        {aiMoveSug.length>0&&(<div style={{marginTop:aiSug.length>0||aiRemoveSug.length>0?8:0}}>
          <div style={{fontSize:11,fontWeight:700,color:P.cyanDk,fontFamily:bd,marginBottom:6,textTransform:"uppercase",letterSpacing:0.5}}>{t("Suggested moves: keep the course, change the {term}",{term:_termWord})}</div>
          {aiMoveSug.map(function(m){var entry=(planB||[]).find(function(p){return p.course.code===m.code;});if(!entry)return null;return(<div key={m.code} style={{display:"flex",alignItems:"center",gap:10,justifyContent:"space-between",background:P.cyanLt,border:"1px solid "+P.cyanMd,borderRadius:T.rMd,padding:"8px 12px",marginBottom:6}}><div><div style={{fontSize:13,fontWeight:700,color:P.ink,fontFamily:bd}}>{entry.course.code+" · "+entry.course.name}</div><div style={{fontSize:11,color:P.text2,fontFamily:bd,marginTop:2}}>{qLabel(m.from)+" → "+qLabel(m.to)+(m.reason?" · "+m.reason:"")}</div></div><button type="button" onClick={function(){applyAiMove(m.code,m.to,"B");}} style={{flexShrink:0,padding:"6px 12px",borderRadius:T.rSm,border:"none",background:P.cyanDk,color:"#fff",fontSize:11,fontWeight:700,cursor:"pointer",fontFamily:bd}}>{t("Move")}</button></div>);})}
        </div>)}
                  {(aiSug.length>0||aiRemoveSug.length>0||aiMoveSug.length>0||aiR)&&<div style={{marginTop:8,display:"flex",gap:8,flexWrap:"wrap"}}><button type="button" onClick={function(){setAiSug([]);setAiRemoveSug([]);setAiMoveSug([]);setAiR("");askAI("",true,effectiveTrackB,effectiveProfileB);}} disabled={loading} style={{padding:"6px 14px",borderRadius:T.rSm,border:"none",background:P.navy,color:"#fff",fontSize:11,fontWeight:700,cursor:loading?"not-allowed":"pointer",fontFamily:bd,opacity:loading?0.5:1}}>{t("Regenerate")}</button>{validationB&&(validationB.findings||[]).some(function(f){return f.blocking;})&&<button type="button" onClick={fixConflictsB} disabled={loading} style={{padding:"6px 14px",borderRadius:T.rSm,border:"none",background:P.warn,color:"#fff",fontSize:11,fontWeight:700,cursor:loading?"not-allowed":"pointer",fontFamily:bd,opacity:loading?0.5:1}}>{t("Fix Plan B issues")}</button>}</div>}
                </div>
              </div>
              <aside className="validation-sidebar" style={{width:300,flexShrink:0,position:"sticky",top:76}}>
                <PlanChecklist liveValidation={validationB} loading={loading} onFixConflicts={fixConflictsB} ppdEc={_isTUDelft?ppdEcTotal(withSpanOverrides(planB,effectiveSplitCodes),[],n):null} vertical/>
              </aside>
            </div>
          )}
        </>)}

        {planBTab==="compare"&&planB&&planB.length>0&&(
          <ComparePlans embedded planA={planA} planB={planB} totECA={totECA} totECB={totECB} trackName={trackName} profileName={profileName} catalogue={C} liveValidation={liveValidation} validationB={validationB}/>
        )}
        </div>

        {/* ── Choose your plan strip — shared by Build and Compare tabs ────── */}
        {planB&&planB.length>0&&(
          <div style={{borderTop:"2px solid "+P.border,background:P.card,padding:"18px 24px",display:"flex",alignItems:"center",justifyContent:"center",gap:20,flexWrap:"wrap",flexShrink:0}}>
            <span style={{fontSize:13,fontWeight:700,color:P.text3,fontFamily:bd}}>{t("Which plan do you want to keep?")}</span>
            <button type="button" onClick={function(){setChoosingPlan("A");}}
              style={{padding:"11px 28px",borderRadius:T.rMd,border:"2px solid "+P.navy,background:P.bg,color:P.navy,fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:bd,minWidth:160}}>
              {t("Choose Plan A")}
            </button>
            <button type="button" onClick={function(){setChoosingPlan("B");}}
              style={{padding:"11px 28px",borderRadius:T.rMd,border:"none",background:P.planB,color:"#fff",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:bd,minWidth:160}}>
              {t("Choose Plan B")}
            </button>
          </div>
        )}
      </div>
  );
}
