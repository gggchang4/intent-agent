import {recordKey as digest, validKey} from './identity.mjs';
import {category} from './capabilities.mjs';
import {projectIntent, expanded} from './vocabulary.mjs';
import {appPrefix,isApp,openingClock} from './app-visits.mjs';

const text=x=>typeof x==='string'&&!!x.trim();
const maxAge=30*86400000;
// Keep the old key for exact legacy request types. New combinations are never
// pooled under one catch-all label.
function requestKey(request) {
  if (!request.intents) return expanded.intents.has(request.intent) && request.intent !== 'other' ? request.intent : null;
  if (!Array.isArray(request.intents) || request.intents.length !== 1) return null;
  const [goal] = request.intents;
  if (!goal || goal.support !== 'supported' || goal.action === 'other' || goal.object_type === 'other') return null;
  const label = projectIntent(goal.action,goal.object_type,expanded);
  return label !== 'other' ? label : [goal.action, goal.object_type, goal.target];
}

// Reconstruct the selected capability from the previous tree. Do not use the
// new window's target IDs or persist the title of a video, shop or conversation.
function evidence(prefix,request){
  const last=prefix.at(-1),user=last.context.user_ref,app=last.context.foreground_app_id;
  const before=appPrefix(prefix).at(-2);
  const v=last.current_view;
  if(!text(user)||!before||v?.app_id!==app||
    !text(v.app_build)||prefix.some(f=>f.context.user_ref!==user||f.context.personalization===false)||
    last.context.explicit_action)return null;
  const path=digest('transition-v2',user,before.app,app,v.app_build);
  // Only an observed and bound goal, never the LLM's predicted intent.
  if (request) {
    const signal = requestKey(request);
    return signal ? {path,key:digest(path,'request',signal),kind:'request'} : null;
  }
  const a=last.action,prev=prefix.at(-2),old=prev.current_view;
  if(a?.type!=='tap'||a.app_id!==app||!['hdc_tree','event_source'].includes(a.match)||
    prev.seq+1!==last.seq||prev.context.foreground_app_id!==app||old?.app_id!==app||
    old.app_build!==v.app_build||a.window!==old.window||a.view!==old.id||
    !(Date.parse(prev.available_at)<Date.parse(last.event_at))||
    !Object.hasOwn(old.targets,a.target_id))return null;
  const target=old.targets[a.target_id],op=target.operation;
  const role=category(target);
  if(role==='other'||!text(op)||!target.actions.includes('tap')||!text(target.label)||a.label!==target.label)return null;
  const scoped=role==='tab'||role==='filter';
  if(scoped&&Object.values(old.targets).filter(t=>t.operation===op&&t.label===target.label).length!==1)return null;
  const key=digest(path,'control',op,scoped?target.label:null);
  return {path,key,kind:'control'};
}

// Require every intervening observation in order. The final frame must
// be the FIRST different application, without a session break along the way.
function confirmedSwitch(last,suffix){
  const {user_ref:user,foreground_app_id:app}=last.context;
  const s=last.session,opening=openingClock();
  const seen=Date.parse(suffix.at(-1)?.available_at);
  let previous=Date.parse(last.available_at);
  if(!isApp(app)||!text(user)||!Number.isFinite(previous))return false;
  opening({app,s,t:previous});
  for(const [i,f] of suffix.entries()){
    const id=f?.context?.foreground_app_id;
    const t=Date.parse(f?.event_at),available=Date.parse(f?.available_at);
    if(f?.schema_version!==1||f.session!==s||f.seq!==last.seq+i+1||
      f.context?.user_ref!==user||f.context.personalization===false||
      !text(id)||f.current_view&&f.current_view.app_id!==id||
      !(previous<t&&t<=available&&available<=seen))return false;
    const visit=opening({app:id,s,t});
    if(visit)return visit.from===app&&i===suffix.length-1;
    previous=t;
  }
  return false;
}

// Store the result in place of the final foreground observation, never
// as a second visit. An immediate switch can still use the single-frame API.
export function transitionRecord(ctx,next,audit,semantic=null){
  const {last,prefix,request}=ctx;
  const cue=evidence(prefix,request);
  const suffix=Array.isArray(next)?next:[next];
  next=suffix.at(-1);
  const t=Date.parse(next?.event_at),seen=Date.parse(next?.available_at);
  const verified=Date.parse(audit?.verified_at);
  const app=next?.context?.foreground_app_id,user=last.context.user_ref;
  if((!cue&&!semantic)||audit?.verified!==true||!text(audit.receipt_id)||
    audit.execution_status!==undefined&&audit.execution_status!=='succeeded'||
    audit.verified_at!==undefined&&!(verified>=seen)||
    !confirmedSwitch(last,suffix))return null;
  const proof={receipt:digest(user,audit.receipt_id),observed_at:last.available_at,
    ...(audit.verified_at!==undefined && {verified_at:new Date(verified).toISOString()})};
  return {app,t,s:last.session,user_ref:user,available_at:next.available_at,
    ...(cue && {transition:{...cue,...proof}}),
    ...(semantic && {semantic:{...semantic,...proof}})};
}

// One vote per past session. Conflicting repeats contribute no vote. Other
// signals on exactly this A → B path serve as a specificity control.
function votesFor(log,cue,cutoff,current){
  const votes=new Map(),receipts=new Set();
  for(const row of log){
    const tag=row.transition;
    const available=Date.parse(row.available_at);
    const verified=Date.parse(tag?.verified_at ?? row.semantic?.verified_at ?? row.available_at);
    if(!isApp(row.app)||row.app===current||tag?.path!==cue.path||tag.kind!==cue.kind||
      !validKey(tag.key)||!validKey(tag.receipt)||
      receipts.has(tag.receipt)||!(available<=verified && verified<cutoff)||
      !(Date.parse(tag.observed_at)<row.t&&row.t>=cutoff-maxAge))continue;
    receipts.add(tag.receipt);
    const vote={app:row.app,matched:tag.key===cue.key};
    const session=row.session??row.s,previous=votes.get(session);
    if(previous===undefined)votes.set(session,vote);
    else if(previous?.app!==vote.app||previous.matched!==vote.matched)votes.set(session,null);
  }
  return [...votes.values()].filter(Boolean);
}

export function rankWithEvidence(rank,prefix,history,request){
  if(!history.length||rank.destinations.length<2)return rank;
  const cue=evidence(prefix,request);
  if(!cue)return rank;
  const votes=votesFor(history,cue,Date.parse(prefix[0].event_at),rank.current_app_id);
  const matched=votes.filter(v=>v.matched),control=votes.filter(v=>!v.matched);
  if(matched.length<3||control.length<2)return rank;
  const counts=new Map();
  for(const {app} of matched)counts.set(app,(counts.get(app)??0)+1);
  const [candidate,n]=[...counts].sort((a,b)=>b[1]-a[1])[0];
  const other=control.filter(v=>v.app===candidate).length;
  if(n/matched.length<.8||n/matched.length-other/control.length<.3||
    !rank.destinations.some(d=>d.app_id===candidate))return rank;
  // Two pseudo-observations preserve the path prior. Never manufacture new
  // destinations or spend a second slot outside the recent set.
  const destinations=rank.destinations.map(({app_id,score})=>({
    app_id,score:(2*score+(counts.get(app_id)??0))/(2+matched.length)
  })).sort((a,b)=>b.score-a.score);
  return {...rank,destinations,evidence:{source:cue.kind,matched:matched.length,support:n,
    comparison:control.length,comparison_support:other,prior_app_id:rank.destinations[0].app_id}};
}
