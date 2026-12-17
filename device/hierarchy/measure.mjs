import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {prepare,assembleBase} from '../../demo/engine.mjs';
import {localProposal,finalizePrediction} from '../../demo/refine.mjs';
import {hierarchicalPrediction,learnBehavior,learnTrajectory,phasePrediction,category} from '../../demo/hierarchy.mjs';
import {load as prior,paired} from '../memory/experiment.mjs';
import {load} from '../feedback/experiment.mjs';
import {sleep} from '../bridge.mjs';
import {ts,planTarget,tapFact} from '../probe.mjs';
import {captureFrames,observeTap} from './capture.mjs';

function frozenHistory(validation){
  const known=[...prior(),...load(),...load(new URL('../feedback/followup/records/',import.meta.url))];
  const learn=validation?learnTrajectory:learnBehavior;
  const history=known.filter(r=>r.audit.verified).map(r=>learn(r.frames,r.actual,r.audit));
  assert.equal(history.length,36);
  assert(history.every(r=>r?.behavior));
  return history;
}

function score(ctx,output,key,behavior){
  const c=ctx.options.find(c=>c.target_id===key&&c.type==='tap');
  const rank=output.next_actions.findIndex(a=>a.type==='tap'&&a.target_id===key&&
    a.object_id===c.object_id&&a.operation===c.operation)+1;
  return {rank:rank||null,behavior:(output.next_behavior?.type??category(output.next_actions[0]))===behavior};
}

// Both policies consume exactly one raw prediction. Target and verification
// callbacks remain in the caller, outside the prediction boundary.
async function predictBoth(frames,ctx,history,policy){
  const input_hash=createHash('sha256').update(JSON.stringify(frames)).digest('hex');
  const clean=structuredClone(frames);
  for(const f of clean)delete f.context.user_ref;
  const blank=prepare(clean,[]);
  assert.deepEqual(blank.payload,ctx.payload);
  const local=localProposal(blank);
  const {raw,model,model_ms}=local
    ?{raw:assembleBase(blank,local),model:'local',model_ms:0}
    :await paired(frames,history);
  const before=finalizePrediction(ctx,raw,history),after=policy(ctx,raw,history);
  return {input_hash,predicted_at:ts(),model,model_ms,raw,before,after};
}

export function createMeasurement(validation,dir=new URL(validation?'validation/':'./',import.meta.url)){
  const file=path=>new URL(path,dir);
  const write=(path,data)=>writeFileSync(file(path),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  const done=id=>existsSync(file('records/'+id+'.json'));
  for(const folder of ['predictions/','records/'])mkdirSync(file(folder),{recursive:true});
  const history=frozenHistory(validation);
  if(!existsSync(file('memory.json')))write('memory.json',history);
  assert.deepEqual(JSON.parse(readFileSync(file('memory.json'))),history);
  const policy=validation?phasePrediction:hierarchicalPrediction;

  async function measure(d,view,frames,plan,verify,wait=800){
    const {id,scene}=plan;
    const prediction='predictions/'+id+'.json';
    assert(!done(id)&&!existsSync(file(prediction)));
    const frozen=captureFrames(frames);
    const key=planTarget(view,plan.label,plan.entity),actual=tapFact(view,key);
    const ctx=prepare(frozen,history),observed_at=ctx.last.available_at;
    assert(history.every(m=>m.verified_at<observed_at));
    assert.equal(ctx.v.id,view.input.id);
    assert(Object.keys(ctx.v.targets).length>=2);

    const pre=await predictBoth(frozen,ctx,history,policy);
    assert(performance.now()-view.o.stamp<12000,'控件树超时');
    write(prediction,pre);
    await sleep(110);
    const eventAt=ts(),receipt=await d.act('tap',{target:view.nodes[key].ref});
    const {after:follow,verified}=await observeTap(d,wait,verify);
    const audit={tap_at:eventAt,verified_at:ts(),verified,receipt_id:receipt.id,
      execution_status:receipt.execution_status,proof:plan.proof,tree_ms:view.o.elapsed};

    const {before,after}=pre;
    const gold_behavior=category(ctx.options.find(c=>c.target_id===key));
    const scores={before:score(ctx,before,key,gold_behavior),after:score(ctx,after,key,gold_behavior)};
    write('records/'+id+'.json',{id,scene,phase:validation?'validation':undefined,
      frames:frozen,observed_at,actual,...pre,audit,scores,gold_behavior});
    console.log(id,scene,verified?'已核验':'未核验',gold_behavior,[category(before.next_actions[0]),after.next_behavior?.type],
      [scores.before.rank,scores.after.rank],after.next_behavior?.basis);
    return {after:follow,actual,eventAt,verified};
  }
  return {done,measure};
}

// Preserve the original script API while keeping imports free of archive writes.
let session;
export function startMeasurement(){
  return session??=createMeasurement(process.argv.includes('--validation'));
}
export const done=id=>startMeasurement().done(id);
export const measure=(...args)=>startMeasurement().measure(...args);
