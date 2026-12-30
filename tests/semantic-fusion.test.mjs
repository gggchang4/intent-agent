import { observedTap } from './fixtures/executed.mjs';
import { intentVerb, intentObject } from '../demo/shared/vocabulary.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../demo/runtime/finalize.mjs';
import { assembleBase } from '../demo/prediction/decode.mjs';
import { forecast, prepare } from '../demo/runtime/prepare.mjs';
import { learnTransition as learnForegroundTransition } from '../demo/forecast/learning.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import {present} from '../demo/delivery/output.mjs';
import {fuseForeground} from '../demo/forecast/ranking/fusion.mjs';
import {toAgent2} from '../demo/agent2.mjs';
import {addedTasks,addedStages,addedIntents} from '../demo/shared/vocabulary.mjs';
import {pairedCases} from './fixtures/cases.mjs';
import {observed, share} from './fixtures/request-evidence.mjs';

const iso = ms => new Date(ms).toISOString();
const model = 'offline-stub';
const proposal = {task:'place_lookup', stage:'details', intent:'check_route', actions:[]};
const otherIntent = {...proposal, intent:'call_store'};
const otherStage = {...proposal, stage:'results'};

// The observed prefix is always A → B. Only the later receipt reveals A or C.
function trial(i, destination = 'A', tab) {
  const at = ms => iso(Date.UTC(2026, 0, 1) + i * 60000 + ms);
  const frame = (app, seq) => ({
    schema_version:1, session:'trial-'+i, seq, revision:0, kind:'state_change', action:null,
    event_at:at(seq*1000), available_at:at(seq*1000+50), context:{user_ref:'owner',foreground_app_id:app},
    system_actions:[], current_view:null
  });
  const a = frame('A',1), b = frame('B',2);
  b.current_view = {app_id:'B',app_build:'v1',window:'main',id:'entry',entities:{},targets:{}};
  const frames = [a,b];
  if (tab) {
    b.current_view.targets.tab = {operation:'tab',actions:['tap'],label:tab};
    const click = {type:'tap',app_id:'B',window:'main',view:'entry',target_id:'tab',match:'hdc_tree',label:tab};
    frames.push({...frame('B',3),kind:'user_action',action:click,current_view:{...b.current_view,id:'after'}});
  }
  const next = frame(destination,frames.length+1);
  const audit = {verified:true, receipt_id:'proof-'+i, predicted_at:at(frames.length*1000+200),
    verified_at:next.available_at, execution_status:'succeeded'};
  return {frames,next,audit};
}

function run(frames, foregroundHistory, choice = proposal, semanticFusion) {
  return predict(frames, [], async () => ({model,proposal:choice}), {foregroundHistory,semanticFusion});
}

const learn = ({frames,next,audit},prediction) => learnForegroundTransition(frames,next,audit,{prediction});
const baseline = (frames, foregroundHistory) => forecast(frames,{foregroundHistory}).foreground_forecast;

async function verifiedHistory(infer, controls = false) {
  const rows = [];
  for (let i = 0; i < 20; i++) {
    const second = i % 2 === 1;
    const t = trial(i,second ? 'C' : 'A',controls ? (second ? 'right' : 'left') : null);
    const result = await infer(t,second);
    const row = learn(t,result);
    assert.ok(row?.semantic);
    rows.push(row);
  }
  return rows;
}

const history = (alternative = otherIntent, controls = false) =>
  verifiedHistory((t, second) => run(t.frames, [], second ? alternative : proposal), controls);

for (const [mode,alternative,unused] of [['intent',otherIntent,'task'], ['task',otherStage,'intent']]) {
  test(mode+' 区分同路径的下一应用，另一维相同时单独使用它不改排序', async () => {
    const {frames} = trial(21);
    const rows = await history(alternative);
    const log = rows.flatMap(r => [
      {app:'A', user_ref:r.user_ref, s:r.s, t:r.t-2000},
      {app:'B', user_ref:r.user_ref, s:r.s, t:r.t-1000}, r
    ]);
    const prior = baseline(frames,log);
    assert.ok(prior.timing);
    for (const [choice,winner] of [[proposal,'A'],[alternative,'C']]) {
      const disabled = await run(frames,log,choice,'off');
      assert.deepEqual(disabled.output.foreground_forecast,prior);
      assert.deepEqual((await run(frames,log,choice,unused)).output,disabled.output);
      for (const setting of [mode,'joint',undefined]) {
        const {fusion,output} = await run(frames,log,choice,setting);
        assert.equal(fusion.reason,'applied');
        assert.equal(fusion.matched,10);
        assert.equal(fusion.comparison,10);
        const {destinations} = output.foreground_forecast;
        assert.equal(destinations[0].app_id,winner);
        assert.deepEqual(output,{...disabled.output, foreground_forecast:{...prior,destinations}});
      }
    }
  });
}

test('只用冻结任务和意图匹配，不读提案中的目标应用，不向模型泄漏去向历史', async () => {
  const t = trial(21);
  const log = await history();
  const ctx = prepare(t.frames);
  const result = await predict(t.frames,[],async payload => {
    assert.deepEqual(payload,ctx.payload);
    return {model,proposal};
  },{foregroundHistory:log});
  const prior = prepare(t.frames,[],{foregroundHistory:log});
  const raw = assembleBase(prior,proposal), out = assemble(prior,proposal);
  out.next_tasks = [{app_id:'unseen'}];
  out.next_actions = [{expected_foreground_app_id:'C'}];
  fuseForeground(prior,raw,out,{model});
  assert.deepEqual(out.foreground_forecast,result.output.foreground_forecast);
  assert.equal(out.foreground_forecast.destinations[0].app_id,'A');
  const row = learn(t,result);
  t.next.context.foreground_app_id = 'unseen';
  const changed = learn(t,result);
  assert.equal(changed.app,'unseen');
  assert.deepEqual(changed.semantic,row.semantic);
  assert.ok(!JSON.stringify(row.semantic).includes(proposal.intent));
});

test('已核验控件只计一次，明确请求和旧接口仍按原路径处理', async testContext => {
  const log = await history(otherIntent,true);
  const t = trial(21,'A','left');
  const prior = baseline(t.frames,log);
  assert.equal(prior.transition_evidence.source,'control');
  const result = await run(t.frames,log,otherIntent);
  assert.equal(result.fusion.reason,'observed_control');
  assert.deepEqual(result.output.foreground_forecast,prior);
  const old = learnForegroundTransition(t.frames,t.next,t.audit);
  assert.ok(old.transition && !old.semantic);
  assert.deepEqual(learn(t,result).transition,old.transition);

  const {frames} = pairedCases()[1];
  for (const f of frames) f.context.user_ref = 'owner';
  const options = observed(frames, share);
  assert.ok(prepare(frames, [], options).request);
  testContext.mock.method(globalThis,'fetch',() => assert.fail('明确请求不应调用远端模型'));
  const linked = await predict(frames,[],undefined,{foregroundHistory:log,...options});
  assert.equal(linked.model,'local');
  assert.equal(linked.fusion.reason,'explicit_request');
  assert.deepEqual(linked.output.foreground_forecast,baseline(frames,log));
});

test('学习要求输出与当前版本、语义及真实回执绑定，模型须在下一事件前完成', async () => {
  const t = trial(0);
  const result = await run(t.frames,[]);
  assert.ok(learn(t,result)?.semantic);
  assert.equal(learnForegroundTransition(t.frames,t.next,t.audit),null);
  for (const alter of [
    (t,p) => p.output.revision++,
    (t,p) => p.output.user_intents[0].intent_type = otherIntent.intent,
    (t,p) => p.output.current_task.stage = otherStage.stage,
    (t,p) => p.model = 'local',
    t => t.frames.at(-1).current_view.app_build = 'changed',
    t => t.audit.verified = false,
    t => t.audit.execution_status = 'failed',
    t => t.audit.receipt_id = '',
    t => t.audit.predicted_at = t.frames[0].available_at,
    t => t.audit.predicted_at = t.next.event_at,
    t => delete t.audit.verified_at,
    t => t.audit.verified_at = t.next.event_at,
    t => t.next.context.user_ref = 'stranger',
    t => t.next.seq++
  ]) {
    const [copy,p] = structuredClone([t,result]);
    alter(copy,p);
    assert.equal(learn(copy,p),null,String(alter));
  }
});

test('重复回执、重复或冲突会话、晚到和过期语义均不能改变路径排序', async () => {
  const rows = await history();
  const {frames} = trial(21);
  for (const alter of [
    r => delete r.semantic,
    (r,i,log) => r.semantic.receipt = log[i%2].semantic.receipt,
    (r,i) => r.s = 'session-'+(i%2),
    (r,i) => r.s = 'conflict-'+Math.floor(i/2),
    r => r.semantic.verified_at = frames[0].event_at,
    r => r.semantic.predicted_at = iso(r.t),
    r => r.user_ref = 'stranger',
    r => r.s = 'trial-21'
  ]) {
    const log = structuredClone(rows);
    log.forEach(alter);
    assert.deepEqual((await run(frames,log)).output.foreground_forecast,baseline(frames,log),String(alter));
  }
  const expired = trial(31*24*60).frames;
  assert.deepEqual((await run(expired,rows)).output.foreground_forecast,baseline(expired,rows));
});

test('无个人授权或缺失用户标识时兼容旧输出，版本变化不能沿用语义', async () => {
  const log = await history();
  for (const update of [f => delete f.context.user_ref, f => f.context.personalization = false]) {
    const t = trial(21);
    t.frames.forEach(update);
    const result = await run(t.frames,log);
    assert.ok(!Object.hasOwn(result,'fusion'));
    assert.deepEqual(result.output,(await run(t.frames,[])).output);
    assert.equal(learn(t,result),null);
  }
  const {frames} = trial(21);
  frames.at(-1).current_view.app_build = 'changed';
  assert.deepEqual((await run(frames,log)).output.foreground_forecast,baseline(frames,log));
});

test('同一真实切换的两种证据都要等待核验，失败回执不生成任何标签', async () => {
  const t=trial(0,'A','left'), p=await run(t.frames,[]);
  assert.ok(learn(t,p)?.transition);
  assert.equal(learn({...t,audit:{...t.audit,execution_status:'failed'}},p),null);
  assert.equal(learn({...t,audit:{...t.audit,verified_at:t.next.event_at}},p),null);
  const {frames}=trial(21,'A','left');
  const rows=await history(otherIntent,true);
  for (const r of rows) r.transition.verified_at=r.semantic.verified_at=frames[0].event_at;
  const actual=(await run(frames,rows)).output.foreground_forecast;
  const events=rows.map(({semantic,transition,...r})=>r);
  assert.deepEqual(actual,baseline(frames,events));
});

test('记忆重排、过期截点和未知意图均保持先验', async () => {
  const t=trial(21), rows=await history();
  const ctx=prepare(t.frames,[],{foregroundHistory:rows});
  for (const [why,change] of [
    ['personal_rerank', (raw,out)=>out.basis.action='verified_habit'],
    ['stale_prediction',raw=>raw.as_of=t.frames[0].available_at],
    ['unknown_intent',(raw,out)=>raw.user_intents[0].intent_type=out.user_intents[0].intent_type='other']
  ]) {
    const raw=assembleBase(ctx,proposal), out=assemble(ctx,proposal);
    change(raw,out);
    assert.equal(fuseForeground(ctx,raw,out,{model}).reason,why);
    assert.deepEqual(out.foreground_forecast,ctx.foreground);
  }
});

function viaHome(i,destination,tab){
  const t=trial(i,destination,tab);
  const [a]=t.frames;
  const frame=(f,app,seq,ms)=>({...f,seq,context:{...f.context,foreground_app_id:app},
    event_at:iso(ms),available_at:iso(ms+50)});
  a.seq=0;
  t.frames.splice(1,0,frame(a,'home',1,Date.parse(a.event_at)+500));
  const {next}=t;
  const start=Date.parse(next.event_at);
  t.next=['home','B','system_overlay',destination].map((app,index)=>
    frame(next,app,next.seq+index,start+index*1000));
  t.audit.verified_at=t.next.at(-1).available_at;
  return t;
}

test('经桌面和原应用再切换时，模型语义及真实操作只绑定首个不同应用',async()=>{
  const t=viaHome(1,'C','left');
  const result=await run(t.frames,[]);
  const row=learn(t,result);
  assert.equal(row.app,'C');
  assert.equal(row.t,Date.parse(t.next.at(-1).event_at));
  assert.ok(row.transition && row.semantic);
  assert.equal(row.transition.receipt,row.semantic.receipt);
  const direct=trial(1,'C','left');
  const other=learn(direct,await run(direct.frames,[]));
  assert.equal(row.semantic.path,other.semantic.path);
  assert.equal(row.transition.path,other.transition.path);
  const late=structuredClone(t);
  late.audit.predicted_at=late.next[0].event_at;
  assert.deepEqual(learn(late,result),learn(t));
  for(const edit of [
    x=>x.next=[],x=>x.next.pop(),x=>x.next.shift(),
    x=>x.next[1].context.foreground_app_id='C',
    x=>x.next[0].context.foreground_app_id='locked',
    x=>x.next[0].context.foreground_app_id='screen_off',
    x=>x.next[1].context.personalization=false,
    x=>x.next[0].context.user_ref='stranger',
    x=>x.next[2].session='new-session',
    x=>x.next[0].event_at=x.frames.at(-1).available_at,
    x=>x.next[1].available_at=iso(Date.parse(x.audit.verified_at)+1),
    x=>x.next[1].event_at=x.next[0].event_at,
    x=>x.audit.verified_at=x.next[0].available_at,
    x=>x.next[3].event_at=x.next[3].available_at=x.audit.verified_at=iso(Date.parse(x.next[2].event_at)+5001)
  ]){
    const copy=structuredClone(t);
    edit(copy);
    assert.equal(learn(copy,result),null,String(edit));
  }
});

test('同路径历史跨桌面检索，重复回执只投一次，去向仍与当前应用不同',async()=>{
  const rows=[];
  for(let i=0;i<20;i++){
    const t=viaHome(i,i%2?'C':'A');
    const entry=learn(t,await run(t.frames,[],i%2?otherIntent:proposal));
    rows.push(entry,{...entry});
  }
  const {frames}=trial(21);
  const result=await run(frames,rows,otherIntent);
  assert.equal(result.fusion.reason,'applied');
  assert.equal(result.fusion.matched,10);
  assert.equal(result.fusion.comparison,10);
  assert.deepEqual(toAgent2(present(result.output)).semantic.next_app.app_ids,
    result.output.foreground_forecast.destinations.map(r => r.app_id));
  const changing=structuredClone(rows);
  const frozen=await predict(frames,[],async()=>{
    for(const row of changing)row.semantic.predicted_at=iso(row.t);
    return {model,proposal:otherIntent};
  },{foregroundHistory:changing});
  assert.deepEqual(frozen.output,result.output);
  const invalid=rows.map(r=>({...r,app:r.app==='C'?'home':r.app}));
  const fallback=await run(frames,invalid,otherIntent);
  assert.equal(fallback.fusion.reason,'no_alternative');
  assert.deepEqual(fallback.output.foreground_forecast,baseline(frames,invalid));
});

// The same A → B prefix can precede a return to A or a handoff to C.
// Only the independently verified switch supplies a training outcome.
const supported = {
  task: 'message_review',
  stage: 'browsing',
  intent: 'check_messages',
  actions: [],
  evidence: [2],
  task_support: 'supported',
  intent_support: 'supported'
};

function tapped(t, type) {
  observedTap(t.frames[0], t.frames[1], intentVerb(type), intentObject(type));
  return t;
}

function enhanced(t, change = {}, foregroundHistory = []) {
  return predict(t.frames, [], async () => ({ model, proposal: { ...supported, ...change } }), {
    semanticMode: 'enhanced',
    foregroundHistory
  });
}

const confirmedHistory = () =>
  verifiedHistory((t, second) => {
    const intent = second ? 'read_content' : 'check_messages';
    return enhanced(tapped(t, intent), { intent });
  });

test('扩展词表的每个任务、阶段和意图都能投影、绑定和核验', async () => {
  const t = trial(0);
  for (const [key, labels] of [
    ['task', addedTasks],
    ['stage', addedStages],
    ['intent', addedIntents]
  ]) {
    for (const value of Object.keys(labels)) {
      const unverified = trial(0);
      const tentative = await enhanced(unverified, { [key]: value });
      assert.equal(learn(unverified, tentative), null);
      tapped(t, key === 'intent' ? value : 'check_messages');
      const prediction = await enhanced(t, { [key]: value });
      const { scene, intent } = toAgent2(present(prediction.output)).semantic;
      assert.equal(scene.task_type, key === 'task' ? value : supported.task);
      assert.equal(scene.stage, key === 'stage' ? value : supported.stage);
      const label = key === 'intent' ? value : supported.intent;
      assert.equal(intent.candidates[0].action, intentVerb(label));
      assert.equal(intent.candidates[0].object_type, intentObject(label));
      assert.ok(learn(t, prediction)?.semantic?.intent, value);
    }
  }
});

test('增强任务、阶段与意图贯穿识别、核验和应用排序，标准模式的词表不变', async () => {
  const t = trial(21);
  const plain = await run(t.frames, [], supported);
  assert.equal(plain.output.current_task, null);
  assert.deepEqual(plain.output.user_intents, []);
  const rows = await confirmedHistory();
  const prior = baseline(t.frames, rows);
  assert.equal(prior.destinations[0].app_id, 'C');
  for (const [intent, winner] of [
    ['check_messages', 'A'],
    ['read_content', 'C']
  ]) {
    const result = await enhanced(tapped(t, intent), { intent }, rows);
    const { semantic } = toAgent2(present(result.output));
    assert.equal(semantic.scene.task_type, supported.task);
    assert.equal(semantic.scene.stage, supported.stage);
    assert.equal(semantic.intent.candidates[0].action, intentVerb(intent));
    assert.equal(semantic.intent.candidates[0].object_type, intentObject(intent));
    assert.equal(result.fusion.reason, 'applied');
    assert.equal(result.fusion.matched, 10);
    assert.equal(semantic.next_app.app_ids[0], winner);
    assert.deepEqual(learn(t, result).semantic.intent, rows[winner === 'A' ? 0 : 1].semantic.intent);
  }
});

test('证据不足、无效或缺失时保留统计先验，不能写入语义记忆', async () => {
  const t = trial(21);
  const rows = await verifiedHistory((sample, second) => {
    const p = second ? otherIntent : proposal;
    return enhanced(tapped(sample, p.intent), p);
  });
  const prior = baseline(t.frames, rows);
  assert.ok((await enhanced(t, proposal, rows)).fusion.top_changed);
  for (const change of [
    { intent_support: 'insufficient' },
    { task_support: 'insufficient' },
    { intent_support: 'unsupported' },
    { task_support: undefined },
    { intent_support: null },
    { evidence: [] },
    { evidence: [999] },
    { evidence: [1], start: 2 },
    { evidence: [], intent_support: 'inferred', task_support: 'inferred' }
  ]) {
    const result = await enhanced(t, { ...proposal, ...change }, rows);
    assert.deepEqual(result.output.foreground_forecast, prior, JSON.stringify(change));
    assert.equal(learn(t, result), null, JSON.stringify(change));
    assert.equal(result.fusion.reason, 'insufficient_evidence');
    assert.equal(result.fusion.intent_usable, false);
  }
});

test('有事件依据的推测可以匹配已核验历史，但不得把推测写回', async () => {
  const t = trial(21),
    rows = await confirmedHistory();
  for (const [field, part] of [
    ['task_support', 'task'],
    ['intent_support', 'intent']
  ]) {
    const prediction = await enhanced(t, { [field]: 'inferred' }, rows);
    assert.equal(prediction.fusion.reason, 'applied');
    assert.equal(prediction.fusion.top_changed, true);
    assert.equal(learn(t, prediction), null);
    prediction.output.semantic_state[part].status = 'supported';
    assert.equal(learn(t, prediction), null);
  }
});

test('写回重新校验可信度与事件绑定，独立核验的控件证据不受影响', async () => {
  const t = trial(21, 'A', 'left');
  const strong = await enhanced(tapped(t, proposal.intent), { ...proposal, evidence: [2, 3] });
  assert.ok(learn(t, strong)?.semantic?.intent);
  const observed = learn(t);
  assert.ok(observed.transition);
  for (const alter of [
    p => (p.semantic_state.intent.status = 'insufficient'),
    p => (p.semantic_state.task.status = 'inferred'),
    p => (p.semantic_state.intent.source = 'rule'),
    p => (p.semantic_state.task.mapping = 'unmapped'),
    p => delete p.semantic_state,
    p => (p.user_intents[0].evidence = [2]),
    p => (p.current_task.evidence = [])
  ]) {
    const copy = structuredClone(strong);
    alter(copy.output);
    assert.deepEqual(learn(t, copy), observed);
  }
  const weak = await enhanced(t, { ...proposal, intent_support: 'insufficient' });
  assert.deepEqual(learn(t, weak), observed);
});

test('旧版未分级的语义记录不参与增强重排，仍保留应用访问历史', async () => {
  const rows = await history();
  const t = trial(21);
  const active = await enhanced(t, proposal, rows);
  assert.equal(active.fusion.reason, 'low_support');
  assert.deepEqual(active.output.foreground_forecast, baseline(t.frames, rows));
  assert.equal((await run(t.frames, rows)).fusion.reason, 'applied');
});

test('自定义适配器不能通过标准模式或回传预组装包绕过显式低可信度', async () => {
  const t = trial(21);
  const weak = { ...proposal, evidence: [2], task_support: 'supported', intent_support: 'insufficient' };
  const graded = await run(t.frames, [], weak);
  assert.equal(graded.fusion.reason, 'insufficient_evidence');
  assert.equal(learn(t, graded), null);
  const snapshot = assembleBase(prepare(t.frames), weak);
  snapshot.semantic_state = graded.output.semantic_state;
  const rows = await history();
  const replay = await predict(t.frames, [], async () => ({ model, output: snapshot }), {
    foregroundHistory: rows
  });
  assert.equal(toAgent2(present(replay.output)).semantic.intent.status, 'insufficient');
  assert.deepEqual(replay.output.foreground_forecast, baseline(t.frames, rows));
  assert.equal(learn(t, replay), null);
});

test('新组合的记忆按动作、对象类别和目标关系隔离，无法从旧标签 other 借用历史', async () => {
  const candidate = { action: 'share', object_type: 'file', target: 'group', support: 'supported', evidence: [2] };
  const form = target => ({
    task: 'chat', stage: 'details', task_support: 'supported', evidence: [2],
    intents: [{ ...candidate, target }], actions: []
  });
  const rows = await verifiedHistory((t, other) => {
    const recipient = other ? 'group' : 'contact';
    observedTap(t.frames[0], t.frames[1], 'share', 'file', recipient);
    return run(t.frames, [], form(recipient));
  });
  const t = trial(21);
  const result = await run(t.frames, rows, form('group'));
  assert.equal(result.output.user_intents[0].intent_type, 'other');
  assert.equal(result.fusion.reason, 'applied');
  assert.equal(result.output.foreground_forecast.destinations[0].app_id, 'C');
  assert.equal((await run(t.frames, rows, form('contact'))).output.foreground_forecast.destinations[0].app_id, 'A');
  assert.notEqual((await run(t.frames, rows, form('self'))).fusion.reason, 'applied');
  assert.doesNotMatch(JSON.stringify(rows), /contact|share|group|file/);
  assert.equal(learn(t, result), null);
  observedTap(t.frames[0], t.frames[1], 'share', 'file', 'group');
  assert.equal(learn(t, await run(t.frames, [], form('contact'))), null);
  const prediction = await run(t.frames, [], form('group'));
  assert.ok(learn(t, prediction)?.semantic);
  for (const change of [
    row => row.target = 'contact', row => row.action = 'edit', row => row.object_type = 'other',
    row => row.support = 'inferred', row => row.evidence = [], row => row.object_id = 'fake'
  ]) {
    const altered = structuredClone(prediction);
    change(altered.output.user_intents[0]);
    assert.equal(learn(t, altered), null);
  }
  const replay = await predict(t.frames, [], async () => prediction, { foregroundHistory: rows });
  assert.equal(replay.output.user_intents[0].support, 'insufficient');
  assert.deepEqual(toAgent2(present(replay.output)).semantic.intent.candidates, []);
  assert.equal(learn(t, replay), null);
});

test('不确定或并存的目标不能重排应用或写入语义历史，实际控件回执仍可独立学习', async () => {
  const t = trial(21, 'A', 'left');
  const ready = { action: 'navigate', object_type: 'location', evidence: [3], support: 'supported' };
  for (const intents of [
    [], [{ ...ready, object_type: 'other' }], [{ ...ready, evidence: [9999] }],
    [ready, { ...ready, action: 'compare' }], [ready, { ...ready, action: 'compare', support: 'inferred' }]
  ]) {
    const p = { task: 'place_lookup', stage: 'details', evidence: [3], task_support: 'supported', actions: [], intents };
    const result = await run(t.frames, [], p);
    assert.equal(result.fusion.reason, 'insufficient_evidence');
    assert.equal(result.fusion.binding, undefined);
    assert.deepEqual(learn(t, result), learn(t));
    assert.ok(learn(t, result).transition);
  }
});

test('公开预测只以同一进程中的原始回执关联已核验语义，展示文案不能成为记忆', async () => {
  const api = await import('../demo/engine.mjs');
  const { frames, next, audit } = trial(4, 'C', 'left');
  const result = await api.predict(frames, [], async () => ({ model, proposal }));
  const remember = prediction => api.learnForegroundTransition(frames, next, audit, { prediction });
  const saved = remember(result);
  assert.ok(saved.semantic);
  assert.equal(result.fusion, undefined);
  result.output.intent.description = '伪造的个人历史';
  assert.deepEqual(remember(result), saved);
  assert.doesNotMatch(JSON.stringify(saved), /伪造/);
  assert.equal(remember(structuredClone(result)).semantic, undefined);
  const internal = await run(frames, []);
  assert.ok(internal.fusion.binding);
  assert.equal(remember(internal).semantic, undefined);
  assert.equal(remember({ ...result, fusion: internal.fusion }).semantic, undefined);
});
