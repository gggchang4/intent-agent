import {test} from 'node:test';
import assert from 'node:assert/strict';
import {phoneHistory,phoneScores} from './phone.mjs';
import {records} from '../device/hierarchy/audit.mjs';
import {engineVersion,prepare,predict,forecast,learnVerifiedMemory} from '../demo/engine.mjs';
import {category} from '../demo/hierarchy.mjs';
import {focus,contextualPrediction} from '../demo/contextual.mjs';
import {phasePrediction} from '../demo/hierarchy.mjs';
import {eligibleHistory} from '../demo/habits.mjs';
import {canUseBehavior,canUsePrediction} from '../replay/chain.mjs';
const {full,initial}=phoneHistory();
const cases=records('validation/records/').filter(r=>r.audit.verified);
test('本地行为预判单独核对已验证点击，未覆盖的页面不猜按钮',()=>{
  const counts={};
  for(const r of cases){
    const p=forecast(r.frames),last=r.frames.at(-1);
    const gate={enabled:true,nowMs:0,deadlineMs:1};
    assert.equal(canUsePrediction(p,last,gate),false);
    if(!canUseBehavior(p,last,gate))continue;
    const actual=prepare(r.frames).options.find(c=>c.type===r.actual.type&&c.target_id===r.actual.target_id);
    assert.equal(category(actual),r.gold_behavior);
    assert.equal(p.next_behavior.type,r.gold_behavior);
    counts[r.gold_behavior]=(counts[r.gold_behavior]??0)+1;
  }
  assert.deepEqual(counts,{tab:3,input:4});
});
const change=cases.find(r=>contextualPrediction(prepare(r.frames,full),r.raw).basis.memory_gate);
test('实体只写入粗分类，结构化类型优先，未核验反馈不能学习',()=>{
  const entity={type:'地点',category:'医疗',name:'大学附属机构'};
  assert.equal(focus({entities:{e:entity}},{region:entity.name}),'health');
  const r=records().find(r=>r.audit.verified&&r.gold_behavior==='browse');
  const learned=learnVerifiedMemory(r.frames,r.actual,r.audit);
  assert.ok(learned.focus);
  assert.ok(!JSON.stringify(learned).includes(r.actual.region));
  assert.equal(learnVerifiedMemory(r.frames,r.actual,{...r.audit,verified:false}),null);
});
test('旧版记忆可复用，公开评测不替换 GUI 模型候选，传给模型的输入保持一致',async()=>{
  assert.ok(change);
  for(const r of cases){
    const before=prepare(r.frames,initial),ctx=prepare(r.frames,full);
    assert.deepEqual(contextualPrediction(before,r.raw),r.after);
    const response=await predict(r.frames,full,async payload=>{
      assert.deepEqual(payload,prepare(r.frames).payload);
      return {output:r.raw,model:'archived'};
    });
    assert.equal(response.engine_version,engineVersion);
    assert.deepEqual(response.output,contextualPrediction(ctx,r.raw));
    if(response.output.basis.memory_gate){
      const guard={enabled:true,nowMs:12,deadlineMs:15};
      assert.ok(canUsePrediction(response.output,ctx.last,guard));
      assert.ok(canUseBehavior(response.output,ctx.last,guard));
      const ref=phasePrediction(prepare(r.frames),r.raw,[]);
      delete response.output.basis.memory_gate;
      assert.deepEqual(response.output,ref);
    }
  }
});
test('不同场景、不同用户、延迟反馈、同一会话和重复回执不能凑出反证',()=>{
  const {frames,raw}=change;
  const votes=full.filter(r=>r.focus==='leisure'&&r.behavior.selected==='browse');
  assert.equal(votes.length,2);
  for(const part of [[votes[0],votes[0]],...[
    {owner:'other'},{verified_at:frames.at(-1).available_at},{focus:'health'},
    {session:votes[0].session},{behavior:{selected:'browse',offered:['browse']}}
  ].map(delta=>[votes[0],{...votes[1],...delta}])]){
    const h=[...initial,...part],ctx=prepare(frames,h);
    assert.deepEqual(contextualPrediction(ctx,raw),phasePrediction(ctx,raw));
  }
  const disabled=structuredClone(frames);
  disabled.at(-1).context.personalization=false;
  assert.deepEqual(contextualPrediction(prepare(disabled,full),raw),phasePrediction(prepare(disabled),raw));
});
test('相同截点重放计分，同时核对行为、控件和路线重排后的意图',()=>{
  const {behavior,button,details,routeChecks}=phoneScores();
  assert.equal(behavior.length,27);
  assert.equal(button.length,27);
  assert.equal(new Set(details.map(x=>x.id)).size,27);
  assert.ok(details.some(d=>d.gate));
  assert.equal(routeChecks.length,3);
});

const videos=cases.filter(r=>r.frames.length===2 && r.raw.current_task?.task_type==='video_watch' &&
  r.frames[0].action?.type==='edit' && r.frames[1].action?.type==='tap');
// Counterfactual replay keeps the same controls, history and model ranking.
function withCue(sample,suffix){
  const query=sample.frames[0].action.region;
  return JSON.parse(JSON.stringify(sample).replaceAll(query,query+' '+suffix));
}

test('明确否定排序时，个人习惯既不改排也不参与本次学习',()=>{
  assert.equal(videos.length,4);
  for(const original of videos){
    const p=contextualPrediction(prepare(original.frames,full),original.raw);
    assert.equal(p.basis.action,'family_rank');
    assert.equal(p.next_actions[0].label,'新发布');
    for(const suffix of ['不按最新发布','不想按最新发布','别按最新发布','排除最新发布']){
      const {frames,raw,actual,audit}=withCue(original,suffix);
      const result=contextualPrediction(prepare(frames,full),raw);
      assert.equal(result.basis.action,'model',suffix);
      assert.deepEqual(result.next_actions.map(a=>a.target_id),raw.next_actions.map(a=>a.target_id));
      assert.deepEqual(result.memory_evidence,[]);
      assert.equal(learnVerifiedMemory(frames,actual,audit),null);
    }
  }
});

test('明确指定排序时按查询选择，普通标题里的否定词不排除个人记忆',()=>{
  for(const original of videos){
    for(const [cue,label] of [['播放量最高','播放多'],['最新发布','新发布']]){
      const {frames,raw}=withCue(original,cue);
      const p=contextualPrediction(prepare(frames,full),raw);
      assert.equal(p.basis.action,'query_preference');
      assert.equal(p.next_actions[0].label,label);
      assert.deepEqual(p.next_actions[0].memory_refs,[]);
    }
    const {frames,raw,actual,audit}=withCue(original,'排除故障教学');
    assert.equal(contextualPrediction(prepare(frames,full),raw).basis.action,'family_rank');
    assert.ok(learnVerifiedMemory(frames,actual,audit));
  }
});

test('同一截点换用不同历史时，按钮证据仅在本次重排内共享',()=>{
  const original=videos[0],ctx=prepare(original.frames,full);
  const {s,records:past}=eligibleHistory(ctx,full);
  for(const label of ['新发布','播放多']){
    const button=ctx.options.find(o=>o.operation==='filter' && o.label===label);
    const [key]=[...s.choices].find(([,id])=>id===button.target_id);
    const history=past.filter(m=>m.selected===key);
    const out=contextualPrediction(ctx,original.raw,history);
    assert.equal(out.basis.action,'verified_habit');
    assert.equal(out.next_actions[0].label,label);
    const {frames,raw}=withCue(original,'别按'+label);
    assert.equal(contextualPrediction(prepare(frames,history),raw).basis.action,'model');
    assert.deepEqual(contextualPrediction(ctx,original.raw,[]),phasePrediction(prepare(original.frames),original.raw));
  }
});
