import {readFileSync,existsSync,appendFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {assembleBase,prepare,predict} from '../demo/engine.mjs';
import {isCurrent} from '../replay/chain.mjs';
import {invokeLegacy} from '../demo/model.mjs';
import {catalog,prefix} from './unseen-cases.mjs';

const cache=new URL('./unseen-replies.jsonl',import.meta.url);
const load=()=>readFileSync(cache,'utf8').trim().split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s));

export function replies(){
  const records=load();
  const index=new Map(records.map(r=>[r.key,r]));
  assert.equal(records.length,index.size);
  const specs=catalog();
  assert.equal(index.size,specs.length);
  for(const {key} of specs)assert.ok(index.get(key)?.model==='deepseek-flash');
  return index;
}

async function infer(frames) {
  for(let attempt=0;;attempt++){
    const start=performance.now();
    try{
      const {output,model}=await invokeLegacy(frames.map(f=>({...f,context:{
        foreground_app_id:f.context.foreground_app_id}})),[]);
      return {output,model,ms:Math.round(performance.now()-start)};
    }catch(e){
      if(attempt>=2 || !/429|已有推理请求|连接失败|重试|HTTP 5|timeout/i.test(e.message))throw e;
      await pause(2000*(attempt+1));
    }
  }
}

// Store only the proposal fields used by the unchanged predictor, no free text.
async function capture(spec){
  const frames=prefix(spec),ctx=prepare(frames);
  const {output:p,model,ms}=await infer(frames);
  assert.ok(model==='deepseek-flash' && isCurrent(p,ctx.last) && !p.basis);
  const actions=p.next_actions.map(a=>ctx.options.find(c=>c.type===a.type &&
    c.operation===a.operation && c.target_id===a.target_id && c.object_id===a.object_id)?.key);
  assert.ok(actions.every(Boolean));
  const task=p.current_task;
  const proposal={task:task?.task_type??null,stage:task?.stage??null,
    intent:p.user_intents[0]?.intent_type??null,actions,branch:p.next_tasks[0]?.id??null,
    entity:Object.keys(ctx.objects).find(k=>ctx.objects[k]===task?.object?.id)};
  const project=async output=>{
    const r=await predict(frames,[],async()=>({output,model}));
    return [r.fusion,r.output.current_task?.task_type,r.output.current_task?.stage,
      r.output.user_intents[0]?.intent_type,r.output.next_actions.map(a=>[a.type,a.operation,a.target_id])];
  };
  assert.deepEqual(await project(assembleBase(ctx,proposal)),await project(p));
  return {key:spec.key,model,ms,proposal};
}

if(import.meta.main){
  if(process.argv[2]!=='--capture') throw Error('Use --capture to call the configured local model service');
  const present=new Set(existsSync(cache)?load().map(r=>r.key):[]);
  for(const spec of catalog()){
    if(present.has(spec.key))continue;
    const row=await capture(spec);
    appendFileSync(cache,JSON.stringify(row)+'\n');
    present.add(spec.key);
    if(present.size%10===0)console.log('Captured',present.size);
  }
  console.log('Frozen independent payloads',replies().size);
}
