import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { assemble } from '../demo/runtime/finalize.mjs';
import { assembleBase } from '../demo/prediction/decode.mjs';
import { primaryCases } from './fixtures/cases.mjs';
import { extraCases } from './fixtures/cases-extra.mjs';
import { holdoutCases } from './fixtures/holdout.mjs';
import { observation } from './fixtures/observation.mjs';

const cases=[...primaryCases,...extraCases,...holdoutCases];
const byId=id=>cases.find(c=>c.id===id);
const context=id=>prepare(byId(id).frames,byId(id).memory);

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

test('组装时复核原始控件、系统能力、帧版本与轨迹上界，候选不能自证', () => {
  for (const [change, action, error] of [
    [ctx => { ctx.last.schema_version = 2; }, 'k1', /接口版本/],
    [ctx => { ctx.events[0].seq++; }, 'k1', /轨迹越界/],
    [ctx => { ctx.last.revision++; }, 'k1', /过期/],
    [ctx => { ctx.options.find(o => o.key === 'k1').operation = 'invented'; }, 'k1', /控件/],
    [ctx => { delete ctx.last.current_view.targets.k1; }, 'k1', /控件/],
    [ctx => { ctx.last.current_view.targets.k1.actions = ['edit']; }, 'k1', /控件/],
    [ctx => { ctx.last.current_view.targets.k1.entity_ref = 'missing'; }, 'k1', /控件/],
    [ctx => { ctx.last.context.foreground_app_id = 'different'; }, 'k1', /控件/],
    [ctx => { ctx.last.system_actions = []; }, 'back', /控件/]
  ]) {
    const ctx = prepare([observation(1).frame]);
    change(ctx);
    assert.throws(() => assemble(ctx, { actions: [action], intent: null, task: null }), error);
  }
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
  assert.ok(ctx.branches.some(b => b.via === route.key && b.type === 'route_planning'));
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
