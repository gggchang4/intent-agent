import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepare, predict, assemble, assembleBase } from './engine.mjs';
import { score, summarize } from './score.mjs';
import { primaryCases } from './cases.mjs';
import { extraCases } from './cases-extra.mjs';
import { holdoutCases } from './holdout.mjs';

const cases=[...primaryCases,...extraCases,...holdoutCases];
const byId=id=>cases.find(c=>c.id===id);
const context=id=>prepare(byId(id).frames,byId(id).memory);
const read=name=>JSON.parse(readFileSync(new URL('./results/'+name+'.json', import.meta.url)));

test('样例在预测前截断，预期操作对应最新页面的真实候选',()=>{
  assert.equal(new Set(cases.map(c=>c.id)).size,cases.length);
  for(const c of cases){
    const ctx=context(c.id);
    if(c.gold.action) assert.ok(ctx.options.some(x=>x.target_id===c.gold.action.target_id && x.type===c.gold.action.type),c.id);
    assert.ok(!JSON.stringify(ctx.payload).includes('observed_delay_ms'));
    assert.ok(!Object.hasOwn(ctx.payload,'gold') && !Object.hasOwn(ctx.payload,'title'));
  }
});

test('注入完全不同的评分信息不能改变模型输入',async()=>{
  const data=structuredClone(byId('group-share'));
  const captured=[];
  const fake=async payload=>{
    captured.push(payload);
    return {model:'offline',proposal:{task:null,intent:null,actions:[]}};
  };
  await predict(data.frames,data.memory,fake);
  data.title='不同场景'; data.gold={action:{type:'tap',target_id:'p1'}};
  await predict(data.frames,data.memory,fake);
  assert.deepEqual(captured[0],captured[1]);
});

test('旧工作台只收到可见帧和筛选后的记忆，已排序的结果禁止再次转发', async t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = {...env, DEEPSEEK_API_KEY:'', AGENT1_REUSE_V1:'1'};
  const {frames, memory} = structuredClone(byId('group-share'));
  for (const f of frames) Object.assign(f.context, {user_ref:'private', personalization:false});
  const asOf = frames.at(-2).available_at;
  const ctx = prepare(frames, memory, {asOf});
  const proposal = {task:null, intent:null, actions:[]};
  const raw = assembleBase(ctx, proposal);
  const relay = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:8765/api/predict');
    const sent = JSON.parse(options.body);
    assert.deepEqual(sent.memory, memory.filter(m => m.source === 'ui_transition'));
    assert.deepEqual(sent.frames.map(f => f.seq), ctx.prefix.map(f => f.seq));
    assert.ok(sent.frames.length < frames.length);
    for (const {context} of sent.frames) assert.ok(!('user_ref' in context || 'personalization' in context));
    return Response.json({output:raw, model:'offline'});
  });
  const result = await predict(frames, memory, undefined, {asOf});
  assert.deepEqual(result.output, assemble(ctx, proposal));
  raw.basis = {};
  await assert.rejects(predict(frames, memory, undefined, {asOf}), /上游已是新版/);
  assert.equal(relay.mock.callCount(), 2);
  assert.equal(frames[0].context.user_ref, 'private');
});

test('同一轨迹只有匹配的个人历史不同，日历入口不引用群聊习惯',()=>{
  const a=context('group-share').payload, b=context('group-route').payload;
  assert.deepEqual(a.trajectory,b.trajectory);
  assert.deepEqual(a.candidates,b.candidates);
  assert.notDeepEqual(a.memory,b.memory);
  assert.ok(context('agenda-route').payload.memory.every(m=>!m.source.startsWith('personal')));
  assert.equal(context('group-cold').payload.memory.length,0);
});

test('修订不重复计数，拒绝旧控件和不匹配的任务分支',()=>{
  const c=context('revised');
  assert.equal(c.events.filter(e=>e.seq===42).length,1);
  assert.ok(c.options.some(o=>o.key==='alt'));
  assert.throws(()=>assemble(c,{actions:['r1'],intent:null,task:null}),/候选/);
  const o=assemble(c,{actions:['p1'],task:'place_lookup',intent:'call_store',
    branch:c.payload.branches.find(b=>b.via==='alt').key});
  assert.equal(o.next_tasks.length,0);
});

test('不同会话不拼接，缺失新树时没有具体按钮',()=>{
  const rows=structuredClone(byId('group-share').frames);
  rows[0].session='alien';
  assert.throws(()=>prepare(rows),/会话/);
  assert.ok(context('no-tree').options.every(o=>o.target_id===null));
});

test('系统动作、同名控件和多动作复合键可以逐项还原到原始能力', () => {
  const frames = structuredClone(byId('group-share').frames);
  const last = frames.at(-1);
  last.system_actions = ['back', 'back'];
  last.current_view.targets = {
    back: {actions:['tap'], operation:'view_routes'},
    'tap@back': {actions:['tap']},
    'tap@back#2': {actions:['tap']},
    search: {actions:['tap', 'edit', 'tap']},
    'tap@search': {actions:['tap'], entity_ref:'constructor'}
  };
  const ctx = prepare(frames);
  const keys = ctx.options.map(option => option.key);
  assert.equal(keys.length, 7);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(ctx.options.find(o => o.key === 'back').target_id, null);
  assert.equal(ctx.options.find(o => o.key === 'tap@search').object_id, null);
  const route = ctx.options.find(o => o.target_id === 'back');
  assert.ok(ctx.payload.branches.some(b => b.via === route.key && b.type === 'route_planning'));
  for (const option of ctx.options) {
    const out = assembleBase(ctx, {actions:[option.key], task:null, intent:null});
    assert.equal(out.next_actions[0].type, option.type);
    assert.equal(out.next_actions[0].target_id, option.target_id);
  }
});

test('拒绝结构残缺的控件、实体和系统动作，避免进入候选排序', () => {
  for (const corrupt of [
    frame => { frame.current_view.targets.invalid = null; },
    frame => { frame.current_view.entities.invalid = null; },
    frame => { frame.system_actions = [null]; }
  ]) {
    const frames = structuredClone(byId('group-share').frames);
    corrupt(frames.at(-1));
    assert.throws(() => prepare(frames), /控件树|动作格式/);
  }
});

test('同名按钮必须选对目标，超时和误操作独立计分',()=>{
  const c=structuredClone(read('holdout').cases.find(r=>r.id==='parcel-carrier-and-code'));
  const target=c.gold.action.target_id;
  const candidate=context(c.id).options.find(x=>x.key===target);
  const choices=context(c.id).options.filter(x=>x.label===candidate.label && x.key!==target);
  const {schema_version,session,through_seq,revision,prediction_status}=c.output;
  c.output={schema_version,session,through_seq,revision,prediction_status,
    observed:{view:'w1:v2',foreground_app_id:'app_ship'},current_task:null,user_intents:[],
    next_actions:[choices[0],candidate],next_tasks:[]};
  c.latency_ms=1;
  assert.equal(score(c).action,false);
  assert.equal(score(c).action_top3,true);
  c.output.next_actions=[candidate];
  c.latency_ms=c.gold.observed_delay_ms;
  assert.equal(score(c).action,true);
  assert.equal(score(c).on_time,false);
});

test('原始报告可离线重算，成功预测引用的控件全部存在',()=>{
  for(const file of ['first-run','report','holdout']){
    const report=read(file);
    for(const c of report.cases){
      assert.deepEqual(score(c),c.scores,c.id);
      const ctx=prepare(c.frames,c.memory);
      if(!c.output)continue;
      assert.deepEqual(c.output.observed.ongoing,ctx.last.context.ongoing);
      for(const a of c.output.next_actions) assert.ok(ctx.options.some(o=>o.target_id===a.target_id &&
        o.type===a.type && o.object_id===a.object_id),c.id);
    }
    assert.deepEqual(summarize(report.cases),report.metrics);
  }
});
