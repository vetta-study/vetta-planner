// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Step 1 (track + profile select, non-TUM tenants). Pure JSX moved out of
// src/App.jsx (2026-09-24 cleanup, B7), together with the two profile render
// helpers and the three sidebar values only this step reads.
import { bd, hd, P, T } from "../../lib/theme.js";
import {t} from "../../lib/i18n.js";
import {_isCorporate, _isTUM} from "../../lib/tenantFlags.js";
import {trackEvent} from "../../lib/track.js";
import {Logo} from "../Logo.jsx";
import {Btn} from "../ui/Btn.jsx";
import {DemoHint} from "../DemoHint.jsx";

export function TrackStep({navStep,tenantName,_logoName,_isExplicitTenant,_stepFlow,TRACKS,track,setTrack,profile,setProfile,mkPlan,n,intakeOffset,planA,setPlanA}){
  function renderProfileOptions(big){
    return Object.entries(TRACKS[track].profiles).map(function(arr){var k=arr[0],v=arr[1];return(
      <button type="button" key={k} onClick={function(){setProfile(k);}} style={{background:profile===k?P.purple:(big?P.card:P.bg),color:profile===k?"#fff":P.text,border:"1.5px solid "+(profile===k?P.purple:(big?P.border:P.borderLt)),borderRadius:T.rMd,padding:big?"14px 20px":"12px 14px",fontSize:big?14:13,fontWeight:profile===k?700:500,cursor:"pointer",textAlign:"left",fontFamily:bd}}>{v}</button>
    );});
  }
  function renderProfileContinue(big){
    var _hasProfiles=Object.keys((TRACKS[track]?.profiles)||{}).length>0;
    return (_hasProfiles?profile:true)&&<Btn primary onClick={function(){
      var newPlan=mkPlan(track,profile,n,intakeOffset),ec,kept,nc;
      if(planA.length===0){setPlanA(newPlan);}
      else{ec=newPlan.map(function(p){return p.course.code;});kept=planA.filter(function(p){return !p.compulsory||ec.indexOf(p.course.code)>=0;});nc=newPlan.filter(function(p){return !kept.find(function(k){return k.course.code===p.course.code;});});setPlanA(nc.concat(kept));}
      trackEvent("track_selected",{track:track,profile:profile});
      navStep(2);
    }} style={big?{marginTop:16,width:"100%",padding:"16px",fontSize:16,borderRadius:T.rMd,fontWeight:700}:{marginTop:16,width:"100%",padding:"12px",fontSize:14,borderRadius:T.rMd,fontWeight:700}}>{t("Continue")}</Btn>;
  }

  var hasProfiles=track&&Object.keys((TRACKS[track]?.profiles)||{}).length>0;
  var accentClr=_isTUM?P.cyan:P.purple;
  var sidebarLabel=_isTUM?t("Focus Area"):t("Profile");
  return(
    <main id="main" style={{minHeight:"100vh",background:P.bg}}>
      <div className="wizard-header" style={{background:_isCorporate?(_isTUM?P.chrome:P.cyan):T.chromeBg,borderBottom:_isCorporate?"none":"1px solid "+P.border,padding:"0 24px",height:56,display:"flex",alignItems:"center",gap:16}}>
        <button type="button" onClick={function(){navStep(0);}} aria-label={t("Go to home")} style={{background:"none",border:"none",cursor:"pointer",display:"flex",alignItems:"center",gap:6,color:_isCorporate?"rgba(255,255,255,.85)":P.text2,fontSize:13,fontFamily:bd,fontWeight:600,padding:0}}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8L10 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>{t("Home")}</button>
        <div style={{width:1,height:24,background:_isCorporate?"rgba(255,255,255,.25)":P.border}}/><button type="button" onClick={function(){navStep(0);}} aria-label={t("Go to home page")} style={{background:"none",border:"none",cursor:"pointer",padding:0,display:"flex",alignItems:"center"}}><Logo name={_logoName||(_isExplicitTenant?tenantName:"")} dark={_isCorporate}/></button>
        <span className="hide-mobile" style={{fontSize:11,fontWeight:700,color:_isCorporate?"rgba(255,255,255,.55)":P.text3,fontFamily:bd,letterSpacing:1.2,textTransform:"uppercase"}}>{t("Study Planner")}</span>
      </div>
      <div style={{maxWidth:760,margin:"0 auto",padding:"36px 24px"}}>
        <p style={{fontSize:12,fontWeight:700,color:P.cyanDk,fontFamily:bd,letterSpacing:1.5,textTransform:"uppercase",marginBottom:8}}>{t("Step {n} of {total}",{n:_stepFlow.indexOf("track")+1,total:_stepFlow.length})}</p>
        <h2 style={{fontSize:28,fontWeight:700,color:P.navy,marginBottom:8,fontFamily:hd}}>{_isTUM?t("Select your Focus Area"):t("Select your Track")}</h2>
        <p style={{color:P.text2,fontSize:14,marginBottom:_isTUM?28:8,fontFamily:bd}}>{_isTUM?t("Choose the programme pillar that matches your interests."):t("Choose the specialisation that matches your goals.")}</p>
        <DemoHint id="track-select">{_isTUM?t("Pick a specialisation pillar. Your plan validates live against TUM SPO-2024 as you build it."):t("Pick a specialisation track. Your plan validates live against the TU Delft MSc AE rules (60–65 EC) as you build it.")}</DemoHint>
        <div style={{display:"flex",gap:20,alignItems:"flex-start"}}>
          <div style={{flex:1,display:"flex",flexDirection:"column",gap:8}}>
            {Object.entries(TRACKS).map(function(arr){var k=arr[0],v=arr[1];return(
              <button type="button" key={k} onClick={function(){setTrack(k);setProfile("");}} style={{background:track===k?P.navy:P.card,color:track===k?"#fff":P.ink,border:"1.5px solid "+(track===k?P.navy:P.border),borderRadius:T.rMd,padding:"18px 22px",cursor:"pointer",textAlign:"left",fontFamily:hd,display:"flex",alignItems:"center",justifyContent:"space-between",gap:16}}>
                <div><div style={{fontSize:16,fontWeight:700}}>{v.name}</div><div style={{fontSize:11,fontWeight:600,marginTop:4,opacity:0.6,fontFamily:bd,letterSpacing:1.2,textTransform:"uppercase"}}>{Object.values(v.profiles).join(" · ")}</div></div>
                <div style={{flexShrink:0,width:40,height:40,borderRadius:T.rMd,background:track===k?"rgba(255,255,255,.12)":P.cyanLt,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontWeight:800,color:track===k?"#fff":P.cyanDk,fontFamily:bd}}>{k.slice(0,3).toUpperCase()}</div>
              </button>
            );})}
          </div>
          {hasProfiles&&(
            <div className="sidebar-profile" style={{width:240,flexShrink:0,background:P.card,borderRadius:T.rCard,border:"1.5px solid "+P.border,padding:"20px 16px",position:"sticky",top:80}}>
              <div style={{width:32,height:3,background:accentClr,borderRadius:T.rSm,marginBottom:12}}/>
              <p style={{fontSize:11,fontWeight:700,color:accentClr,fontFamily:bd,letterSpacing:1.5,textTransform:"uppercase",marginBottom:12}}>{sidebarLabel}</p>
              <div style={{display:"flex",flexDirection:"column",gap:8}}>
                {renderProfileOptions(false)}
              </div>
              {renderProfileContinue(false)}
            </div>
          )}
        </div>
        {/* A track with no profiles (IDE's programmes) has nothing to pick in
            the sidebar, so its Continue sits under the track list instead.
            renderProfileContinue already treats "no profiles" as ready. */}
        {track&&!hasProfiles&&(<>
          <div className="hide-mobile">{renderProfileContinue(false)}</div>
          <div className="show-mobile" style={{display:"none"}}>{renderProfileContinue(true)}</div>
        </>)}
        {hasProfiles&&(
          <div className="show-mobile" style={{display:"none",marginTop:24}}>
            <p style={{fontSize:12,fontWeight:700,color:accentClr,fontFamily:bd,letterSpacing:1.5,textTransform:"uppercase",marginBottom:8}}>{sidebarLabel}</p>
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              {renderProfileOptions(true)}
            </div>
            {renderProfileContinue(true)}
          </div>
        )}
      </div>
    </main>
  );
}
