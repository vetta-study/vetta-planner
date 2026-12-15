// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Step 0 (landing) plus the two catalogue gates that precede every step:
// loading and load-error. Pure JSX moved out of src/App.jsx (2026-09-24
// cleanup, B7). Every App value it reads arrives as a prop under App's own
// name; tenant flags are imported live bindings, read at render time.
import {Suspense} from "react";
import {storage} from "../../lib/storage.js";
import {CONTACT_EMAIL, MARKETING_CONTACT_URL} from "../../lib/contact.js";
import { bd, hd, P, T } from "../../lib/theme.js";
import {t} from "../../lib/i18n.js";
import {_isTUM, _isDemo, showTumRedirect} from "../../lib/tenantFlags.js";
import {trackEvent} from "../../lib/track.js";
import {ChromeBar} from "../ChromeBar.jsx";
import {Logo} from "../Logo.jsx";
import {Btn} from "../ui/Btn.jsx";
import {ConfirmDialog} from "../ConfirmDialog.jsx";
import {HeroDisclaimer} from "../UnofficialDisclaimer.jsx";
import {UniversityChoice} from "../TumRedirect.jsx";

export function CatalogueLoading(){
  return(
    <main id="main" style={{minHeight:"100vh",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",fontFamily:"Inter,sans-serif",fontSize:15,color:P.slate2,background:P.bg,gap:16}}>
      <div>{t("Loading programme…")}</div>
      <button type="button" onClick={function(){storage.clearExcept();window.location.reload();}} style={{marginTop:8,background:"none",border:"none",cursor:"pointer",fontSize:11,color:P.text3,textDecoration:"underline",textUnderlineOffset:3,fontFamily:"inherit"}}>{t("Stuck? Click to reset")}</button>
    </main>
  );
}

export function CatalogueError(){
  return(
    <main id="main" style={{minHeight:"100vh",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",fontFamily:"Inter,sans-serif",fontSize:15,color:P.slate2,background:P.bg,gap:16,textAlign:"center",padding:32}}>
      <div>{t("Couldn't load your programme catalogue. Please retry.")}</div>
      <button type="button" onClick={function(){window.location.reload();}} style={{padding:"8px 20px",fontSize:13,fontWeight:600,color:"#fff",background:P.navy,border:"none",borderRadius:T.rSm,cursor:"pointer",fontFamily:"inherit"}}>{t("Retry")}</button>
    </main>
  );
}

export function LandingStep({tenantName,_hasGuide,openGuide,toastEl,rulesOpen,setRulesOpen,RulesModal,guideEl,_logoName,_isExplicitTenant,track,TRACKS,setTrack,setPlanA,mkPlan,n,intakeOffset,navStep,_resumeStep,planA,setClearConfirm,clearConfirm,handleClearPlan,uniCtaDone,setUniCtaOpen,uniCtaOpen,uniCtaUniversity,setUniCtaUniversity,uniCtaProgramme,setUniCtaProgramme,setUniCtaDone}){
  function beginPlanning(){
    var t;
    // TUM's SPO-2024 has no student-chosen track, so its wizard starts at
    // "About You" (_resumeStep) and a pillar is assigned internally
    // (silently) here instead — isCompulsory/mkPlan's core-course match
    // (THESIS, tagged to all pillars) needs one; the student never sees
    // this pick.
    if(_isTUM&&!track){
      t=Object.keys(TRACKS)[0];
      setTrack(t);
      setPlanA(mkPlan(t,null,n,intakeOffset));
    }
    navStep(_resumeStep);
  }
  return(
    <main id="main" style={{minHeight:"100vh",background:"#fff",display:"flex",flexDirection:"column"}}>
      <ChromeBar tenantName={tenantName} onGuide={_hasGuide?function(){openGuide("chrome_bar");}:undefined}/>
      <div style={{flex:1,display:"flex",alignItems:"center",justifyContent:"center",padding:32,position:"relative",overflow:"auto"}}>
      {toastEl}
{rulesOpen && <Suspense fallback={null}><RulesModal open={true} onClose={function(){setRulesOpen(false);}}/></Suspense>}
      {guideEl}
      <div className="step0-hero" style={{maxWidth:480,textAlign:"center"}}>
        <div style={{marginBottom:20,display:"flex",justifyContent:"center"}}><Logo name={_logoName||(_isExplicitTenant?tenantName:"")} size="lg"/></div>
        <div style={{width:40,height:1,background:P.border,margin:"0 auto 20px"}}/>
        <h1 style={{fontSize:28,fontWeight:700,color:P.navy,margin:"0 0 6px",fontFamily:hd,letterSpacing:-0.5}}>{tenantName||t("MSc Study Planner")}</h1>
        <p style={{fontSize:14,color:P.text2,margin:"0 0 12px",fontFamily:bd}}>{t("Study Plan Assistant")}</p>
        {!_isDemo&&!_isTUM&&<span style={{display:"inline-block",fontSize:11,fontWeight:600,color:P.text,background:P.borderLt,border:"1px solid "+P.border,borderRadius:T.rSm,padding:"2px 8px",letterSpacing:0.5,textTransform:"uppercase",fontFamily:bd}}>{t("Beta")}</span>}
        <p style={{color:P.text2,fontSize:14,lineHeight:1.8,margin:"24px auto 36px",maxWidth:380,fontFamily:bd}}>{t("Build a personalised two-year study plan with AI course recommendations, workload validation, and prerequisite checking.")}</p>
        {showTumRedirect()?<UniversityChoice onDelft={beginPlanning} delftLabel={planA&&planA.length>0?t("Resume Planning"):t("Begin Planning")}/>:<Btn primary onClick={beginPlanning} style={{padding:"14px 48px",fontSize:15,borderRadius:T.rSm,fontWeight:600,letterSpacing:0.2}} className="step0-cta">{planA&&planA.length>0?t("Resume Planning"):t("Begin Planning")}</Btn>}
        {planA&&planA.length>0&&<div style={{marginTop:14}}><button type="button" onClick={function(){setClearConfirm(true);}} style={{display:"inline-flex",alignItems:"center",gap:6,padding:"9px 18px",borderRadius:T.rMd,border:"1.5px solid "+P.redBd,background:P.redLt,color:P.red,fontSize:13,fontFamily:bd,fontWeight:600,cursor:"pointer",letterSpacing:0.1}}><svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>{t("Start over")}</button></div>}
        {clearConfirm&&<ConfirmDialog title={t("Clear your saved plan?")} body={t("This will permanently erase your track selection, preferences, and all planned courses. This cannot be undone.")} confirmLabel={t("Yes, clear plan")} onCancel={function(){setClearConfirm(false);}} onConfirm={function(){setClearConfirm(false);handleClearPlan();}}/>}
        <div style={{marginTop:24}}>
          {/* TUM and TU Delft get the sectioned student guide; every other
              tenant keeps the flat rules list until it gets its own pass. */}
          {_hasGuide
            ?<button type="button" onClick={function(){openGuide("landing");}} style={{background:"none",border:"none",cursor:"pointer",fontSize:13,color:P.cyanDk,fontFamily:bd,fontWeight:700,textDecoration:"underline",textUnderlineOffset:3}}>{t("How to use the study planner")}</button>
            :<button type="button" onClick={function(){setRulesOpen(true);}} style={{background:"none",border:"none",cursor:"pointer",fontSize:13,color:P.cyanDk,fontFamily:bd,fontWeight:700,textDecoration:"underline",textUnderlineOffset:3}}>{t("Study Planning Rules")}</button>}
        </div>
        {/* W6 part 1 (2026-09-22): this box used to carry a one-line "AI can
            make mistakes" note while a separate full-screen FirstRunDisclaimer
            overlay (main.jsx) covered it with the same message at greater
            length. One box now: the full unofficial-tool wording plus the
            one-time acknowledge control, same aePlanner.disclaimerAcknowledged.v1
            key. See src/components/UnofficialDisclaimer.jsx. */}
        <HeroDisclaimer/>
        {_isExplicitTenant&&tenantName&&<p style={{fontSize:11,color:P.text2,marginTop:16,fontFamily:bd}}>{tenantName}</p>}
        <p style={{fontSize:11,color:P.text2,marginTop:8,fontFamily:bd}}>{_isDemo?t("Built by Alessandro Miccolo · "):t("Questions? ")}<a href={`mailto:${CONTACT_EMAIL}`} style={{color:P.cyanDk,textDecoration:"underline",textUnderlineOffset:2}}>{CONTACT_EMAIL}</a></p>
        {!_isDemo&&<p style={{fontSize:11,color:P.text2,marginTop:6,fontFamily:bd}}><a href={MARKETING_CONTACT_URL} target="_blank" rel="noopener noreferrer" onClick={function(){trackEvent("cta_university_contact",{from:"footer"});}} style={{color:P.cyanDk,textDecoration:"underline",textUnderlineOffset:2}}>{t("University or programme office? Get in touch")}</a></p>}
        <p style={{fontSize:11,color:P.text2,marginTop:6,fontFamily:bd}}><a href="/legal" style={{color:P.text2,textDecoration:"underline",textUnderlineOffset:2}}>{t("Privacy & Terms")}</a></p>
        {!_isDemo&&!_isTUM&&<div style={{marginTop:20,borderTop:"1px solid "+P.borderLt,paddingTop:20}}>
          {!uniCtaDone?(
            <>
              <button type="button" onClick={function(){setUniCtaOpen(function(v){return !v;});}} style={{background:"none",border:"none",cursor:"pointer",fontSize:12,color:P.text3,fontFamily:bd,textDecoration:"underline",textUnderlineOffset:3,padding:0}}>
                {t("Don't see your university?")}
              </button>
              {uniCtaOpen&&(
                <div style={{marginTop:12,padding:"16px",borderRadius:T.rMd,border:"1px solid "+P.borderLt,background:P.card,maxWidth:360,margin:"12px auto 0",textAlign:"left"}}>
                  <p style={{fontSize:12,fontWeight:700,color:P.navy,fontFamily:hd,margin:"0 0 10px"}}>{t("Request your university / programme")}</p>
                  <p style={{fontSize:11,color:P.text2,fontFamily:bd,margin:"0 0 12px",lineHeight:1.6}}>{t("Tell us where you study and we'll prioritise adding support.")}</p>
                  <label htmlFor="uniCtaUniversity" style={{display:"block",fontSize:11,fontWeight:600,color:P.text2,fontFamily:bd,marginBottom:4}}>{t("University *")}</label>
                  <input
                    id="uniCtaUniversity"
                    value={uniCtaUniversity}
                    onChange={function(e){setUniCtaUniversity(e.target.value);}}
                    placeholder={t("e.g. Politecnico di Milano")}
                    maxLength={120}
                    style={{width:"100%",boxSizing:"border-box",padding:"8px 10px",borderRadius:T.rSm,border:"1.5px solid "+P.border,fontSize:13,fontFamily:bd,color:P.ink,background:P.bg,marginBottom:10}}
                  />
                  <label htmlFor="uniCtaProgramme" style={{display:"block",fontSize:11,fontWeight:600,color:P.text2,fontFamily:bd,marginBottom:4}}>{t("Programme")} <span style={{fontWeight:400,color:P.text3}}>{t("(optional)")}</span></label>
                  <input
                    id="uniCtaProgramme"
                    value={uniCtaProgramme}
                    onChange={function(e){setUniCtaProgramme(e.target.value);}}
                    placeholder={t("e.g. MSc Aerospace Engineering")}
                    maxLength={120}
                    style={{width:"100%",boxSizing:"border-box",padding:"8px 10px",borderRadius:T.rSm,border:"1.5px solid "+P.border,fontSize:13,fontFamily:bd,color:P.ink,background:P.bg,marginBottom:14}}
                  />
                  <button type="button"
                    disabled={!uniCtaUniversity.trim()}
                    onClick={function(){
                      var uni=uniCtaUniversity.trim();
                      var prog=uniCtaProgramme.trim();
                      if(!uni)return;
                      // Typed by the student, and deliberately kept: knowing WHICH
                      // university was asked for is the entire point of this CTA,
                      // api/analytics.js:869-877 rejects the event without it, and
                      // it lands in our own events table. It is stripped on the way
                      // to the analytics processor instead — see the deny-list in
                      // src/lib/posthog.js.
                      trackEvent("university_requested",{university:uni,programme:prog||null});
                      storage.set("aePlanner.uniCtaDone","1");
                      setUniCtaDone(true);
                    }}
                    style={{width:"100%",padding:"9px 0",borderRadius:T.rSm,border:"none",background:uniCtaUniversity.trim()?P.navy:P.borderLt,color:uniCtaUniversity.trim()?"#fff":P.text3,fontSize:13,fontFamily:bd,fontWeight:600,cursor:uniCtaUniversity.trim()?"pointer":"not-allowed"}}
                  >{t("Send request")}</button>
                </div>
              )}
            </>
          ):(
            <p style={{fontSize:12,color:P.cyanDk,fontFamily:bd,fontWeight:600}}>{t("Thanks! We'll look into adding it.")}</p>
          )}
        </div>}
      </div>
      </div>
    </main>
  );
}
