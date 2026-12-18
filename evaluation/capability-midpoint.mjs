// Observation adapter only. References never enter V8 predict() or its cache key.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,existsSync,appendFileSync} from 'node:fs';
import {predict,prepare,engineVersion} from '../demo/engine.mjs';
import {invoke,systemPrompt,model} from '../demo/model.mjs';
import {localProposal} from '../demo/refine.mjs';

export const digest=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
const root=new URL('./cache/capability/',import.meta.url);
const file=(dataset,name)=>new URL(dataset+'/'+name,root);
const read=f=>existsSync(f)?readFileSync(f,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse):[];
export const midpoints=dataset=>read(file(dataset,'midpoints.jsonl'));
export const replies=dataset=>new Map(read(file(dataset,'predictions.jsonl')).map(r=>[r.key,r]));
const rrActions={CLICK:'tap',SWIPE:'swipe',TYPE:'edit',PRESS_BACK:'back',PRESS_ENTER:'submit',PRESS_HOME:'home'};

const fingerActions={click:'tap',long_click:'long_press',type:'edit',scroll:'scroll',press_home:'home',press_recent:'recent',press_back:'back',wait:'wait'};
export const cohort=dataset=>midpoints(dataset).filter(r=>r.N>=2&&!r.excluded&&(dataset==='act2'||r.split==='test'));

// Segment wall clocks are used for chronological replay only. No per-action
// clock is present. A constant timestamp avoids inventing durations.
export function framesFor(dataset,{steps,rawActions,N},owner,session,personalization){
  assert.equal(steps.length,Math.floor(N/2));
  assert.equal(rawActions.length,steps.length);
  assert.ok(steps.length>0&&steps.length<=32);
  const timestamp='2000-01-01T00:00:00.000Z';
  return steps.map((description,i)=>{
    const rr=dataset==='act2';
    const action=rawActions[i].split('[')[0];
    const type=(rr?rrActions:fingerActions)[action];
    assert.ok(type);
    if(rr)assert.ok(description.includes(', to '));
    const label=rr?description.split(', to ')[0]:description;
    assert.ok(label?.trim());
    return {schema_version:1,session,seq:i+1,revision:0,kind:'user_action',
      event_at:timestamp,available_at:timestamp,action:{type,label},current_view:null,
      system_actions:[],context:{user_ref:owner,personalization}};
  });
}
export function item(dataset,row,personalization=true){
  const frames=framesFor(dataset,row,row.user,dataset+'-'+row.seq,personalization);
  const ctx=prepare(frames);
  assert.ok(!ctx.request&&!localProposal(ctx)&&!ctx.v&&ctx.payload.memory.length===0);
  assert.equal(ctx.payload.trajectory.length,frames.length);
  const key=digest([engineVersion,model,systemPrompt(),ctx.payload]);
  return {frames,key};
}

export async function infer(frames,key,prior){
  const started=performance.now();
  let reply;
  const run=await predict(frames,[],async payload=>{
    assert.equal(digest([engineVersion,model,systemPrompt(),payload]),key);
    reply=prior??await invoke(payload);
    return reply;
  });
  const output=run.output;
  return {key,model:run.model,proposal:reply.proposal,ms:Math.round(performance.now()-started),
    intent:output.user_intents[0]?.intent_type??null,goal:output.user_intents[0]?.goal??null,
    task:output.current_task?.task_type??null,stage:output.current_task?.stage??null};
}

async function capture(dataset){
  assert.ok(process.env.DEEPSEEK_API_KEY&&engineVersion===8);
  const rows=cohort(dataset);
  assert.ok(rows.length>0);
  const jobs=new Map(),old=replies(dataset);
  for(const row of rows){
    const {key,frames}=item(dataset,row);
    if(!old.has(key))jobs.set(key,frames);
  }
  console.log({dataset,n:rows.length,pending:jobs.size});
  const queue=jobs.entries();
  let done=0,errors=0;
  async function worker(){
    for(const [key,frames] of queue){
      let r;
      try{r=await infer(frames,key);}
      catch(e){
        if(/HTTP 4(?!29)|配置/.test(e.message)||++errors>10)throw Error('Upstream or validation errors');
        r={key,error:e.name,model,intent:null,goal:null,task:null,stage:null};
      }
      appendFileSync(file(dataset,'predictions.jsonl'),JSON.stringify(r)+'\n');
      if(++done%100===0||done===1)console.log({done,errors});
    }
  }
  await Promise.all(Array.from({length:10},worker));
  console.log({done,errors});
}
if(import.meta.main){
  const [dataset,flag]=process.argv.slice(2);
  assert.ok(['act2','finger'].includes(dataset)&&flag==='--capture');
  await capture(dataset);
}

