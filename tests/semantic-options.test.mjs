import { present } from '../demo/delivery/output.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import routingExample from './fixtures/dependency.json' with {type:'json'};
import { allFeatures, featuresFor } from '../demo/runtime/options.mjs';
import { bindSignals, checkedSignals, semanticInput } from '../demo/context/signals.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { prepare } from '../demo/runtime/prepare.mjs';
import {systemPrompt} from '../demo/context/prompt.mjs';
import {toAgent2} from '../demo/agent2.mjs';
import {primaryCases} from './fixtures/cases.mjs';

const {frames,appProfiles,installedApps}=structuredClone(routingExample);
const config={appProfiles,installedApps,semanticFusion:'grounded'};
const last=frames.at(-1);
const signals={source:{app:'a1',last:{visible:['消息']}},current:{regions:[{zone:'middle',tap:['搜索']}]}};
const order=prepare(frames,[],config).foregroundState.pool.slice(-3).reverse().map(a=>a.app_id);
const answer=(fields={})=>({model:'fixture',proposal:{task:'message_review',stage:'browsing',intent:'check_messages',
  task_support:'supported',intent_support:'inferred',evidence:[last.seq],actions:[],destination:{order},...fields}});

test('各模式都使用组合意图，词表和观测开关独立，不把候选分支的推测目标发给模型',()=>{
  const original=systemPrompt('llm_final');
  assert.match(original, /intents.*description、action、object_type/);
  assert.match(original, /"task_support"/);
  const real=prepare(primaryCases[0].frames);
  assert.ok(real.branches.length && real.branches.every(b=>b.via && !('goal' in b)));
  assert.ok(real.payload.branches.length);
  assert.ok(real.payload.branches.every(b=>!('goal' in b) && !('type' in b)));
  assert.equal(featuresFor({semanticFeatures:{input:false}}),null);
  assert.throws(()=>featuresFor({semanticFeatures:{reasoning:1}}));
  assert.throws(()=>featuresFor({semanticFeatures:{learning:true}}));
  const ctx={prefix:[{seq:5,action:{source:'hit_test',type:'tap',target:'分享',zone:'bottom'}}]};
  const branch={key:'x',via:'a',transition:'new'};
  const p={branches:[branch],app_choices:[{id:'a'}]};
  assert.equal(semanticInput(p,ctx,null,signals),p);
  const i=semanticInput(p,ctx,{input:true},signals);
  assert.deepEqual(i.observations.executed,[{seq:5,action:'tap',target:'分享',zone:'bottom'}]);
  assert.deepEqual(i.branches,[branch]);
  assert.equal(systemPrompt('llm_final',{input:true}),original);
  const r=semanticInput(p,ctx,{reasoning:true},signals);
  assert.equal(r.observations,undefined);
  assert.deepEqual(r.branches,[{key:'x',via:'a',transition:'new'}]);
  assert.deepEqual(r.app_choices,p.app_choices);
  assert.deepEqual(p.branches,[branch]);
  assert.match(original,/message_review/);
  assert.doesNotMatch(systemPrompt('llm_final',{reasoning:true}),/message_review=/);
  assert.match(systemPrompt('llm_final',{vocabulary:true}),/message_review=/);
  assert.match(systemPrompt('llm_final',{vocabulary:true}),/task_support/);
});

test('校验用户、会话、截点和来源，拒绝过期或跨应用观测',async t=>{
  const e=bindSignals(last,signals);
  assert.deepEqual(checkedSignals(frames,e),signals);
  const call=t.mock.fn();
  for(const key of ['owner','session','seq','revision','as_of','foreground','view']){
    await assert.rejects(predict(frames,[],call,{...config,observation:{...e,[key]:'mismatch'}}),/截点/);
  }
  for(const bad of [{source:{app:'a4'}},{labels:['消息']},{current:{raw:'text'}}])
    assert.throws(()=>checkedSignals(frames,bindSignals(last,bad)),/截点/);
  assert.equal(call.mock.callCount(),0);
});

test('增强模式只调一次，候选与先验完全一致，Agent 2 仅接收受控语义',async()=>{
  const queries=[];
  const call=async(payload,features)=>{
    queries.push({payload,features});
    return answer({goal:'private-text',why:'private-memory'});
  };
  const plain=await predict(frames,[],call,{...config,semanticFusion:'llm_final'});
  const observation=bindSignals(last,signals);
  const enhanced=await predict(frames,[],call,{...config,observation});
  const ablated=await predict(frames,[],call,{...config,observation,semanticFusion:'llm_final',semanticFeatures:allFeatures});
  assert.equal(queries.length,3);
  assert.deepEqual(queries[1],queries[2]);
  assert.deepEqual(queries[1].features,allFeatures);
  assert.deepEqual(queries[0].payload.app_choices,queries[1].payload.app_choices);
  assert.deepEqual(queries[0].payload.app_prior,queries[1].payload.app_prior);
  assert.equal(queries[0].payload.observations,undefined);
  assert.deepEqual(queries[1].payload.observations.signals,signals);
  assert.equal(plain.output.current_task,null);
  assert.equal(toAgent2(present(plain.output)).semantic.scene.task_type,null);
  assert.deepEqual(ablated.output,enhanced.output);
  const a=toAgent2(present(enhanced.output));
  assert.equal(enhanced.output.foreground_forecast.rank_source,'model');
  assert.deepEqual(a.semantic.next_app.app_ids,order);
  assert.equal(a.semantic.scene.task_type,'message_review');
  const [choice] = a.semantic.intent.candidates;
  assert.equal(choice.action,'read');
  assert.equal(choice.object_type,'message');
  assert.equal(choice.support,'inferred');
  assert.doesNotMatch(JSON.stringify(a),/private-|task_support|observations/);
});

test('阶段独立、无法分类与证据不足分开，词表关闭后不可越界',async()=>{
  const call=async()=>answer({task:null,stage:'editing',intent:'other',intent_support:'unsupported'});
  const {output:s}=await predict(frames,[],call,config);
  assert.deepEqual(s.semantic_state,{task:{status:'insufficient'},intent:{mapping:'unmapped'},stage:'editing'});
  const run=await predict(frames,[],call,{...config,semanticFeatures:{reasoning:true}});
  assert.equal(present(run.output).scene.stage,null);
  const bad=await predict(frames,[],async()=>answer({actions:['out_of_bounds']}),config);
  assert.equal(bad.ranking.semantic_invalid,true);
  assert.equal(bad.ranking.source,'model');
  assert.equal(present(bad.output).scene.task_type,null);
  assert.equal(bad.output.semantic_state,undefined);
});

test('无效或缺失引用不补当前帧，不把无证据识别投影为直接支持', async () => {
  for (const evidence of [undefined, [], [9999], 'unknown']) {
    const {output} = await predict(frames, [], async () => answer({
      evidence, task_support:'supported', intent_support:'supported'
    }), config);
    assert.deepEqual(output.current_task.evidence, []);
    assert.deepEqual(output.user_intents[0].evidence, []);
    const recognition = output.semantic_state;
    assert.equal(recognition.task.status, 'insufficient');
    assert.equal(recognition.intent.status, 'insufficient');
  }
  const {output} = await predict(frames, [], async () => answer({
    evidence:[last.seq, 9999, last.seq], intent_support:'supported'
  }), config);
  assert.deepEqual(output.current_task.evidence, [last.seq]);
  assert.equal(toAgent2(present(output)).semantic.intent.candidates[0].support, 'inferred');
});

test('当前任务起点之前的事件只支持意图，不自动绑定到当前任务', async () => {
  const {output} = await predict(frames, [], async () => answer({
    start:last.seq, evidence:[frames[0].seq], intent_support:'supported'
  }), config);
  assert.deepEqual(output.current_task.evidence, []);
  const recognition = output.semantic_state;
  assert.equal(recognition.task.status, 'insufficient');
  assert.equal(recognition.intent.status, 'inferred');
});

test('首选路线入口只确定步骤，未知目标不会被改写为已识别的意图', async () => {
  const item = primaryCases.find(c => c.id === 'group-cold');
  const {output} = await predict(item.frames, [], async () => answer({
    task:'place_lookup', intent:'other', stage:'details', evidence:[42],
    intent_support:'supported', actions:['r1']
  }), {semanticFusion:'grounded'});
  assert.equal(output.user_intents[0].intent_type, 'other');
  assert.equal(output.next_tasks.length, 0);
  assert.equal(output.next_actions[0].operation, 'view_routes');
  const recognition = output.semantic_state;
  assert.equal(recognition.task.status, 'supported');
  assert.equal(recognition.intent.mapping, 'unmapped');
  assert.equal(toAgent2(present(output)).semantic.intent.primary_rank, null);
});
