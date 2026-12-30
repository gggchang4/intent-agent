import {createHash} from 'node:crypto';

import {isApp} from '../../observation/visits.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const nonempty=s=>typeof s==='string'&&!!s.trim();
const valid=(list,v)=>list.includes(v);
const capabilities=['message','share','navigation','payment','media','call','meeting','edit','search','other','unknown'];

export function appProfile(profiles, id) {
  if(!profiles||typeof profiles!=='object'||Array.isArray(profiles))throw Error('Invalid appProfiles');
  const p=Object.hasOwn(profiles,id)?profiles[id]:undefined;
  if(p!==undefined&&(!p||typeof p!=='object'||Array.isArray(p)||
      (p.name!==undefined&&!nonempty(p.name))||
      (p.capabilities!==undefined&&(!Array.isArray(p.capabilities)||
        !p.capabilities.every(v=>capabilities.includes(v))))))throw Error('Invalid app profile');
  return p;
}

// Never reveal a prior score, row count or candidate position to the model.
export function withChoices(ctx,profiles={},mode='dependency'){
  if(!['direct','dependency'].includes(mode))throw Error('Invalid destination mode');
  if(!profiles||typeof profiles!=='object'||Array.isArray(profiles))throw Error('Invalid appProfiles');
  const salt=hash(JSON.stringify(ctx.payload.trajectory));
  const current=ctx.prefix.at(-1).context.foreground_app_id;
  const choices=(ctx.foregroundState?.pool??[])
    .filter(({app_id})=>isApp(app_id)&&app_id!==current).map(({app_id:id})=>{
    const profile=appProfile(profiles,id);
    const observed=ctx.prefix.findLast(f=>f.current_view?.app_id===id)?.current_view?.app;
    return {id,name:profile?.name??observed??id,
      ...(profile?.capabilities?.length&&{capabilities:[...new Set(profile.capabilities)]})};
  }).sort((a,b)=>hash(salt+a.id).localeCompare(hash(salt+b.id)));
  return {...ctx.payload,app_choices:choices,destination_mode:mode};
}

// Strict projection. Never persist free-form task text or accept a reference
// outside the currently observed prefix and the actual candidate set.
export function decision(payload,answer){
  const current=payload.trajectory.at(-1)?.foreground;
  const ids=new Set(payload.app_choices.map(a=>a.id).filter(id=>isApp(id)&&id!==current));
  if(!Array.isArray(answer?.order)||!answer.order.length)return {order:[],reason:'abstained'};
  const order=[...new Set(answer.order.slice(0,3))];
  if(order.some(id=>!ids.has(id)))return {order:[],reason:'invalid_candidate'};
  if(payload.destination_mode==='direct')return {order,reason:'direct'};
  const {target=null,need,capability,route,cue,evidence_seq}=answer;
  if(!valid(['resume','handoff','local','unknown'],need)||!valid(capabilities,capability)||
    !valid(['request','object','control','activity','none'],cue)||
    !valid(['direct','via_home','unknown'],route)||!Array.isArray(evidence_seq)||
    !evidence_seq.length||evidence_seq.some(i=>!payload.trajectory.some(f=>f.event.seq===i)))
    return {order,reason:'unbound'};
  if(target!==null&&(!ids.has(target)||
    !valid(['resume','handoff'],need)))return {order,reason:'invalid_target'};
  if(need==='resume'&&(!target||!payload.trajectory.slice(0,-1).some(f=>f.foreground===target)))
    return {order,reason:'invalid_source'};
  if((target&&target!==order[0])||(!target&&route!=='unknown'))
    return {order,reason:'conflict'};
  const declared=payload.app_choices.find(a=>a.id===target)?.capabilities;
  const supported=declared?.includes(capability)&&!['other','unknown'].includes(capability);
  return {order,need,route,target,capability,cue,evidence_seq:[...new Set(evidence_seq)],
    supported:!!supported,reason:'valid'};
}
