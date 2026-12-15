// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Step 5 (master's-module "Columns" page, SPO Appendix-1; config-gated by
// _moduleColumnsPage). Pure JSX moved out of src/App.jsx (2026-09-24 cleanup,
// B7). The derived _col* values stay in App and arrive as props.
import { useCallback, useRef } from "react";
import { bd, hd, P, T } from "../../lib/theme.js";
import {t} from "../../lib/i18n.js";
import {_isCorporate, _isTUM, _bilingualDe} from "../../lib/tenantFlags.js";
import {moduleColumnEcTotal} from "../../lib/validation.js";
import {LangToggle} from "../ChromeBar.jsx";
import {GuideButton} from "../GuideButton.jsx";
import {Logo} from "../Logo.jsx";
import {Pill} from "../ui/Pill.jsx";
import {Btn} from "../ui/Btn.jsx";
import {PlanChecklist} from "../PlanChecklist.jsx";

export function ModuleColumnsStep({navStep,tenantName,_logoName,_isExplicitTenant,_hasGuide,openGuide,guideEl,_stepFlow,_mist,colSugLoading,colSugError,colSug,_columns,_colPlanA,n,_activeColKey,setSelectedColumn,_colCourses,planA,tryRemove,addToPlan,_colValidation,_colContinueDisabled,_colReason}){
  var colsRef=useRef(null);
  // A "Plan requirements" row opens its column. Below 820px (the stacked
  // layout in columns-layout.css) the checklist sits under the whole course
  // list, so the change would happen off-screen: bring the column strip (and
  // the list right below it) into view, with the opened chip visible inside
  // the horizontally scrolling strip.
  var selectColumnFromChecklist=useCallback(function(key){
    setSelectedColumn(key);
    var strip=colsRef.current;
    if(!strip||typeof strip.scrollIntoView!=="function"||typeof window.matchMedia!=="function")return;
    if(!window.matchMedia("(max-width: 820px)").matches)return;
    var behavior=window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth";
    // Chip first: its block:"nearest" also nudges the page, which the strip
    // call below then overrides with the page position we actually want.
    var chip=Array.from(strip.children).find(function(el){return el.dataset.colKey===key;});
    if(chip)chip.scrollIntoView({behavior:behavior,inline:"nearest",block:"nearest"});
    strip.scrollIntoView({behavior:behavior,block:"start"});
  },[setSelectedColumn]);
  return(
    <main id="main" style={{minHeight:"100vh",background:P.bg}}>
      <div className="wizard-header" style={{background:_isCorporate?(_isTUM?P.chrome:P.cyan):T.chromeBg,borderBottom:_isCorporate?"none":"1px solid "+P.border,padding:"0 24px",height:56,display:"flex",alignItems:"center",gap:16}}>
        <button type="button" onClick={function(){navStep(0);}} aria-label={t("Go to home")} style={{background:"none",border:"none",cursor:"pointer",display:"flex",alignItems:"center",gap:6,color:_isCorporate?"rgba(255,255,255,.85)":P.text2,fontSize:13,fontFamily:bd,fontWeight:600,padding:0}}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8L10 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>{t("Home")}</button>
        <div style={{width:1,height:24,background:_isCorporate?"rgba(255,255,255,.25)":P.border}}/><button type="button" onClick={function(){navStep(0);}} aria-label={t("Go to home page")} style={{background:"none",border:"none",cursor:"pointer",padding:0,display:"flex",alignItems:"center"}}><Logo name={_logoName||(_isExplicitTenant?tenantName:"")} dark={_isCorporate}/></button>
        <span className="hide-mobile" style={{fontSize:11,fontWeight:700,color:_isCorporate?"rgba(255,255,255,.55)":P.text3,fontFamily:bd,letterSpacing:1.2,textTransform:"uppercase"}}>{t("Study Planner")}</span>
        {_bilingualDe&&<LangToggle/>}
        {/* _hasGuide-gated like the landing and planner entry points: the guide
            is hand-written per curriculum (SPO 2024 / seven columns for TUM,
            quarters and PPD for TU Delft), while _moduleColumnsPage gates on a
            feature flag any tenant can switch on — so a third tenant turning
            that flag on must not inherit someone else's prose. */}
        {_hasGuide&&<GuideButton onClick={function(){openGuide("columns_header");}} dark={_isCorporate} style={_bilingualDe?undefined:{marginLeft:"auto"}}/>}
      </div>
      {guideEl}
      <div style={{maxWidth:1120,margin:"0 auto",padding:"36px 24px 96px"}}>
        <p style={{fontSize:12,fontWeight:700,color:P.cyanDk,fontFamily:bd,letterSpacing:1.5,textTransform:"uppercase",marginBottom:8}}>{t("Step {n} of {total}",{n:_stepFlow.indexOf("columns")+1,total:_stepFlow.length})}</p>
        <h2 style={{fontSize:28,fontWeight:700,color:P.navy,marginBottom:8,fontFamily:hd}}>{t("Select your Master's Modules")}</h2>
        <p style={{color:P.text2,fontSize:14,marginBottom:colSugLoading?16:28,fontFamily:bd}}>{t("Pick your elective master's modules for each column. Nothing is final: you can move, add and remove modules on the planner afterwards.")}</p>
        {colSugLoading&&(
          <div role="status" aria-live="polite" className="mc-ai-banner" style={{display:"flex",alignItems:"center",gap:12,background:P.cyanLt,border:_mist?"none":"1px solid "+P.cyanMd,borderRadius:_mist?T.rCard:T.rMd,padding:"14px 18px",marginBottom:28}}>
            <span className="mc-ai-banner-dot" aria-hidden="true" style={{width:8,height:8,borderRadius:"50%",background:P.cyanDk,flexShrink:0}}/>
            <p style={{margin:0,fontSize:13,fontWeight:600,color:P.cyanDk,fontFamily:bd,lineHeight:1.4}}>{t("AI Coach is reviewing your profile. Please allow about five seconds for its module recommendations to appear.")}</p>
          </div>
        )}
        {/* W3-5/M6 (F5.2) — previously a silent catch-and-clear: the column
            tags would just never appear, indistinguishable from "the AI had
            nothing to suggest." Now visible, dismissible via the next attempt. */}
        {!colSugLoading&&colSugError&&(
          <div role="alert" style={{display:"flex",alignItems:"center",gap:12,background:P.redLt,border:_mist?"none":"1px solid "+P.redBd,borderRadius:_mist?T.rCard:T.rMd,padding:"12px 18px",marginBottom:28}}>
            <p style={{margin:0,fontSize:13,fontWeight:600,color:P.red,fontFamily:bd,lineHeight:1.4}}>{t(colSugError)}</p>
          </div>
        )}
        <div className="mc-layout">
          {/* onScroll flips data-scroll-end so the mobile right-edge fade
              (tum-theme.css) switches off once there is nothing more to
              reveal — otherwise the last column stays dimmed for no reason. */}
          <div className="mc-cols" ref={colsRef} onScroll={function(e){var el=e.currentTarget;el.dataset.scrollEnd=el.scrollLeft+el.clientWidth>=el.scrollWidth-2?"true":"false";}}>
            {_columns.map(function(col){
              var ec=moduleColumnEcTotal(_colPlanA,col.key,_columns,[],n);
              var sel=col.key===_activeColKey;
              var bound=col.max!=null?(col.min?col.min+"–"+col.max:"≤"+col.max):(col.min+"+");
              // Cool mist drops the 1.5px outline for a white card on the mist
              // page, and spends the freed channel on the EC readout: green
              // once the column minimum is met, warn while it is short, red
              // past its max (canvas board "Select your Master's Modules").
              var colOver=col.max!=null&&ec>col.max,colMet=col.min?ec>=col.min:ec>0;
              var colEcInk=sel?"rgba(255,255,255,.85)":colOver?P.red:colMet?P.green:P.warn;
              return(
                <button type="button" key={col.key} data-col-key={col.key} onClick={function(){setSelectedColumn(col.key);}} style={{background:sel?P.navy:P.card,color:sel?"#fff":P.ink,border:_mist?"1px solid transparent":"1.5px solid "+(sel?P.navy:P.border),borderRadius:_mist?T.rCard:T.rMd,boxShadow:_mist&&!sel?T.shadowCard:undefined,padding:"14px 16px",cursor:"pointer",textAlign:"left",fontFamily:hd}}>
                  <div style={{fontSize:11,fontWeight:700,marginBottom:2,opacity:0.7,fontFamily:bd,letterSpacing:1,textTransform:"uppercase"}}>{t("Column {n}",{n:col.n})}</div>
                  <div style={{fontSize:14,fontWeight:700,marginBottom:4}}>{col.label}</div>
                  <div className="tum-num" style={{fontSize:12,fontWeight:600,fontFamily:bd,color:_mist?colEcInk:undefined,opacity:_mist?1:0.8}}>{t("{ec} / {bound} EC",{ec:ec.toFixed(1),bound:bound})}</div>
                </button>
              );
            })}
          </div>
          <div className="mc-courses">
            {_colCourses.length===0&&<p style={{fontFamily:bd,color:P.text2,fontSize:13}}>{t("No courses available for this column.")}</p>}
            {_colCourses.map(function(c){
              var inColPlan=!!planA.find(function(p){return p.course.code===c.code;});
              return(
                <button type="button" key={c.code} onClick={function(){
                  var entry;
                  if(inColPlan){entry=planA.find(function(p){return p.course.code===c.code;});if(entry)tryRemove(entry);}
                  else{addToPlan(c,"module-column",undefined,{balance:true});}
                }} style={{display:"flex",alignItems:"center",gap:12,width:"100%",background:inColPlan?P.cyanLt:P.card,border:_mist?"1px solid transparent":"1.5px solid "+(inColPlan?P.cyan:P.border),borderRadius:_mist?T.rCard:T.rMd,boxShadow:_mist?(inColPlan?"inset 0 0 0 1.5px "+P.cyan:T.shadowCard):undefined,padding:"12px 16px",marginBottom:8,cursor:"pointer",textAlign:"left",fontFamily:bd}}>
                  <span aria-hidden="true" style={{width:18,height:18,flexShrink:0,borderRadius:T.rSm,border:"1.5px solid "+(inColPlan?P.cyan:P.border),background:inColPlan?P.cyan:"transparent",display:"flex",alignItems:"center",justifyContent:"center",color:"#fff",fontSize:12,fontWeight:700}}>{inColPlan?"✓":""}</span>
                  <span style={{flex:1,minWidth:0,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                    <span style={{display:"block",fontSize:13,fontWeight:700,color:P.ink}}>{c.code} · {c.name}</span>
                    {colSug[c.code]!=null&&<span title={colSug[c.code]}><Pill bg={P.purple}>{t("Suggested by AI Coach")}</Pill></span>}
                  </span>
                  <span style={{fontSize:12,fontWeight:700,color:P.text2,flexShrink:0}}>{t("{ec} EC",{ec:c.ec})}</span>
                </button>
              );
            })}
          </div>
          <div className="mc-sidebar">
            <div className="mc-sidebar-checklist">
              {colSugLoading&&<p style={{fontFamily:bd,color:P.text2,fontSize:12,fontWeight:600,marginBottom:10}}>{t("AI coach thinking…")}</p>}
              <PlanChecklist liveValidation={_colValidation} columnsOnly loading={false} onFixConflicts={undefined} onSelectColumn={selectColumnFromChecklist} selectedColumnKey={_activeColKey} vertical/>
            </div>
            <div className="mc-sidebar-actions" style={{display:"flex",flexDirection:"column",gap:10,marginTop:16,background:P.bg}}>
              <Btn ghost onClick={function(){navStep(2);}} style={{borderRadius:T.rMd,width:"100%",justifyContent:"center"}}>
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M9 3L5 7L9 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                {t("Back")}
              </Btn>
              <Btn primary disabled={_colContinueDisabled} onClick={function(){if(!_colContinueDisabled){navStep(3);}}} style={{borderRadius:T.rMd,width:"100%",justifyContent:"center",opacity:_colContinueDisabled?0.5:1,cursor:_colContinueDisabled?"not-allowed":"pointer"}}>{t("Continue")}</Btn>
              {_colContinueDisabled&&_colReason&&<span style={{fontSize:12,color:P.red,fontFamily:bd,fontWeight:600,textAlign:"center"}}>{_colReason}</span>}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
