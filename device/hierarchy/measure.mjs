import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {prepare,assembleBase} from '../../demo/engine.mjs';
import {localProposal,finalizePrediction} from '../../demo/refine.mjs';
import {hierarchicalPrediction,learnBehavior,learnTrajectory,phasePrediction,category} from '../../demo/hierarchy.mjs';
import {load as prior,paired} from '../memory/experiment.mjs';
import {load} from '../feedback/experiment.mjs';
import {owner} from '../feedback/plan.mjs';
import {sleep} from '../bridge.mjs';
import {ts,planTarget,tapFact} from '../probe.mjs';

const validation=process.argv.includes('--validation');
const dir=new URL(validation?'validation/':'./',import.meta.url);
const file=path=>new URL(path,dir);
const write=(path,data)=>writeFileSync(file(path),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
for(const dir of ['predictions/','records/'])mkdirSync(file(dir),{recursive:true});
const known=[...prior(),...load(),...load(new URL('../feedback/followup/records/',import.meta.url))];
const learn=validation?learnTrajectory:learnBehavior;
const h=known.filter(r=>r.audit.verified).map(r=>learn(r.frames,r.actual,r.audit));
assert.equal(h.length,36);assert(h.every(r=>r?.behavior));
if(!existsSync(file('memory.json')))write('memory.json',h);
assert.deepEqual(JSON.parse(readFileSync(file('memory.json'))),h);
export const done=id=>existsSync(file('records/'+id+'.json'));
function score(ctx,o,key,b){
 const c=ctx.options.find(c=>c.target_id===key&&c.type==='tap');
 const rank=o.next_actions.findIndex(a=>a.type==='tap'&&a.target_id===key&&a.object_id===c.object_id&&a.operation===c.operation)+1;
 return {rank:rank||null,behavior:(o.next_behavior?.type??category(o.next_actions[0]))===b};
}
export async function measure(d,view,frames,plan,verify,wait=800){
 const {id,scene}=plan;
 assert(!done(id)&&!existsSync(file('predictions/'+id+'.json')));
 const fs=structuredClone(frames);
 for(const f of fs)f.context.user_ref=owner;
 const key=planTarget(view,plan.label,plan.entity), actual=tapFact(view,key);
 const ctx=prepare(fs,h),observed_at=ctx.last.available_at;
 assert(h.every(m=>m.verified_at<observed_at));
 assert.equal(ctx.v.id,view.input.id);assert(Object.keys(ctx.v.targets).length>=2);
 const input_hash=createHash('sha256').update(JSON.stringify(fs)).digest('hex');
 const clean=structuredClone(fs);for(const f of clean)delete f.context.user_ref;
 const blank=prepare(clean,[]);
 assert.deepEqual(blank.payload,ctx.payload);
 const fast=localProposal(blank),shared=fast?
  {raw:assembleBase(blank,fast),model:'local',model_ms:0}:await paired(fs,h);
 const {model,model_ms,raw}=shared;
 const before=finalizePrediction(ctx,raw,h),after=(validation?phasePrediction:hierarchicalPrediction)(ctx,raw,h);
 const pre={input_hash,predicted_at:ts(),model,model_ms,raw,before,after};
 assert(performance.now()-view.o.stamp<12000,'控件树超时');
 write('predictions/'+id+'.json',pre);
 await sleep(110);
 const eventAt=ts(),receipt=await d.act('tap',{target:view.nodes[key].ref});
 let follow=await d.observe(wait);
 if(!verify(follow))follow=await d.observe(1050);
 const verified=!!verify(follow),audit={tap_at:eventAt,verified_at:ts(),verified,receipt_id:receipt.id,
   execution_status:receipt.execution_status,proof:plan.proof,tree_ms:view.o.elapsed};
 const gold_behavior=category(ctx.options.find(c=>c.target_id===key));
 const scores={before:score(ctx,before,key,gold_behavior),after:score(ctx,after,key,gold_behavior)};
 write('records/'+id+'.json',{id,scene,phase:validation?'validation':undefined,frames:fs,observed_at,actual,...pre,audit,scores,gold_behavior});
 console.log(id,scene,verified?'已核验':'未核验',gold_behavior,[category(before.next_actions[0]),after.next_behavior?.type],
   [scores.before.rank,scores.after.rank],after.next_behavior?.basis);
 return {after:follow,actual,eventAt,verified};
}
