import {pathForecast} from './path-forecast.mjs';
import {fitSwitchTime} from './switch-time.mjs';
import {validObservation} from './recognizer.mjs';
import {appPrefix,openingClock} from './app-visits.mjs';
import {rankWithEvidence} from './transition-evidence.mjs';
import {validateCatalog} from './app-catalog.mjs';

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
  const events=[],opening=openingClock();
  for(const item of history){
    if(item?.user_ref!==owner||item.s===session||item.t>=start)continue;
    if(!validObservation(item)||!nonempty(item.s))throw Error('前台历史缺少有效应用、会话或毫秒时间');
    if(item.available_at!==undefined){
      const available=Date.parse(item.available_at);
      if(!(item.t<=available&&available<start))continue;
    }
    // Keep the original session id for independent evidence votes. Numeric
    // segments separate timing and path counts across locks within one log.
    const visit=opening(item);
    if(visit)events.push({app:item.app.trim(),t:item.t,s:visit.segment,session:item.s,
      available_at:item.available_at,transition:item.transition&&{...item.transition},
      semantic:item.semantic&&{...item.semantic}});
  }
  return events;
}

function switchTime(earlier,app,ageMs){
  if(ageMs==null||earlier.length<2)return null;
  const estimate=fitSwitchTime([{events:earlier}]).predict({app,ageMs});
  return estimate?.global_support>=20?estimate:null;
}

// Keep the full candidate pool private until the model can re-rank it.
// Neither the fast API nor the LLM receives the untruncated log.
export function foregroundState(prefix,history=[],request=null,installedApps){
  const catalog=validateCatalog(installedApps);
  const earlier=priorEvents(prefix,history);
  if(earlier===null)return null;
  const visits=appPrefix(prefix);
  if(!visits.length)return null;
  const baseline=model.openUser({installedApps:catalog}).prime([...earlier,...visits]);
  const rank=rankWithEvidence(baseline,prefix,earlier,request);
  // Historical control votes can include apps no longer installed.
  if(catalog&&rank.evidence){
    const mass=rank.destinations.reduce((sum,c)=>sum+c.score,0);
    for(const candidate of rank.destinations)candidate.score/=mass;
  }
  const current=visits.at(-1);
  // The first app may already have been open before this prefix started.
  const age=visits.length>1?Date.parse(prefix.at(-1).available_at)-current.t:null;
  const timing=switchTime(earlier,current.app,age);
  const forecast={given_next_in_session:true,candidate_scope:catalog?'installed_apps':earlier.length?'observed_history':'prefix_only',
    ...(rank.evidence?{transition_evidence:rank.evidence}:{}),
    current_app_id:rank.current_app_id,recent_app_ids:rank.recent_app_ids,
    candidate_count:rank.destinations.length,destinations:rank.destinations.slice(0,3).map(ranked),
    outside:rank.outside?ranked(rank.outside):null,age_ms:age,timing};
  return {forecast, pool:rank.destinations, earlier};
}

export function foregroundForecast(prefix,history=[],request=null,installedApps){
  return foregroundState(prefix,history,request,installedApps)?.forecast ?? null;
}

