// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// The hidden #print-plan sheet (visible only under @media print). Pure JSX
// moved out of src/App.jsx (2026-09-24 cleanup, B7). Static, not lazy: it
// must be in the DOM before window.print() runs (see ValidationReport).
import {t} from "../lib/i18n.js";
import {_hideSubmit, _exportAdvisoryOnly, _isTUM, labelForPeriod, _isTUDelft, periodLabelFor, usesYearTabs} from "../lib/tenantFlags.js";
import {periodsOf} from "../lib/planStructure.js";
import {quartersForYear} from "../lib/planHelpers.js";
import {P} from "../lib/theme.js";
import {totEcQ, ppdEcTotal} from "../lib/validation.js";
import {ValidationReport} from "./ValidationReport.jsx";

export function PrintPlan({tenantName,academicYearLabel,_trackProfileLabel,multiSemesterActive,n,baseCount=4,exportGateState,totalYears,periodsPerYear,displayPlan,intakeOffset,plan,liveValidation,totEC,tumY1EC,tumY2EC}){
  return(
    <div id="print-plan" style={{display:"none"}}>
      <div className="p-header">
        <div><div className="p-title">{(tenantName||t("MSc Study Planner"))+" · "+t("Study Plan {year}",{year:academicYearLabel()})}</div><div className="p-sub">{_trackProfileLabel}</div></div>
        <div className="p-sub">www.vetta.study</div>
      </div>
      <div className="p-unofficial">{_hideSubmit?t("Course data is sourced from public university materials and may not be fully current. Always verify with your faculty's official study guide before relying on this plan."):t("Course data is sourced from public university materials and may not be fully current. Always verify with your faculty's official study guide before submitting your plan.")}</div>
      {multiSemesterActive&&n>baseCount&&<div className="p-unofficial">{t("Advisory plan. Verify course offerings and study-progress regulations with your program.")}</div>}
      {_exportAdvisoryOnly&&exportGateState.status!=="ok"&&<div className="p-unofficial" data-testid="print-draft-banner">{t("DRAFT: this plan does not yet meet every programme requirement. See the remarks at the end.")}</div>}
      {multiSemesterActive?(
        periodsOf(totalYears).map(function(y){
          var qs=quartersForYear(usesYearTabs(),y,periodsPerYear,n);
          return(<div key={y}>
            <div className="p-year-heading" style={{fontSize:"10px",fontWeight:"700",color:P.navy,margin:y===1?"0 0 6px":"16px 0 6px",fontFamily:"Inter,sans-serif",textTransform:"uppercase",letterSpacing:"1px"}}>{t("Year {n}",{n:y})}</div>
            <div className={periodsPerYear===2?"p-grid p-grid-sem":"p-grid"}>
              {qs.map(function(q){
                // displayPlan for the same reason as the on-screen grid: a
                // toggled split must print 15/15, not 30 in one semester.
                var items=displayPlan.filter(function(p){return p.assignedQ===q;});
                return(<div key={q} className="p-qcard">
                  <div className="p-qlabel">{t("{label} · {ec} EC",{label:periodLabelFor(q,n,intakeOffset,{inYearTab:true,withTerm:true}),ec:totEcQ(displayPlan,q).toFixed(1)})}</div>
                  {items.length===0&&<div style={{fontSize:"10px",color:P.text3,fontStyle:"italic"}}>{t("No courses")}</div>}
                  {items.map(function(p){return(<div key={p.course.code} className="p-row">
                    <span>{p.course.name}</span>
                    <span className="p-ec tum-num">{t("{ec} EC",{ec:p.course.ec})}</span>
                  </div>);})}
                </div>);
              })}
            </div>
          </div>);
        })
      ):(<>
      <div className="p-year-heading" style={{fontSize:"10px",fontWeight:"700",color:P.navy,marginBottom:"6px",fontFamily:"Inter,sans-serif",textTransform:"uppercase",letterSpacing:"1px"}}>{_isTUM?t("Year 1: Semesters 1-2"):t("Year 1: Courses")}</div>
      <div className={_isTUM?"p-grid p-grid-sem":"p-grid"}>
        {(_isTUM?[1,2]:[1,2,3,4]).map(function(q){
          var items=plan.filter(function(p){return p.assignedQ===q;});
          return(<div key={q} className="p-qcard">
            <div className="p-qlabel">{t("{label} · {ec} EC",{label:(_isTUM?labelForPeriod(q,n,intakeOffset):("Q"+q+" · "+labelForPeriod(q,n,intakeOffset))),ec:totEcQ(plan,q).toFixed(1)})}</div>
            {items.length===0&&<div style={{fontSize:"10px",color:P.text3,fontStyle:"italic"}}>{t("No courses")}</div>}
            {items.map(function(p){return(<div key={p.course.code} className="p-row">
              <span>{p.course.name}</span>
              <span className="p-ec tum-num">{t("{ec} EC",{ec:p.course.ec})}</span>
            </div>);})}
          </div>);
        })}
      </div>
      {_isTUM&&(<>
        <div className="p-year-heading" style={{fontSize:"10px",fontWeight:"700",color:P.navy,margin:"16px 0 6px",fontFamily:"Inter,sans-serif",textTransform:"uppercase",letterSpacing:"1px"}}>{t("Year 2: Semesters 3-4")}</div>
        <div className="p-grid p-grid-sem">
          {[3,4].map(function(q){
            var items=plan.filter(function(p){return p.assignedQ===q;});
            return(<div key={q} className="p-qcard">
              <div className="p-qlabel">{t("{label} · {ec} EC",{label:labelForPeriod(q,n,intakeOffset),ec:totEcQ(plan,q).toFixed(1)})}</div>
              {items.map(function(p){return(<div key={p.course.code} className="p-row">
                <span>{p.course.name}</span>
                <span className="p-ec tum-num">{t("{ec} EC",{ec:p.course.ec})}</span>
              </div>);})}
            </div>);
          })}
        </div>
      </>)}
      </>)}
      {_exportAdvisoryOnly&&exportGateState.status!=="ok"&&(<div data-testid="print-remarks" style={{marginTop:12,breakInside:"avoid"}}>
        <div className="p-year-heading" style={{fontSize:"10px",fontWeight:"700",color:P.navy,margin:"0 0 6px",fontFamily:"Inter,sans-serif",textTransform:"uppercase",letterSpacing:"1px"}}>{t("Remarks")}</div>
        <ValidationReport validation={Object.assign({},liveValidation,{gate:exportGateState})} advisory={true}/>
      </div>)}
      <div className="p-totals">
        {multiSemesterActive?(
          <span className="p-total-item">{t("Total:")} <strong className="tum-num">{t("{ec} / 120 EC",{ec:totEC.toFixed(1)})}</strong></span>
        ):(<>
        <span className="p-total-item">{_isTUM?t("Year 1:"):t("Total Year 1:")} <strong className="tum-num">{t("{ec} EC",{ec:(_isTUM?tumY1EC:plan.reduce(function(s,p){return s+p.course.ec;},0)).toFixed(1)})}</strong></span>
        {_isTUM&&<span className="p-total-item">{t("Year 2:")} <strong className="tum-num">{t("{ec} EC",{ec:tumY2EC.toFixed(1)})}</strong></span>}
        {_isTUM&&<span className="p-total-item">{t("Total:")} <strong className="tum-num">{t("{ec} / 120 EC",{ec:totEC.toFixed(1)})}</strong></span>}
        </>)}
        <span className="p-total-item">{t("Courses:")} <strong>{plan.length}</strong></span>
        {_isTUDelft&&<span className="p-total-item">{t("PPD:")} <strong>{t("{ec} EC",{ec:ppdEcTotal(plan).toFixed(1)})}</strong></span>}
      </div>
      <div className="p-footer">&copy; 2025&ndash;{new Date().getFullYear()} Alessandro Miccolo &middot; {t("Generated by AE Planner ({url}). Not an official university document.",{url:"www.vetta.study"})}</div>
    </div>
  );
}
