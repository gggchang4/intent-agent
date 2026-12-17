import {readdirSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {prepare} from '../../demo/engine.mjs';
import {refine} from '../../demo/refine.mjs';
import {learnHabit} from '../../demo/habits.mjs';
import {isCurrent} from '../../replay/chain.mjs';
import {directory,owner,plan} from './plan.mjs';
import {ts,tapFact,planTarget} from '../probe.mjs';
import {sleep} from '../bridge.mjs';

export function load(){
  mkdirSync(directory,{recursive:true});
  return readdirSync(directory).filter(n=>n.endsWith('.json')).map(n=>JSON.parse(readFileSync(new URL(n,directory))))
   .sort((a,b)=>a.observed_at.localeCompare(b.observed_at));
}
export function historyOf(rows){
  return rows.filter(r=>r.split==='learn'&&r.audit.verified).map(r=>{
    const entry=learnHabit(r.frames,r.actual,r.audit);
    assert(entry?.selected,'该操作的语义无法唯一绑定');
    return entry;
  });
}
export function grade(group,ctx,actual,o) {
 const v=ctx.v;
 const c=ctx.options.find(c=>c.type===actual.type&&c.target_id===actual.target_id);
 assert(c && v.targets[actual.target_id].label===actual.label);
 const rank=o && isCurrent(o,ctx.last)?o.next_actions.slice(0,3).findIndex(a=>a.type===c.type&&a.operation===c.operation&&
   a.object_id===c.object_id&&a.target_id===actual.target_id)+1:0;
 return {rank:rank||null,task:o?.current_task?.task_type===(group==='video'?'video_watch':'route_planning'),
    intent:o?.user_intents[0]?.intent_type===(group==='video'?'watch_video':'check_route')};
}
export async function paired(frames,history) {
  const baseline=prepare(frames,[]), personalized=prepare(frames,history);
  assert.deepEqual(baseline.payload,personalized.payload);
  const clean=frames.map(({context,...f})=>{const {user_ref,personalization,...rest}=context;return {...f,context:rest}});
  const origin='http://127.0.0.1:8765';
  const start=performance.now();
  const res=await fetch(origin+'/api/predict',{method:'POST',redirect:'error',headers:{Origin:origin,'Content-Type':'application/json'},
    signal:AbortSignal.timeout(30000),body:JSON.stringify({frames:clean,memory:[]})});
  const answer=await res.json();
  if(!res.ok||!answer.output||answer.output.basis)throw Error('缺少共享模型输出，未点击 '+res.status);
  const raw=answer.output,model_ms=Math.round(performance.now()-start);
  const base=refine(baseline,raw,[]);
  const personal=refine(personalized,raw,history);
  return {model:answer.model,model_ms,raw,base,personal};
}

export async function measure(d,p,frames,view,verify,delay=650){
 const earlier=load();
 assert(!earlier.some(r=>r.id===p.id||r.query===p.query),'重复会话');
 const history=historyOf(earlier);
 if(p.split==='test')assert.equal(history.length,plan.filter(r=>r.split==='learn').length,'学习期未结束');
 if(p.split==='learn')assert(!earlier.some(r=>r.split==='test'));
 for(const f of frames) f.context.user_ref=owner;
 const observed_at=frames.at(-1).available_at;
 const input_hash=createHash('sha256').update(JSON.stringify(frames)).digest('hex');
 const key=planTarget(view,p.label);
 const actual=tapFact(view,key);
 assert.equal(view.input.id,frames.at(-1).current_view.id);
 const pairedResult=await paired(frames,history);
 const predicted_at=ts();
 const id=p.id;
 const pending=new URL('predictions/',import.meta.url);
 mkdirSync(pending,{recursive:true});
 const item={id,group:p.group,split:p.split,variant:p.variant,query:p.query,frames,history_size:history.length,observed_at,...pairedResult};
 writeFileSync(new URL(id+'-'+view.input.id+'.json',pending),JSON.stringify({input_hash,predicted_at,...pairedResult})+'\n',{flag:'wx'});
 await sleep(120);
 assert(performance.now()-view.o.stamp<12000,'页面过旧，重新观察');
 const tap_at=ts();
 const receipt=await d.act('tap',{target:view.nodes[key].ref});
 let after=await d.observe(delay);
 let proof=verify(after);
 if(!proof){after=await d.observe(950);proof=verify(after)}
 const verified_at=ts(),audit={input_hash,predicted_at,tap_at,verified_at,receipt_id:receipt.id,
   execution_status:receipt.execution_status,lead_ms:Date.parse(tap_at)-Date.parse(predicted_at),
   tree_ms:view.o.elapsed,verified:!!proof,proof:proof||'页面变化未核实'};
 const ctx=prepare(frames);
 const scores={base:grade(p.group,ctx,actual,item.base),personal:grade(p.group,ctx,actual,item.personal)};
 const row={...item,actual,audit,scores};
 writeFileSync(new URL(id+'.json',directory),JSON.stringify(row,null,2)+'\n',{flag:'wx'});
 const updated=historyOf([...earlier,row]);
 writeFileSync(new URL('memory.json',import.meta.url),JSON.stringify(updated,null,2)+'\n');
 const action=o=>o.next_actions[0]?.label??o.next_actions[0]?.type??'空';
 console.log(id,p.query,actual.label,action(row.base),'→',action(row.personal),'记忆数',updated.length,proof||'请复核');
 if(!proof)throw Error('后置条件未确认');
 return after;
}
