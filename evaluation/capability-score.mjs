// Offline scoring. No labels are available to the prediction callback.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {cohort,digest,item,replies,infer} from './capability-midpoint.mjs';
import {intents,tasks,stages} from '../demo/vocabulary.mjs';
import {engineVersion,learnVerifiedMemory,prepare} from '../demo/engine.mjs';
import {eligibleHistory} from '../demo/habits.mjs';
import {model,systemPrompt} from '../demo/model.mjs';

const path=name=>new URL('./capability-'+name+'.json',import.meta.url);
const read=name=>JSON.parse(readFileSync(path(name)));
const pct=(a,b)=>b?+(100*a/b).toFixed(6):null;
const unique=items=>new Set(items).size;
const count=(rows,fn)=>rows.filter(fn).length;
const frequencies=values=>Object.fromEntries([...Map.groupBy(values,x=>x)].map(([k,g])=>[k,g.length]));
const score=(tp,fp,fn)=>pct(2*tp,2*tp+fp+fn);

// A missing prediction is a false negative. The macro denominator is the set
// of reference classes with support in the slice, never the model's classes.
export function classify(rows,truth,predicted){
  const table={};
  let total=0;
  for(const label of [...new Set(rows.map(r=>r[truth]))].sort()){
    const support=count(rows,r=>r[truth]===label);
    const tp=count(rows,r=>r[truth]===label&&r[predicted]===label);
    const fp=count(rows,r=>r[truth]!==label&&r[predicted]===label);
    const fn=support-tp;
    table[label]={support,tp,fp,fn,f1:score(tp,fp,fn)};
    total+=2*tp/(2*tp+fp+fn);
  }
  return {n:rows.length,correct:count(rows,r=>r[truth]===r[predicted]),macro_f1:pct(total,Object.keys(table).length),classes:table};
}
export function factScore(rows,omitApp=false){
  let tp=0,fp=0,fn=0,observed=0;
  for(const {facts} of rows){
    const [ref,pred]=facts.map(list=>{
      assert.equal(unique(list),list.length);
      return omitApp?list.filter(f=>f!=='app'):list;
    });
    if(ref.length)observed++;
    const same=pred.filter(f=>ref.includes(f)).length;
    tp+=same;fp+=pred.length-same;fn+=ref.length-same;
  }
  return {n:rows.length,with_reference:observed,tp,fp,fn,precision:pct(tp,tp+fp),recall:pct(tp,tp+fn),micro_f1:score(tp,fp,fn)};
}
export function paired(rows){
  const on=classify(rows,'label','intent'),off=classify(rows,'label','off');
  const gain=count(rows,r=>r.intent===r.label&&r.off!==r.label);
  const loss=count(rows,r=>r.intent!==r.label&&r.off===r.label);
  return {on,off:off.macro_f1,gain_pp:rows.length?+(on.macro_f1-off.macro_f1).toFixed(6):null,
    changed:count(rows,r=>r.intent!==r.off),gain,loss};
}
function summary(rows){
  const covered=rows.filter(r=>r.label),facts=rows.filter(r=>r.facts);
  const templates=[...new Map(covered.map(r=>[r.pairKey,r])).values()];
  return {n:rows.length,users:unique(rows.map(r=>r.user)),requests:unique(rows.map(r=>r.key)),
    goals:unique(rows.map(r=>r.goalKey)),failures:count(rows,r=>r.error),
    empty:count(rows,r=>r.intent==null),other:count(rows,r=>r.intent==='other'),
    mapped_users:unique(covered.map(r=>r.user)),coverage_pct:pct(covered.length,rows.length),
    mapped_empty:count(covered,r=>r.intent==null),mapped_other:count(covered,r=>r.intent==='other'),
    mapped_predictions:frequencies(covered.map(r=>r.intent)),memory:paired(covered),
    unique_input_goal:paired(templates).on,
    facts:factScore(facts),facts_excluding_app:factScore(facts,true),
    unique_mapped_facts:factScore(templates),
    mapped_facts:factScore(covered)};
}
function scene(rows){
  const marked=rows.filter(r=>r.trueTask);
  const hits=marked.filter(r=>r.trueTask===r.task&&r.trueStage===r.stage);
  return {n:marked.length,users:unique(marked.map(r=>r.user)),correct:hits.length,
    always_other_hits:count(marked,r=>r.trueTask==='other'&&r.trueStage==='other'),
    specific_task_hits:count(hits,r=>r.task!=='other'),pct:pct(hits.length,marked.length),
    task:classify(marked,'trueTask','task'),stage:classify(marked,'trueStage','stage')};
}

async function replay(dataset){
  const cache=replies(dataset),rows=cohort(dataset);
  const users=Map.groupBy(rows,r=>r.user);
  const used=new Set(),outputs=[];
  for(const events of users.values()){
    let last=-Infinity;
    for(const row of events){
      assert.ok(row.t>=last);last=row.t;
      const on=item(dataset,row,true),off=item(dataset,row,false);
      assert.equal(on.key,off.key);
      const reply=cache.get(on.key);
      assert.equal(reply?.model,model,'Missing frozen reply or wrong model');
      used.add(on.key);
      const play=async ({frames,key})=>reply.error?reply:infer(frames,key,reply);
      const a=await play(on),b=await play(off);
      for(const field of ['intent','goal','task','stage'])assert.equal(a[field],reply[field]);
      outputs.push({row,key:on.key,a,b});
      // Neither dataset contains a verified page/control receipt. Check V8
      // itself rejects a write. Predicted intents alone are not receipts.
      assert.equal(eligibleHistory(prepare(on.frames),[]),null);
      assert.equal(learnVerifiedMemory(on.frames,null,null),null);
    }
  }
  assert.equal(used.size,cache.size);
  return outputs;
}

async function evaluate(dataset){
  const outputs=await replay(dataset);
  const labels=read(dataset==='finger'?'finger-labels':'rr-labels');
  const byGoal=new Map(),facts=read(dataset+'-facts');
  const blind=dataset==='finger'?read('scene-labels'):{};
  for(const [label,ids] of Object.entries(labels)){
    assert.ok(intents.has(label)&&label!=='other');
    for(const id of ids){assert.ok(!byGoal.has(id));byGoal.set(id,label);}
  }
  const used=new Set(),marked=new Set(),matched=new Set();
  const rows=outputs.map(({row,key,a,b})=>{
    const {user,split,goal,steps,rawActions}=row;
    const goalKey=digest(goal),pairKey=digest([key,goal]),label=byGoal.get(goalKey);
    if(label)matched.add(goalKey);
    const fid=digest([key,goal,a.goal]),sid=digest([steps,rawActions]);
    if(dataset==='finger'||label){assert.ok(facts[fid]);used.add(fid);}
    const [trueTask,trueStage]=blind[sid]??[];
    if(trueTask){assert.ok(tasks.has(trueTask)&&stages.has(trueStage));marked.add(sid);}
    return {user,split,key,goalKey,pairKey,label,intent:a.intent,off:b.intent,error:a.error,
      task:a.task,stage:a.stage,trueTask,trueStage,facts:facts[fid]};
  });
  assert.equal(matched.size,byGoal.size);
  assert.equal(used.size,Object.keys(facts).length);
  assert.equal(marked.size,Object.keys(blind).length);
  const by_user=[...Map.groupBy(rows,r=>r.user).values()].map((g,i)=>{
    const covered=g.filter(r=>r.label),s=scene(g),p=paired(covered);
    return {id:i+1,split:g[0].split,n:g.length,mapped:covered.length,correct:p.on.correct,
      macro_f1:p.on.macro_f1,off_macro_f1:p.off,scene_n:s.n,scene_hits:s.correct,
      facts:factScore(g.filter(r=>r.facts))};
  });
  return {overall:summary(rows),scene:scene(rows),eligible_memory_writes:0,distinct_on_off_inputs:0,
    splits:Object.fromEntries([...Map.groupBy(rows,r=>r.split)].map(([k,g])=>[k,summary(g)])),by_user};
}
if(import.meta.main){
  const flag=process.argv[2];
  assert.ok(['--check','--write'].includes(flag));
  const result={engineVersion,model,prompt:digest(systemPrompt()),unit:'percent',official_semantic_scores:false,
    finger:await evaluate('finger'),act2:await evaluate('act2')};
  if(flag==='--write')writeFileSync(path('semantic'),JSON.stringify(result,null,2)+'\n');
  else assert.deepEqual(result,read('semantic'));
  for(const d of ['finger','act2'])console.log(d,result[d].overall.memory.on);
}
