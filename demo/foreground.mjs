import {pathForecast} from './path-forecast.mjs';
import {fitSwitchTime} from './switch-time.mjs';
import {validObservation,observe} from './recognizer.mjs';
import {rankWithEvidence} from './transition-evidence.mjs';

const nonempty=x=>typeof x==='string'&&x.trim().length>0;
const model=pathForecast();
const ranked=({app_id,score})=>({app_id,rank_weight:score});

// The caller supplies a bounded log of completed sessions. Never send it to the LLM.
// Mixed owners invalidate the prefix. Opting out only disables personal history.
function priorEvents(prefix,history){
  const owners=prefix.map(f=>f.context.user_ref);
  if(new Set(owners.filter(nonempty)).size>1)return null;
  const {context,session}=prefix.at(-1);
  const owner=context.user_ref;
  if(!nonempty(owner)||prefix.some((f,i)=>f.context.personalization===false||
    owners[i]!=null&&owners[i]!==owner))return [];
  if(!Array.isArray(history)||history.length>4096)throw Error('前台历史需为最多 4096 条事件的数组');
  const start=Date.parse(prefix[0].event_at);
  const events=[];
  for(const item of history){
    if(item?.user_ref!==owner||item.s===session||item.t>=start)continue;
    if(!validObservation(item)||!nonempty(item.s))throw Error('前台历史缺少有效应用、会话或毫秒时间');
    if(item.available_at!==undefined){
      const available=Date.parse(item.available_at);
      if(!(item.t<=available&&available<start))continue;
    }
    events.push({...observe(item),available_at:item.available_at,transition:item.transition});
  }
  return events;
}

// GUI frames can repeat the same screen. Invalid prefixes suppress the forecast.
function foregroundVisits(prefix){
  const visits=[];
  let lastTime=-Infinity;
  for(const f of prefix){
    const event={app:f.context.foreground_app_id,t:Date.parse(f.event_at),s:f.session};
    if(!validObservation(event)||event.t<lastTime)return null;
    if(visits.at(-1)?.app!==event.app){
      if(event.t===lastTime)return null;
      visits.push(event);
    }
    lastTime=event.t;
  }
  return visits;
}

function switchTime(earlier,app,ageMs){
  if(ageMs==null||earlier.length<2)return null;
  const estimate=fitSwitchTime([{events:earlier}]).predict({app,ageMs});
  return estimate?.global_support>=20?estimate:null;
}

export function foregroundForecast(prefix,history=[],request=null){
  const earlier=priorEvents(prefix,history);
  if(earlier===null)return null;
  const visits=foregroundVisits(prefix);
  if(!visits)return null;
  const baseline=model.openUser().prime([...earlier,...visits]);
  const rank=rankWithEvidence(baseline,prefix,earlier,request);
  const current=visits.at(-1);
  // The first app may already have been open before this prefix started.
  const age=visits.length>1?Date.parse(prefix.at(-1).available_at)-current.t:null;
  const timing=switchTime(earlier,current.app,age);
  return {given_next_in_session:true,candidate_scope:earlier.length?'observed_history':'prefix_only',
    ...(rank.evidence?{transition_evidence:rank.evidence}:{}),
    current_app_id:rank.current_app_id,recent_app_ids:rank.recent_app_ids,
    candidate_count:rank.destinations.length,destinations:rank.destinations.slice(0,3).map(ranked),
    outside:rank.outside?ranked(rank.outside):null,age_ms:age,timing};
}

