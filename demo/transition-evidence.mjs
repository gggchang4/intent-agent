import {createHash} from 'node:crypto';

const digest=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0,24);
const text=x=>typeof x==='string'&&!!x.trim();
const validKey=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{24}$/.test(x);
const maxAge=30*86400000;
const knownOps=new Set(['tab','filter','view_routes','open_share_panel','open_video','join_conference',
  'submit_order','edit_address','select_address','call_store','open_place','open_conversation','play','pause']);

// Reconstruct the selected capability from the previous tree. Do not use the
// new window's target IDs or persist the title of a video, shop or conversation.
function evidence(prefix,request){
  const last=prefix.at(-1),user=last.context.user_ref,app=last.context.foreground_app_id;
  const before=prefix.findLast(f=>f.context.foreground_app_id!==app);
  const v=last.current_view;
  if(!text(user)||!text(before?.context.foreground_app_id)||!text(app)||v?.app_id!==app||
    !text(v.app_build)||prefix.some(f=>f.context.user_ref!==user||f.context.personalization===false)||
    last.context.explicit_action)return null;
  const path=digest('transition-v1',user,before.context.foreground_app_id,app,v.app_build);
  // Only an observed and bound goal, never the LLM's predicted intent.
  if(request)return {path,key:digest(path,'request',request.intent),kind:'request'};
  const a=last.action,prev=prefix.at(-2),old=prev.current_view;
  if(a?.type!=='tap'||a.app_id!==app||!['hdc_tree','event_source'].includes(a.match)||
    prev.seq+1!==last.seq||prev.context.foreground_app_id!==app||old?.app_id!==app||
    old.app_build!==v.app_build||a.window!==old.window||a.view!==old.id||
    !(Date.parse(prev.available_at)<Date.parse(last.event_at))||
    !Object.hasOwn(old.targets,a.target_id))return null;
  const target=old.targets[a.target_id],op=target.operation;
  if(!knownOps.has(op)||!target.actions.includes('tap')||!text(target.label)||a.label!==target.label)return null;
  const scoped=op==='tab'||op==='filter';
  if(scoped&&Object.values(old.targets).filter(t=>t.operation===op&&t.label===target.label).length!==1)return null;
  const key=digest(path,'control',op,scoped?target.label:null);
  return {path,key,kind:'control'};
}

// Store this as the next foreground observation in an existing chronological
// log. Require an independent receipt from the runtime, not a proposed action.
export function transitionRecord(ctx,next,audit){
  const {last,prefix,request}=ctx;
  const cue=evidence(prefix,request);
  const t=Date.parse(next?.event_at),seen=Date.parse(next?.available_at);
  const app=next?.context?.foreground_app_id,user=last.context.user_ref;
  if(!cue||audit?.verified!==true||!text(audit.receipt_id)||
    next?.schema_version!==1||next.session!==last.session||next.seq!==last.seq+1||
    next.context?.user_ref!==user||next.context.personalization===false||
    !text(app)||app===last.context.foreground_app_id||next.current_view&&next.current_view.app_id!==app||
    !(Date.parse(last.available_at)<t && t<=seen))return null;
  return {app,t,s:last.session,user_ref:user,available_at:next.available_at,
    transition:{...cue,receipt:digest(user,audit.receipt_id),observed_at:last.available_at}};
}

// One vote per past session. Conflicting repeats contribute no vote. Other
// signals on exactly this A → B path serve as a specificity control.
function votesFor(log,cue,cutoff){
  const votes=new Map(),receipts=new Set();
  for(const row of log){
    const tag=row.transition;
    if(tag?.path!==cue.path||tag.kind!==cue.kind||!validKey(tag.key)||!validKey(tag.receipt)||
      receipts.has(tag.receipt)||!Number.isFinite(Date.parse(row.available_at))||
      !(Date.parse(tag.observed_at)<row.t&&row.t>=cutoff-maxAge))continue;
    receipts.add(tag.receipt);
    const vote={app:row.app,matched:tag.key===cue.key};
    const previous=votes.get(row.s);
    if(previous===undefined)votes.set(row.s,vote);
    else if(previous?.app!==vote.app||previous.matched!==vote.matched)votes.set(row.s,null);
  }
  return [...votes.values()].filter(Boolean);
}

export function rankWithEvidence(rank,prefix,history,request){
  if(!history.length||rank.destinations.length<2)return rank;
  const cue=evidence(prefix,request);
  if(!cue)return rank;
  const votes=votesFor(history,cue,Date.parse(prefix[0].event_at));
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
