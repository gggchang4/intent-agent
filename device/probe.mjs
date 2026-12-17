import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { predict, prepare } from '../demo/engine.mjs';
import { apps, sleep } from './bridge.mjs';

export const names={map:'高德地图',bili:'哔哩哔哩',mall:'天猫',clock:'时钟',calc:'计算器'};
const round=Math.round;
export const ts=()=>new Date().toISOString();
export function visible(o,words){
  const fits=(r,b)=>b[0]>=r[0]-2 && b[1]>=r[1]-2 && b[2]<=r[2]+2 && b[3]<=r[3]+2;
  return o.elements.filter(n=>words.includes(n.text?.trim()) && n.bounds[1]>85 && n.bounds[3]<o.viewport[1] &&
    (n.clickable||o.elements.some(p=>p.clickable && fits(p.bounds,n.bounds) &&
      p.bounds[3]-p.bounds[1] < o.viewport[1]*.45))).map(n=>({...n,text:n.text.trim()}));
}
export function screen(o, app, page, entries) {
  if(o.app!==apps[app]) throw Error('前台与实验应用不符，未操作');
  const entities={}, targets={}, nodes={};
  for(const {node,label,op,object,type='tap',objectType='界面'} of entries){
    if(!node?.ref || !label || !object || node.source!=='ui_tree') throw Error('控件来源不可用');
    const ref=Object.keys(entities).find(k=>entities[k].name===object) || 'e'+(Object.keys(entities).length+1);
    entities[ref]={type:objectType,name:object};
    const key='k'+node.ref.split(':').at(-1);
    targets[key]={label,actions:[type],operation:op,entity_ref:ref};
    nodes[key]=node;
  }
  const input={app_id:apps[app],app:names[app],app_build:'harmony-usb',window:app+'_main',id:o.id.slice(0,10),page,entities,targets};
  return {o,input,nodes};
}

export function makeFrame(session,seq,view,action,at){
  return { schema_version:1,session,seq,revision:0,kind:action?'user_action':'state_change',
    event_at:at,available_at:ts(),action,current_view:view.input,system_actions:['back','switch_app'],
    context:{foreground_app_id:view.input.app_id,location_type:null,ongoing:null} };
}
export function planTarget(view, label, entity) {
  const candidates=Object.entries(view.input.targets).filter(([,t])=>t.label===label &&
    (!entity || view.input.entities[t.entity_ref].name===entity));
  if(candidates.length!==1)throw Error('计划目标不存在或不唯一：'+label+'，停止点击');
  return candidates[0][0];
}
export function tapFact(view,key){
  const v=view.input,t=v.targets[key];
  return {type:'tap',target_id:key,label:t.label,region:v.entities[t.entity_ref].name,app_id:v.app_id,
    window:v.window,view:v.id,match:'hdc_tree'};
}

// 选择器、计划目标与核验规则只供驱动和打分使用。模型只接收实际前缀。
export async function probe(d, view, frames, plan, verify, wait=700){
  const root=new URL(plan.iteration===2?'v2/live/':'results/',import.meta.url);
  const {id,title,task,intent,label,entity,delay=2200}=plan;
  const input=frames.at(-1);
  const key=planTarget(view,label,entity);
  const actual=tapFact(view,key);
  const expected=prepare(frames).options.find(c=>c.target_id===key);
  if(!expected || Object.keys(view.nodes).length<2 || input.current_view.id!==view.input.id) throw Error('候选不足或视图过期');
  const fs=structuredClone(frames);
  const hash=createHash('sha256').update(JSON.stringify(fs)).digest('hex');
  await mkdir(root,{recursive:true});
  if ((await readdir(root)).includes(id+'.json')) throw Error('该测试已存档，未重复执行');
  const start=performance.now(), started_at=ts();
  const run=predict(fs,[]).then(result=>({...result,done:performance.now()}),err=>({output:null,error:err.message,done:performance.now()}));
  await sleep(Math.max(0,delay-(performance.now()-start)));
  const submitted=performance.now(),eventAt=ts();
  const receipt=await d.act('tap',{target:view.nodes[key].ref});
  let after=await d.observe(wait);
  let verified=verify(after);
  if(!verified){after=await d.observe(900); verified=verify(after);}
  const result=await run;
  const top=result.output?.next_actions??[];
  const rank=top.findIndex(c=>c.type==='tap' && c.target_id===key && c.object_id===expected.object_id &&
    result.output.observed.view===view.input.window+':'+view.input.id && result.output.observed.foreground_app_id===view.input.app_id)+1;
  const latency=round(result.done-start);
  const windowMs=round(submitted-start);
  const row={id,title,source:'HarmonyOS USB',started_at,frames:fs,memory:[],gold:{task_type:task,intent,action:actual,observed_delay_ms:windowMs},
    output:result.output,latency_ms:latency,error:result.error??null,model:result.model??null,tokens:result.tokens??null,
    engine_version:result.engine_version??null,
    audit:{input_hash:hash,tree_ms:view.o.elapsed,node_count:view.o.elements.length,candidate_count:Object.keys(view.nodes).length,
      tap_at:eventAt,receipt_id:receipt.id,execution_status:receipt.execution_status,verified,verification:plan.verification,
      rank:rank||null,predicted_before_tap:result.done<submitted,lead_ms:round(submitted-result.done)},
    scores:{task:result.output?.current_task?.task_type===task,intent:result.output?.user_intents?.[0]?.intent_type===intent,
      action:rank===1,action_top3:rank>0&&rank<=3,on_time:rank===1 && result.done<submitted}};
  await writeFile(new URL(id+'.json',root),JSON.stringify(row,null,2)+'\n');
  console.log(id,verified,view.o.elapsed+'ms tree',latency+'ms model','candidates',row.audit.candidate_count,
     'planned',label,'predicted',top.slice(0,3).map(c=>c.label??c.type), 'rank',rank,
     result.output?.current_task?.task_type,result.output?.user_intents?.[0]?.intent_type,result.error??'');
  return {after,verified,actual,eventAt,row};
}
