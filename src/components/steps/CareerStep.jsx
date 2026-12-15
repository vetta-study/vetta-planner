// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Step 2 ("About You": career ambition + skills). Pure JSX moved out of
// src/App.jsx (2026-09-24 cleanup, B7). Every App value it reads arrives as a
// prop under App's own name; tenant flags are imported live bindings.
import {professionFamiliesFor, professionsFor} from "../../data/professionSets.js";
import {api} from "../../lib/api.js";
import {isPublicVisitor} from "../../lib/publicPlanner.js";
import {getActiveTenantSlug} from "../../lib/tenant.js";
import { bd, hd, P, T, Z } from "../../lib/theme.js";
import {t} from "../../lib/i18n.js";
import {_isCorporate, _isTUM, _bilingualDe, _moduleColumnsPage, _hydratedDisplayConfig} from "../../lib/tenantFlags.js";
import {trackEvent} from "../../lib/track.js";
import {LangToggle} from "../ChromeBar.jsx";
import {GuideButton} from "../GuideButton.jsx";
import {Logo} from "../Logo.jsx";
import {Btn} from "../ui/Btn.jsx";
import {DemoHint} from "../DemoHint.jsx";
import ProfessionSkillsCard from "../ProfessionSkillsCard.jsx";

export function CareerStep({navStep,_aboutYouBackStep,tenantName,_logoName,_isExplicitTenant,_hasGuide,openGuide,_stepFlow,profInfoRef,profInfoOpen,setProfInfoOpen,ambitionCode,setAmbitionCode,setAmbitions,customProfession,setCustomProfession,customAmbitionOpen,setCustomAmbitionOpen,customAmbitionText,setCustomAmbitionText,customAmbitionLoading,setCustomAmbitionLoading,customAmbitionError,setCustomAmbitionError,findProfession,skills,setSkills,profile,setAboutDone,fetchColumnSuggestions}){
  return(
  <main id="main" style={{minHeight:"100vh",background:P.bg}}>
    <div className="wizard-header" style={{background:_isCorporate?(_isTUM?P.chrome:P.cyan):T.chromeBg,borderBottom:_isCorporate?"none":"1px solid "+P.border,padding:"0 24px",height:56,display:"flex",alignItems:"center",gap:16}}>
      <button type="button" onClick={function(){navStep(_aboutYouBackStep);}} aria-label={_isTUM?t("Go to home page"):t("Go back to track selection")} style={{background:"none",border:"none",cursor:"pointer",display:"flex",alignItems:"center",gap:6,color:_isCorporate?"rgba(255,255,255,.85)":P.text2,fontSize:13,fontFamily:bd,fontWeight:600,padding:0}}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8L10 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>{t("Back")}</button>
      <div style={{width:1,height:24,background:_isCorporate?"rgba(255,255,255,.25)":P.border}}/><button type="button" onClick={function(){navStep(0);}} aria-label={t("Go to home page")} style={{background:"none",border:"none",cursor:"pointer",padding:0,display:"flex",alignItems:"center"}}><Logo name={_logoName||(_isExplicitTenant?tenantName:"")} dark={_isCorporate}/></button>
      <span className="hide-mobile" style={{fontSize:11,fontWeight:700,color:_isCorporate?"rgba(255,255,255,.55)":P.text3,fontFamily:bd,letterSpacing:1.2,textTransform:"uppercase"}}>{t("Study Planner")}</span>
      {_bilingualDe&&<LangToggle/>}
      {_hasGuide&&<GuideButton onClick={function(){openGuide("about_you_header");}} dark={_isCorporate} style={_bilingualDe?undefined:{marginLeft:"auto"}}/>}
    </div>
    <div style={{maxWidth:1180,margin:"0 auto",padding:"36px 24px 80px"}}>
      <p style={{fontSize:12,fontWeight:700,color:P.cyanDk,fontFamily:bd,letterSpacing:1.5,textTransform:"uppercase",marginBottom:8}}>{t("Step {n} of {total}",{n:_stepFlow.indexOf("aboutYou")+1,total:_stepFlow.length})}</p>
      <h2 style={{fontSize:28,fontWeight:700,color:P.navy,marginBottom:8,fontFamily:hd}}>{t("About You")}</h2>
      <p style={{color:P.text2,fontSize:14,marginBottom:28,fontFamily:bd,maxWidth:720}}>{t("Pick your career target and the skills you want to build so the AI can recommend relevant electives.")}</p>

      {/* Career target — single-select profession picker */}
      <div style={{marginBottom:20}}>
        <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8}}>
          {/* Section heading for the radiogroup below (which carries its own aria-label) — not a form <label>, so a <span> here rather than a <label> with no associated control. */}
          <span style={{fontSize:12,fontWeight:700,color:P.ink,fontFamily:bd}}>{t("Career ambition")}</span>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: hover-proximity wrapper for the tooltip below, not the accessible control itself — the nested button's onFocus/onBlur fully covers keyboard/screen-reader access */}
          <div ref={profInfoRef} style={{position:"relative",display:"inline-flex"}}
            onMouseEnter={function(){setProfInfoOpen(true);}}
            onMouseLeave={function(){setProfInfoOpen(false);}}
            onTouchStart={function(e){e.stopPropagation();setProfInfoOpen(function(v){return !v;});}}>
            <button type="button" aria-label={t("What does the system use this for?")} aria-expanded={profInfoOpen} onFocus={function(){setProfInfoOpen(true);}} onBlur={function(){setProfInfoOpen(false);}} style={{width:44,height:44,minWidth:44,minHeight:44,borderRadius:"50%",border:"none",background:"transparent",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",userSelect:"none",padding:0}}><span style={{width:16,height:16,borderRadius:"50%",border:"1.5px solid "+P.text3,display:"flex",alignItems:"center",justifyContent:"center",color:P.text3,fontSize:10,fontWeight:700,fontFamily:bd,lineHeight:1,flexShrink:0}}>i</span></button>
            {profInfoOpen&&(<div style={{position:"absolute",top:"calc(100% + 8px)",left:"50%",transform:"translateX(-50%)",width:"min(280px, calc(100vw - 48px))",background:P.card,border:"1px solid "+P.borderMd,borderRadius:T.rCard,boxShadow:T.shadowMenu,padding:"14px 16px",zIndex:Z.popover,pointerEvents:"none"}}>
              <div style={{position:"absolute",top:-5,left:"50%",transform:"translateX(-50%)",width:9,height:9,background:P.card,border:"1px solid "+P.borderMd,borderBottom:"none",borderRight:"none",rotate:"45deg"}}/>
              <div style={{fontSize:11,fontWeight:700,color:P.cyanDk,fontFamily:bd,letterSpacing:1,textTransform:"uppercase",marginBottom:8}}>{t("What the AI uses")}</div>
              <p style={{fontSize:12,color:P.text2,fontFamily:bd,margin:"0 0 10px",lineHeight:1.6}}>{t("Selecting a profession tells the AI your career target. For each role the system stores:")}</p>
              <div style={{display:"flex",flexDirection:"column",gap:6}}>
                {[[t("Role profile"),t("A description of the job, typical responsibilities, and common employers")],[t("Key skills"),t("A curated list of technical skills and tools required for the role")],[t("Category"),t("The engineering discipline (structures, avionics, space, etc.)")]].map(function(r){return(<div key={r[0]} style={{display:"flex",gap:8,alignItems:"flex-start"}}><div><span style={{fontSize:12,fontWeight:700,color:P.ink,fontFamily:bd}}>{r[0]}: </span><span style={{fontSize:12,color:P.text2,fontFamily:bd}}>{r[1]}</span></div></div>);})}
              </div>
              <p style={{fontSize:11,color:P.text3,fontFamily:bd,margin:"10px 0 0",lineHeight:1.5}}>{t("This enriches the AI prompt so it can recommend electives that build exactly the skills your target role demands.")}</p>
            </div>)}
          </div>
        </div>
        {/* Five labelled families on the page's own scroll. The maxHeight:320
            inner scroller this replaced hid the "Key skills" card below it and
            defeated layer-cake scanning (W7). Grouping uses `family`, not
            `category` — category carries 17 values for 21 roles. */}
        <div style={{display:"flex",flexDirection:"column",gap:20}}>
          {professionFamiliesFor(_hydratedDisplayConfig.professionSet).map(function(fam){
            var members=professionsFor(_hydratedDisplayConfig.professionSet).filter(function(x){return x.family===fam.key;});
            if(members.length===0)return null;
            return(
            <div key={fam.key}>
              <h3 style={{fontSize:11,fontWeight:700,color:P.text3,fontFamily:bd,letterSpacing:1.2,textTransform:"uppercase",margin:"0 0 8px"}}>{t(fam.label)}</h3>
              <div role="radiogroup" aria-label={t(fam.label)} style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(220px,1fr))",gap:8}}>
                {members.map(function(p){
                  var sel=ambitionCode===p.code;
                  return(
              // biome-ignore lint/a11y/useSemanticElements: custom radio-card pattern (button + role="radio" + aria-checked, inside the role="radiogroup" above) — a native <input type="radio"> can't carry this card's rich content/layout without a full visual redesign
              <button type="button" key={p.code} role="radio" aria-checked={sel} onClick={function(){
                setAmbitionCode(sel?"":p.code);
                setAmbitions(sel?"":p.name);
              }} style={{display:"flex",flexDirection:"column",alignItems:"flex-start",justifyContent:"center",gap:4,minHeight:44,padding:"10px 12px",borderRadius:T.rMd,border:"1.5px solid "+(sel?P.cyan:P.border),background:sel?P.cyanLt:P.card,cursor:"pointer",textAlign:"left",transition:"border-color 0.15s,background 0.15s",boxSizing:"border-box"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",width:"100%",gap:6}}>
                  <span style={{fontSize:13,fontWeight:700,color:sel?P.cyanDk:P.ink,fontFamily:bd,lineHeight:1.3}}>{p.name}</span>
                  {sel&&<span style={{fontSize:13,color:P.cyan,fontWeight:700,flexShrink:0}}>✓</span>}
                </div>
              </button>
                  );
                })}
              </div>
            </div>);
          })}
          {customProfession&&(
            <div role="radiogroup" aria-label={t("Select career target")} style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(220px,1fr))",gap:8}}>
            {(function(){
            var p=customProfession;var sel=ambitionCode===p.code;
            return(
              // biome-ignore lint/a11y/useSemanticElements: same custom radio-card pattern as the PROFESSIONS list above
              <button type="button" key={p.code} role="radio" aria-checked={sel} onClick={function(){
                setAmbitionCode(sel?"":p.code);
                setAmbitions(sel?"":p.name);
              }} style={{display:"flex",flexDirection:"column",alignItems:"flex-start",justifyContent:"center",gap:4,minHeight:44,padding:"10px 12px",borderRadius:T.rMd,border:"1.5px solid "+(sel?P.custom:P.customBd),background:sel?P.customLt:P.card,cursor:"pointer",textAlign:"left",transition:"border-color 0.15s,background 0.15s",boxSizing:"border-box"}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",width:"100%",gap:6}}>
                  <span style={{fontSize:13,fontWeight:700,color:sel?P.custom:P.ink,fontFamily:bd,lineHeight:1.3}}>{p.name}</span>
                  {sel&&<span style={{fontSize:13,color:P.custom,fontWeight:700,flexShrink:0}}>✓</span>}
                </div>
              </button>
            );
          })()}
            </div>
          )}
        </div>
        {/* Other — off-list career ambition, looked up + cached via /api/professions-lookup */}
        <div style={{marginTop:8}}>
          <button type="button" onClick={function(){setCustomAmbitionOpen(!customAmbitionOpen);setCustomAmbitionError("");}} style={{display:"inline-flex",alignItems:"center",gap:6,padding:"7px 16px",borderRadius:T.rMd,background:customAmbitionOpen?P.custom:P.customLt,border:"1.5px solid "+P.custom,color:customAmbitionOpen?"#fff":P.custom,fontSize:12,fontWeight:700,cursor:"pointer",fontFamily:bd}}>
            {customAmbitionOpen?t("Cancel"):t("+ Other: describe your career goal")}
          </button>
          {customAmbitionOpen&&(
            <div style={{marginTop:10,background:P.customLt,borderRadius:T.rCard,padding:"14px 16px",border:"1.5px solid "+P.customBd}}>
              <label htmlFor="customAmbitionText" style={{fontSize:11,fontWeight:700,color:P.ink,display:"block",marginBottom:6,fontFamily:bd}}>{t("What career are you aiming for?")}</label>
              <div style={{display:"flex",gap:8}}>
                <input id="customAmbitionText" value={customAmbitionText} onChange={function(e){setCustomAmbitionText(e.target.value);}} placeholder={t("e.g. Astronaut")} maxLength={80} style={{flex:1,padding:"9px 12px",borderRadius:T.rMd,border:"1.5px solid "+P.border,fontSize:13,fontFamily:bd,color:P.ink,background:P.card}}/>
                <button type="button" disabled={!customAmbitionText.trim()||customAmbitionLoading} onClick={function(){
                  var name=customAmbitionText.trim();
                  if(!name)return;
                  // AI is sign-in only: a signed-out public-planner visitor gets no request.
                  if(isPublicVisitor()){setCustomAmbitionError(t("Interest search isn't available in this public demo."));return;}
                  // The one AI-backed search a student runs before any plan
                  // exists: "my career is not on your list". Fired at the click,
                  // like ai_suggested, so it is the denominator — moving it into
                  // .then would drop every lookup that failed and quietly
                  // inflate the success rate. name_len only: the text itself is
                  // already persisted server-side in the professions cache,
                  // and copying free text into an events row an admin page
                  // renders buys nothing and adds a second place to leak it.
                  trackEvent("ai_interest_search",{name_len:name.length});
                  setCustomAmbitionLoading(true);setCustomAmbitionError("");
                  api.lookupProfession(getActiveTenantSlug(),name).then(function(prof){
                    setCustomProfession(prof);
                    setAmbitionCode(prof.code);
                    setAmbitions(prof.name);
                    setCustomAmbitionOpen(false);
                    setCustomAmbitionText("");
                  }).catch(function(){
                    setCustomAmbitionError(t("Couldn't look that up. Try again or rephrase."));
                  }).finally(function(){setCustomAmbitionLoading(false);});
                }} style={{padding:"9px 16px",borderRadius:T.rMd,border:"none",background:(!customAmbitionText.trim()||customAmbitionLoading)?P.borderLt:P.custom,color:(!customAmbitionText.trim()||customAmbitionLoading)?P.text3:"#fff",fontSize:13,fontFamily:bd,fontWeight:700,cursor:(!customAmbitionText.trim()||customAmbitionLoading)?"not-allowed":"pointer",whiteSpace:"nowrap"}}>{customAmbitionLoading?t("Looking up…"):t("Look up")}</button>
              </div>
              {customAmbitionError&&<p style={{fontSize:12,color:P.red,fontFamily:bd,marginTop:8}}>{customAmbitionError}</p>}
            </div>
          )}
        </div>
        {/* Skills preview for selected profession */}
        <ProfessionSkillsCard profession={findProfession(ambitionCode)} />
        {/* The free-text "Add any detail" box was removed 2026-09-19 (founder):
            the profession card plus "Skills and interests" already carry the
            intent, and a third empty box read as homework. ambitionDetail stays
            wired end to end — plans already holding one keep feeding the AI. */}
      </div>

      {/* Skills and interests */}
      {/* Capped: the container is 1180 wide for the profession grid's sake, but
          a 1180-wide textarea and button row would read as a layout mistake. */}
      <div style={{marginBottom:20,maxWidth:720}}>
        <label htmlFor="studentSkills" style={{fontSize:12,fontWeight:700,color:P.ink,display:"block",marginBottom:8,fontFamily:bd}}>{t("Skills and interests")}</label>
        <textarea id="studentSkills" value={skills} onChange={function(e){setSkills(e.target.value);}} placeholder={t("e.g. Python simulation, experimental techniques, flight mechanics...")} style={{width:"100%",padding:"12px 16px",borderRadius:T.rMd,border:"1.5px solid "+P.border,fontSize:14,resize:"vertical",minHeight:90,fontFamily:bd,boxSizing:"border-box",color:P.text,lineHeight:1.6,background:P.card}}/>
      </div>
      <DemoHint id="ask-ai">{t("Get AI module recommendations tailored to your career target and skills.")}</DemoHint>
      <div style={{display:"flex",gap:10,marginTop:12,maxWidth:720}}>
        <Btn ghost onClick={function(){navStep(_aboutYouBackStep);}} style={{flex:1,borderRadius:T.rMd,justifyContent:"center"}}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M9 3L5 7L9 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
          {t("Back")}
        </Btn>
        <Btn primary onClick={function(){trackEvent("profile_completed",{profile:profile,askedAi:_moduleColumnsPage,optedOut:false});setAboutDone(true);if(_moduleColumnsPage){navStep(5);fetchColumnSuggestions();}else{navStep(3);}}} style={{flex:2.5,fontSize:14,padding:"13px",borderRadius:T.rMd,fontWeight:600,justifyContent:"center"}}>{t("Continue")}</Btn>
      </div>
      {/* "Skip AI suggestions" used to sit here under an "or" divider. It was
          behaviourally identical to Continue — neither has triggered an AI call
          since #124 W8 removed the auto-suggest — so it asked for a decision with
          no consequence. Removed (W7); `optedOut` stays on the event above as a
          constant false so the analytics schema does not change shape. */}
    </div>
  </main>
  );
}
