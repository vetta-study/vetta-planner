// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// The planner's period grid for Plan A: the multi-semester year view, the
// fixed Year 1 / Year 2 views, and the "Beyond semester 4" block. Pure JSX
// moved out of src/App.jsx (2026-09-24 cleanup, B7); the fragment adds no DOM.
import {P, bd, T, hd} from "../lib/theme.js";
import {t} from "../lib/i18n.js";
import {quartersForYear} from "../lib/planHelpers.js";
import {_isTUM, periodLabelFor, periodSubLabelFor, subLabelForPeriod, qLabel, qN, usesYearTabs} from "../lib/tenantFlags.js";
import {totEcQ} from "../lib/validation.js";
import {effectiveSpan, isStretchedPlan, perPeriodTarget} from "../lib/planStructure.js";
import {quarterBands, ecChipLabel, overCapLabel} from "../lib/quarterBands.js";
import {trackEvent} from "../lib/track.js";
import {PlanCard} from "./cards/PlanCard.jsx";
import {Suspense} from "react";
import {Pill} from "./ui/Pill.jsx";

export function PlannerPeriodGrid({multiSemesterActive,n,baseCount=4,yv,periodsPerYear,displayPlan,expandedEmptyYears,setExpandedEmptyYears,getRulesConfig,pinnedEcByQuarter,_mist,intakeOffset,browse,revealBrowse,conflicts,tryRemove,chQ,C,completedInPlanCodes,focusCode,splitCourseCodes,splittableCourseCodes,toggleThesisSplit,plan,Y2Q1Selector,y2q1,setY2q1,thName}){
  return(<>
      {multiSemesterActive?(
        <div>
          {multiSemesterActive&&n>baseCount&&(
            <div style={{fontSize:11,color:P.text2,fontFamily:bd,fontStyle:"italic",background:P.warnLt,border:"1px solid "+P.warnBd,padding:"8px 12px",marginBottom:12}}>
              {t("Advisory plan. Verify course offerings and study-progress regulations with your program.")}
            </div>
          )}
          {(function(){
            var qs=quartersForYear(usesYearTabs(),yv,periodsPerYear,n);
            var isEmptyYear=yv>1&&qs.every(function(q){
              if(totEcQ(displayPlan,q)>0)return false;
              return !displayPlan.some(function(p){var span=effectiveSpan(p);return span>1&&p.assignedQ<q&&p.assignedQ+span-1>=q;});
            });
            if(isEmptyYear&&!expandedEmptyYears[yv]){
              return(
                <button type="button" onClick={function(){setExpandedEmptyYears(function(pv){return {...pv,[yv]:true};});}} style={{width:"100%",textAlign:"left",background:P.bg,border:"1px dashed "+P.border,borderRadius:T.rSm,padding:"20px 16px",cursor:"pointer",fontFamily:bd,color:P.text2,fontSize:13,fontWeight:600}}>
                  {t("Plan later years")} · {t("Year {n}",{n:yv})} {t("(click to show)")}
                </button>
              );
            }
            // A stretched plan has no per-semester EC target (owner decision
            // 2026-08-22, planStructure.js isStretchedPlan), so the card shows
            // the plain EC sum: no target line, no band colour, no "high
            // workload" nudge. The student is deliberately pacing unevenly.
            var stretched=isStretchedPlan(getRulesConfig(),n);
            // displayPlan (the ONE split-normalized wrap above), never the raw
            // plan: a toggled split only lives in splitCourseCodes until the
            // next restructure stamps spanOverride, so the raw entries would
            // show 30 EC in one card while validation counts 15/15.
            var rows=quarterBands({plan:displayPlan,quarters:qs,rules:getRulesConfig(),n:n,pinnedEcByQuarter:pinnedEcByQuarter,stretched:stretched});
            return(
              <div className={periodsPerYear===2?"grid2":"grid4"} style={{gap:14}}>{rows.map(function(row){
                var q=row.q;
                var ec=row.ec;
                var band=row.band;
                var primary=displayPlan.filter(function(p){return p.assignedQ===q;});
                var cont=displayPlan.filter(function(p){var span=effectiveSpan(p);return span>1&&p.assignedQ<q&&p.assignedQ+span-1>=q;});
                var advisory=q>baseCount;
                var target=perPeriodTarget(getRulesConfig(),n);
                return(<div key={q} className="q-card" style={{background:_mist?T.colBg:P.card,borderRadius:_mist?T.rCol:T.rCard,padding:_mist?10:14,border:_mist?(advisory?"1px solid "+P.warnBd:"none"):"1px solid "+(advisory?P.warnBd:P.border),minHeight:260,display:"flex",flexDirection:"column"}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6,paddingBottom:8,borderBottom:"1px solid "+P.borderLt,flexWrap:"wrap",gap:4}}>
                    <span style={{fontSize:16,fontWeight:800,color:P.navy,fontFamily:bd,letterSpacing:-0.3}}>{periodLabelFor(q,n,intakeOffset,{inYearTab:true})}</span>
                    <span style={{fontSize:11,color:P.text3,fontFamily:bd}}>{periodSubLabelFor(q,n,periodsPerYear,intakeOffset)}</span>
                    <div style={{background:P.bg,border:"1px solid "+(band.warn?P.warnBd:band.ok?"transparent":P.border),borderRadius:T.rSm,padding:"3px 10px"}}>
                      <span className="tum-num" style={{fontSize:12,fontWeight:700,fontFamily:bd,color:band.warn?P.warn:band.ok?P.green:P.text3}}>{ecChipLabel(ec,band)}</span>
                    </div>
                  </div>
                  {!stretched&&<div style={{fontSize:10,color:P.text3,fontFamily:bd,marginBottom:8}}>{t("Target ≈ {ec} EC",{ec:Math.round(target)})}</div>}
                  {advisory&&<div style={{fontSize:9,color:P.text3,fontFamily:bd,fontStyle:"italic",marginBottom:8,padding:"3px 8px",background:P.bg,border:"1px solid "+P.borderLt,display:"inline-block"}}>{t("Advisory: offering not guaranteed")}</div>}
                  {band.overCap&&<div style={{fontSize:10,color:P.redDk,background:P.redLt,borderRadius:T.rSm,padding:"5px 10px",marginBottom:8,fontFamily:bd,fontWeight:600,border:"1px solid "+P.redBd}}>{overCapLabel(band)}</div>}
                  {!band.overCap&&band.heavy&&<div style={{fontSize:10,color:P.ppd,background:P.warnLt,borderRadius:T.rSm,padding:"5px 10px",marginBottom:8,fontFamily:bd,fontWeight:600,border:_mist?"none":"1px solid "+P.warnBd}}>{periodsPerYear===2?t("High workload semester"):t("High workload quarter")}</div>}
                  <div style={{flex:1}}>
                    {primary.length===0&&cont.length===0&&<div style={{textAlign:"center",paddingTop:30}}><p style={{fontSize:11,color:P.text3,fontFamily:bd,margin:"0 0 10px"}}>{t("No courses yet")}</p><button type="button" onClick={function(){if(!browse)trackEvent("browse_opened",{from:"empty-quarter"});revealBrowse();}} style={{background:_mist?"transparent":P.card,border:_mist?"1.5px dashed "+P.border:"1.5px solid "+P.cyanMd,borderRadius:_mist?T.rMd:T.rSm,padding:"7px 14px",cursor:"pointer",fontSize:12,fontWeight:700,color:P.cyanDk,fontFamily:bd}}>{t("+ Browse electives")}</button></div>}
                    {primary.map(function(e){return <PlanCard key={e.course.code} offset={intakeOffset} entry={e} conflicts={conflicts} onRemove={function(){tryRemove(e);}} onChangeQ={function(nq){chQ(e.course.code,nq);}} catalogue={C} completed={completedInPlanCodes.has(e.course.code)} focused={focusCode===e.course.code} periodCount={n} splitCourseCodes={splitCourseCodes} splittableCourseCodes={splittableCourseCodes} onToggleSplit={toggleThesisSplit}/>;})}
                    {cont.map(function(p){return(<div key={p.course.code+"c"} style={{background:P.cyanLt,border:"1.5px dashed "+P.cyanMd,borderRadius:T.rSm,padding:"5px 10px",marginBottom:6,fontSize:10,fontWeight:600,fontFamily:bd,display:"flex",justifyContent:"space-between",color:P.cyanDk}}><span>{"-> "+p.course.code}</span><span className="tum-num">{t("{ec} EC",{ec:(p.course.ec/effectiveSpan(p)).toFixed(1)})}</span></div>);})}
                  </div>
                </div>);
              })}</div>
            );
          })()}
        </div>
      ):(<>
      {yv===1&&(<div>
        <div className={_isTUM?"grid2":"grid4"} style={{marginBottom:16}}>{quarterBands({plan:plan,quarters:(_isTUM?[1,2]:[1,2,3,4]),rules:getRulesConfig(),n:n,pinnedEcByQuarter:pinnedEcByQuarter}).map(function(row){var q=row.q,ec=row.ec,primary=plan.filter(function(p){return p.assignedQ===q;}),cont=plan.filter(function(p){return p.course.span>1&&p.assignedQ<q&&p.assignedQ+p.course.span-1>=q;}),_band=row.band,ok=_band.ok,warn=_band.warn,heavy=_band.heavy,overCap=_band.overCap;return(<div key={q} className="q-card" style={{background:_mist?T.colBg:P.card,borderRadius:_mist?T.rCol:T.rCard,padding:_mist?10:14,border:_mist?"none":"1px solid "+P.border,minHeight:260,display:"flex",flexDirection:"column"}}><div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10,paddingBottom:8,padding:_mist?"2px 4px 8px":undefined,borderBottom:_mist?"none":"1px solid "+P.borderLt}}><span style={{fontSize:16,fontWeight:800,color:P.navy,fontFamily:bd,letterSpacing:-0.3}}>{qLabel(q)}</span><span style={{fontSize:11,color:P.text3,fontFamily:bd}}>{subLabelForPeriod(q,n,periodsPerYear,intakeOffset)}</span><div style={{background:_mist?P.card:P.bg,border:_mist?"none":"1px solid "+(warn?P.warnBd:ok?"transparent":P.border),borderRadius:_mist?T.rPill:T.rSm,padding:"3px 10px"}}><span className="tum-num" style={{fontSize:12,fontWeight:700,fontFamily:bd,color:warn?P.warn:ok?P.green:P.text3}}>{ecChipLabel(ec,_band)}</span></div></div>{overCap&&<div style={{fontSize:10,color:P.redDk,background:P.redLt,borderRadius:T.rSm,padding:"5px 10px",marginBottom:8,fontFamily:bd,fontWeight:600,border:"1px solid "+P.redBd}}>{overCapLabel(_band)}</div>}{!overCap&&heavy&&<div style={{fontSize:10,color:P.ppd,background:P.warnLt,borderRadius:T.rSm,padding:"5px 10px",marginBottom:8,fontFamily:bd,fontWeight:600,border:_mist?"none":"1px solid "+P.warnBd}}>{_isTUM?t("High workload semester"):t("High workload quarter")}</div>}<div style={{flex:1}}>{primary.length===0&&cont.length===0&&<div style={{textAlign:"center",paddingTop:30}}><p style={{fontSize:11,color:P.text3,fontFamily:bd,margin:"0 0 10px"}}>{t("No courses yet")}</p><button type="button" onClick={function(){if(!browse)trackEvent("browse_opened",{from:"empty-quarter"});revealBrowse();}} style={{background:_mist?"transparent":P.card,border:_mist?"1.5px dashed "+P.border:"1.5px solid "+P.cyanMd,borderRadius:_mist?T.rMd:T.rSm,padding:"7px 14px",cursor:"pointer",fontSize:12,fontWeight:700,color:P.cyanDk,fontFamily:bd}}>{t("+ Browse electives")}</button></div>}{primary.map(function(e){return <PlanCard key={e.course.code} offset={intakeOffset} entry={e} conflicts={conflicts} onRemove={function(){tryRemove(e);}} onChangeQ={function(nq){chQ(e.course.code,nq);}} catalogue={C} completed={completedInPlanCodes.has(e.course.code)} focused={focusCode===e.course.code}/>;})}{cont.map(function(p){return(<div key={p.course.code+"c"} style={{background:P.cyanLt,border:"1.5px dashed "+P.cyanMd,borderRadius:T.rSm,padding:"5px 10px",marginBottom:6,fontSize:10,fontWeight:600,fontFamily:bd,display:"flex",justifyContent:"space-between",color:P.cyanDk}}><span>{"-> "+p.course.code}</span><span className="tum-num">{t("{ec} EC",{ec:(p.course.ec/p.course.span).toFixed(1)})}</span></div>);})}</div></div>);})}</div>

      </div>)}

      {yv===2&&(<div>
          {_isTUM?(
            <div className="grid2" style={{gap:14}}>
              {quarterBands({plan:plan,quarters:[3,4],rules:getRulesConfig(),n:n,pinnedEcByQuarter:pinnedEcByQuarter}).map(function(row){
                var q=row.q;
                var ec=row.ec;
                var primary=plan.filter(function(p){return p.assignedQ===q;});
                var cont=plan.filter(function(p){return p.course.span>1&&p.assignedQ<q&&p.assignedQ+p.course.span-1>=q;});
                var ok=row.band.ok,warn=row.band.warn,heavy=row.band.heavy;
                return(<div key={q} className="q-card" style={{background:_mist?T.colBg:P.card,borderRadius:_mist?T.rCol:T.rCard,padding:_mist?10:14,border:_mist?"none":"1px solid "+P.border,minHeight:260,display:"flex",flexDirection:"column"}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10,paddingBottom:8,padding:_mist?"2px 4px 8px":undefined,borderBottom:_mist?"none":"1px solid "+P.borderLt}}>
                    <span style={{fontSize:16,fontWeight:800,color:P.navy,fontFamily:bd,letterSpacing:-0.3}}>{t("Sem {n}",{n:q})}</span>
                    <span style={{fontSize:11,color:P.text3,fontFamily:bd}}>{q===3?t("WS Year 2"):t("SS Year 2")}</span>
                    <div style={{background:_mist?P.card:P.bg,border:_mist?"none":"1px solid "+(warn?P.warnBd:ok?"transparent":P.border),borderRadius:_mist?T.rPill:T.rSm,padding:"3px 10px"}}>
                      <span className="tum-num" style={{fontSize:12,fontWeight:700,fontFamily:bd,color:warn?P.warn:ok?P.green:P.text3}}>{ecChipLabel(ec,row.band)}</span>
                    </div>
                  </div>
                  {heavy&&<div style={{fontSize:10,color:P.ppd,background:P.warnLt,borderRadius:T.rSm,padding:"5px 10px",marginBottom:8,fontFamily:bd,fontWeight:600,border:_mist?"none":"1px solid "+P.warnBd}}>{t("High workload semester")}</div>}
                  <div style={{flex:1}}>
                    {primary.length===0&&cont.length===0&&<div style={{textAlign:"center",paddingTop:30}}><p style={{fontSize:11,color:P.text3,fontFamily:bd,margin:"0 0 10px"}}>{t("No courses yet")}</p><button type="button" onClick={function(){if(!browse)trackEvent("browse_opened",{from:"empty-quarter"});revealBrowse();}} style={{background:_mist?"transparent":P.card,border:_mist?"1.5px dashed "+P.border:"1.5px solid "+P.cyanMd,borderRadius:_mist?T.rMd:T.rSm,padding:"7px 14px",cursor:"pointer",fontSize:12,fontWeight:700,color:P.cyanDk,fontFamily:bd}}>{t("+ Browse electives")}</button></div>}
                    {primary.map(function(e){return <PlanCard key={e.course.code} offset={intakeOffset} entry={e} conflicts={conflicts} onRemove={function(){tryRemove(e);}} onChangeQ={function(nq){chQ(e.course.code,nq);}} accent={undefined} catalogue={C} completed={completedInPlanCodes.has(e.course.code)} focused={focusCode===e.course.code}/>;})}
                    {cont.map(function(p){return(<div key={p.course.code+"c"} style={{background:P.cyanLt,border:"1.5px dashed "+P.cyanMd,borderRadius:T.rSm,padding:"5px 10px",marginBottom:6,fontSize:10,fontWeight:600,fontFamily:bd,display:"flex",justifyContent:"space-between",color:P.cyanDk}}><span>{"-> "+p.course.code}</span><span className="tum-num">{t("{ec} EC",{ec:(p.course.ec/p.course.span).toFixed(1)})}</span></div>);})}
                  </div>
                </div>);
              })}
            </div>
          ):(
            <div className="grid4" style={{gap:14}}>
              <Suspense fallback={<div style={{background:_mist?T.colBg:P.card,borderRadius:_mist?T.rCol:T.rCard,padding:_mist?10:14,border:_mist?"none":"1px solid "+P.border,minHeight:260}}/>}><Y2Q1Selector selected={y2q1} onChange={setY2q1}/></Suspense>
              {/* Q2-Q4 thesis columns. Deliberately the SAME chrome as a Year-1
                  period column and the same card vocabulary as PlanCard (stripe
                  or chip, hd title, bd meta) — a fixed block is still a course
                  block, and the two years sit one tab apart. */}
              {[{q:2,sub:qN[1],title:thName,meta:"Q2-4",solid:true},{q:3,sub:qN[2],title:t("Thesis continues"),meta:"Q2-4",solid:false},{q:4,sub:qN[3],title:t("Thesis concludes"),meta:"Q2-4",solid:false}].map(function(col){
                return(<div key={col.q} className="q-card" style={{background:_mist?T.colBg:P.card,borderRadius:_mist?T.rCol:T.rCard,padding:_mist?10:14,border:_mist?"none":"1px solid "+P.border,minHeight:260,display:"flex",flexDirection:"column"}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10,paddingBottom:8,padding:_mist?"2px 4px 8px":undefined,borderBottom:_mist?"none":"1px solid "+P.borderLt}}>
                    <span style={{fontSize:16,fontWeight:800,color:P.navy,fontFamily:bd,letterSpacing:-0.3}}>{qLabel(col.q)}</span>
                    <span style={{fontSize:11,color:P.text3,fontFamily:bd}}>{col.sub}</span>
                    <div style={{background:_mist?P.card:P.bg,border:_mist?"none":"1px solid transparent",borderRadius:_mist?T.rPill:T.rSm,padding:"3px 10px"}}>
                      <span className="tum-num" style={{fontSize:12,fontWeight:700,fontFamily:bd,color:P.green}}>{"✓ "+t("{ec} EC",{ec:"15.0"})}</span>
                    </div>
                  </div>
                  <div style={{flex:1}}>
                    <div style={{background:P.card,border:"1px solid "+(_mist?P.border:P.borderLt),borderRadius:T.rCard,padding:_mist?"10px 12px":"9px 11px",position:"relative",overflow:"hidden"}}>
                      {!_mist&&<div style={{position:"absolute",top:0,left:0,bottom:0,width:3,background:P.purple,borderRadius:T.rCard+" 0 0 "+T.rCard,opacity:col.solid?1:0.45}}/>}
                      <div style={{marginLeft:_mist?0:6}}>
                        <Pill bg={P.purple}>{t("Thesis")}</Pill>
                        <div style={{fontSize:13,fontWeight:600,color:P.ink,marginTop:4,lineHeight:1.45,fontFamily:hd}}>{col.title}</div>
                        <div style={{fontSize:11,color:P.text2,marginTop:3,fontFamily:bd}}><span className="tum-num">{t("{ec} EC",{ec:"15.0"})+"/Q"}</span>{" · "+col.meta}</div>
                      </div>
                    </div>
                  </div>
                </div>);
              })}
            </div>
          )}
      </div>)}
      </>)}

      {!multiSemesterActive&&plan.some(function(p){return p.assignedQ>4;})&&(
        <div style={{marginTop:16,background:P.bg,border:"1px solid "+P.warnBd,borderRadius:T.rMd,padding:"14px 16px"}}>
          <div style={{fontSize:12,fontWeight:700,color:P.warn,fontFamily:bd,marginBottom:8,textTransform:"uppercase",letterSpacing:0.5}}>{t("Beyond semester 4")}</div>
          <p style={{fontSize:11,color:P.text2,fontFamily:bd,margin:"0 0 10px"}}>{t("These courses are placed past this view's semester range and need attention.")}</p>
          {plan.filter(function(p){return p.assignedQ>4;}).map(function(e){return <PlanCard key={e.course.code} offset={intakeOffset} entry={e} conflicts={conflicts} onRemove={function(){tryRemove(e);}} onChangeQ={function(nq){chQ(e.course.code,nq);}} catalogue={C} completed={completedInPlanCodes.has(e.course.code)} focused={focusCode===e.course.code}/>;})}
        </div>
      )}
  </>);
}
