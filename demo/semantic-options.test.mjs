import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cases} from '../evaluation/dependency-cases.mjs';
import {allFeatures,bindSignals,checkedSignals,featuresFor,semanticInput} from './semantic-options.mjs';
import {predict,prepare} from './engine.mjs';
import {systemPrompt} from './model.mjs';
import {toAgent2} from './agent2.mjs';

const {frames,appProfiles,installedApps}=cases()[0];
const config={appProfiles,installedApps,semanticFusion:'grounded'};
const last=frames.at(-1);
const signals={source:{app:'a1',last:{visible:['消息']}},current:{regions:[{zone:'middle',tap:['搜索']}]}};
const order=prepare(frames,[],config).foregroundState.pool.slice(-3).reverse().map(a=>a.app_id);
const answer=(fields={})=>({model:'fixture',proposal:{task:'message_review',stage:'browsing',intent:'check_messages',
  task_support:'supported',intent_support:'inferred',actions:[],destination:{order},...fields}});

test('开关相互独立，旧提示、原分支和候选不变',()=>{
  const original=systemPrompt('llm_final');
  assert.equal(createHash('sha256').update(original).digest('hex'),
    '9b64ff8fb3adfab4f028874bf72af01cbdea44e20ac0422609e332f6e855c6e0');
  assert.equal(featuresFor({semanticFeatures:{input:false}}),null);
  assert.throws(()=>featuresFor({semanticFeatures:{reasoning:1}}));
  assert.throws(()=>featuresFor({semanticFeatures:{learning:true}}));
  const ctx={prefix:[{seq:5,action:{source:'hit_test',type:'tap',target:'分享',zone:'bottom'}}]};
  const branch={key:'x',via:'a',transition:'new',goal:'继续对话',type:'chat'};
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
  assert.equal(p.branches[0].goal,'继续对话');
  assert.doesNotMatch(systemPrompt('llm_final',{reasoning:true}),/message_review/);
  assert.match(systemPrompt('llm_final',{vocabulary:true}),/message_review/);
  assert.doesNotMatch(systemPrompt('llm_final',{vocabulary:true}),/task_support/);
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
  assert.equal(toAgent2(plain.output).semantic.recognition,undefined);
  assert.deepEqual(ablated.output,enhanced.output);
  const a=toAgent2(enhanced.output);
  assert.equal(a.meta.app_rank_source,'model');
  assert.deepEqual(a.semantic.app_forecast.destinations.map(x=>x.app_id),order);
  assert.equal(a.semantic.current_task.action,'read');
  assert.equal(a.semantic.current_task.object_type,'messages');
  assert.equal(a.semantic.intent.type,'check_messages');
  assert.deepEqual(a.semantic.recognition.intent,{status:'inferred',mapping:'mapped'});
  assert.doesNotMatch(JSON.stringify(a),/private-|task_support|observations/);
});

test('阶段独立、无法分类与证据不足分开，词表关闭后不可越界',async()=>{
  const call=async()=>answer({task:null,stage:'editing',intent:'other',intent_support:'unsupported'});
  const {semantic:s}=toAgent2((await predict(frames,[],call,config)).output);
  assert.deepEqual(s.recognition,{task:{status:'insufficient'},intent:{mapping:'unmapped'},stage:'editing'});
  const run=await predict(frames,[],call,{...config,semanticFeatures:{reasoning:true}});
  assert.equal(toAgent2(run.output).semantic.recognition.stage,null);
  const bad=await predict(frames,[],async()=>answer({actions:['out_of_bounds']}),config);
  assert.equal(bad.ranking.semantic_invalid,true);
  assert.equal(bad.ranking.source,'model');
  assert.equal(toAgent2(bad.output).semantic.current_task,null);
  assert.equal(toAgent2(bad.output).semantic.recognition,undefined);
});

