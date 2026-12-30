import { present } from '../demo/delivery/output.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../demo/runtime/finalize.mjs';
import { learnVerifiedMemory } from '../demo/forecast/learning.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { prepare } from '../demo/runtime/prepare.mjs';
import { category } from '../demo/shared/capabilities.mjs';
import { eligibleHistory, recentChoices } from '../demo/forecast/habits.mjs';
import { familyHistory } from '../demo/forecast/behavior.mjs';
import { toAgent2 } from '../demo/agent2.mjs';
import { pairedCases, primaryCases } from './fixtures/cases.mjs';
import { observed, route, share, phone } from './fixtures/request-evidence.mjs';
import { observation } from './fixtures/observation.mjs';

const changeIds = row =>
  JSON.parse(
    JSON.stringify(row, (_, v) => {
      if (v === 'app_map') return 'another.provider';
      if (v === 'app_chat') return 'new.source';
      if (v === 'demo-1') return 'new-build';
      if (v === '门店详情') return '信息';
      if (v === '详情') return '更多';
      return v;
    })
  );

test('只替换应用、版本和文案仍能关联同一对象，明确请求随证据变化', async () => {
  for (const [i, original] of [primaryCases[0], ...pairedCases()].entries()) {
    const { frames, memory, gold } = changeIds(original);
    const options = i === 0 ? {} : observed(frames, [route, share, phone][i - 1]);
    const ctx = prepare(frames, memory, options);
    assert.ok(ctx.events.at(-1).object_id);
    assert.equal(ctx.events.at(-1).object_id, ctx.options[0].object_id);
    assert.deepEqual(
      ctx.memory.records.map(r => r.id),
      prepare(original.frames, original.memory).memory.records.map(r => r.id)
    );
    if (memory.length) assert.equal(ctx.request, null);
    else {
      assert.ok(ctx.request);
      const { output, model } = await predict(frames, [], undefined, options);
      assert.equal(model, 'local');
      assert.equal(output.user_intents[0].intent_type, gold.intent);
      assert.equal(output.next_actions[0].target_id, gold.action.target_id);
    }
  }
});

test('只观察到操作入口不能把未知目的改写成该操作的业务目标', () => {
  const ctx = prepare(primaryCases[0].frames);
  for (const action of ctx.options.filter(o => o.type === 'tap')) {
    const result = assemble(ctx, { task: 'place_lookup', intent: 'other', actions: [action.key], evidence: [42] });
    assert.equal(result.user_intents[0].intent_type, 'other');
    assert.equal(result.next_tasks.length, 0);
  }
});

function unfamiliar(day) {
  const row = observation(day);
  const { frame, v, actual } = row;
  frame.context.foreground_app_id = v.app_id = frame.action.app_id = actual.app_id = 'unseen.' + day;
  v.app_build = 'build' + day;
  v.page = '研究资料 ' + day;
  v.entities.item = { type: '星表索引', name: frame.action.region };
  v.targets[actual.target_id] = {
    label: '整理',
    actions: ['tap'],
    operation: 'cluster',
    behavior: 'filter',
    entity_ref: 'item'
  };
  actual.label = '整理';
  v.targets.second = { label: '展示', actions: ['tap'], operation: 'inspect', behavior: 'browse', entity_ref: 'item' };
  return row;
}

function familyFor(frame, history) {
  const ctx = prepare([frame], history);
  return familyHistory(ctx.options, eligibleHistory(ctx, ctx.history)?.records ?? []);
}

test('陌生控件可以声明通用类别，跨应用记录不会生成控件或意图', async () => {
  const history = [1, 2, 3, 4, 5].map(day => {
    const { frame, actual, meta } = unfamiliar(day);
    return learnVerifiedMemory([frame], actual, meta);
  });
  const { frame } = unfamiliar(9);
  const stats = () => familyFor(frame, history);
  const run = async () =>
    (
      await predict([frame], history, async () => ({
        proposal: { task: null, intent: null, actions: [] }
      }))
    ).output;
  const out = await run();
  assert.equal(stats(), null);
  assert.equal(history[0].behavior.selected, 'filter');
  assert.deepEqual(Object.keys(history[0].behavior).sort(), ['offered', 'selected']);
  assert.equal(Object.hasOwn(out, 'next_behavior'), false);
  assert.deepEqual(out.next_actions, []);
  assert.deepEqual(out.user_intents, []);
  frame.context.personalization = false;
  assert.equal(stats(), null);
  assert.deepEqual(prepare([frame], history).history, []);
  frame.context.personalization = true;
  frame.context.user_ref = 'different';
  assert.equal(stats(), null);
  assert.deepEqual((await run()).next_actions, []);
});

test('同类控件按独立历史和近期权重重排，类别票不能选择其他对象或绕过个性化开关', () => {
  const example = (day, label) => {
    const row = observation(day, label);
    row.v.targets.inspect = {
      actions: ['tap'], operation: 'inspect', behavior: 'browse', label: '详情', entity_ref: 'item'
    };
    return row;
  };
  const history = ['播放多', '播放多', '新发布', '新发布'].map((label, i) => {
    const { frame, actual, meta } = example(i + 1, label);
    return learnVerifiedMemory([frame], actual, meta);
  });
  const { frame, v } = example(6);
  const run = () => assemble(prepare([frame], history), { task: null, intents: [], actions: ['inspect'] });
  const out = run();
  assert.equal(out.basis.action, 'behavior_history');
  assert.deepEqual(out.next_actions.slice(0, 2).map(a => a.target_id), ['second', 'inspect']);
  const { candidates, family } = recentChoices(prepare([frame]), history);
  assert.equal(candidates[0].hit.support, 2);
  assert.ok(candidates[0].hit.recent_share > 0.5);
  assert.deepEqual(family, { type: 'filter', support: 4, total: 4, recent_share: 1 });
  assert.deepEqual(out.user_intents, []);
  frame.context.personalization = false;
  assert.equal(run().next_actions[0].target_id, 'inspect');
  frame.context.personalization = true;
  v.entities.another = { ...v.entities.item, name: '另一个查询' };
  v.targets.second.entity_ref = 'another';
  assert.equal(run().next_actions[0].target_id, 'inspect');
});

test('同一探索动作可服务于多个目标，歧义不升级为唯一主意图，Agent 2 只接收结构字段', async () => {
  const { frame } = unfamiliar(8);
  const { seq } = frame;
  const common = { entity: 'item', object_type: 'record', support: 'inferred', evidence: [seq], actions: ['second'] };
  const proposal = {
    task: 'other',
    task_support: 'inferred',
    evidence: [seq],
    actions: ['second'],
    intents: [
      { ...common, action: 'share', target: 'contact', why: 'private-text' },
      { ...common, action: 'edit' }
    ]
  };
  let calls = 0;
  const { output, error } = await predict([frame], [], async () => {
    calls++;
    return { model: 'offline', proposal };
  });
  assert.equal(error, null);
  assert.equal(calls, 1);
  assert.equal(output.user_intents.length, 2);
  assert.deepEqual(
    output.next_actions[0].intent_ids,
    output.user_intents.map(i => i.id)
  );
  const selected = prepare([frame]).options.find(c => c.target_id === output.next_actions[0].target_id);
  assert.equal(category(selected), 'browse');
  assert.ok(!Object.hasOwn(output.next_actions[0], 'behavior_type'));
  const { semantic } = toAgent2(present(output));
  assert.equal(semantic.intent.primary_rank, null);
  assert.equal(semantic.intent.status, 'insufficient');
  assert.equal(toAgent2(present(output)).context.intent, null);
  assert.deepEqual(semantic.intent.candidates, [
    { action: 'share', object_type: 'record', target: 'contact', support: 'inferred' },
    { action: 'edit', object_type: 'record', support: 'inferred' }
  ]);
  assert.doesNotMatch(JSON.stringify(semantic), /private-text|星表索引|obj_1|local_user/);
});

test('新应用里的文件和未分类对象都能关联原对话，普通复制不会变成分享请求', async () => {
  for (const type of ['file', '星表分类索引']) {
    const { frames, memory } = changeIds(primaryCases[0]);
    const [source, query, detail] = frames;
    const v = detail.current_view;
    for (const frame of frames) frame.current_view.page = '命名空间';
    for (const obj of [source.action, query.action]) {
      delete obj.name_ref;
      obj.object_ref = 'linked-document';
      obj.region = '星图';
    }
    v.entities = { item: { name: '星图', type, object_ref: 'linked-document' } };
    v.targets = {
      relay: { label: '转交', operation: 'relay', behavior: 'share', entity_ref: 'item', actions: ['tap'] }
    };
    detail.action.region = '星图';
    detail.action.label = '打开';
    assert.equal(prepare(frames, memory).request, null);
    source.action.region = '请帮我把星图分享回原群';
    assert.equal(prepare(frames, memory).request, null);
    const options = observed(frames, { ...share, entity: 'item', object_type: type === 'file' ? type : 'other' });
    const ctx = prepare(frames, memory, options);
    assert.ok(ctx.request);
    assert.ok(!ctx.memory.records.some(r => r.source.startsWith('personal')));
    const result = await predict(frames, memory, undefined, options);
    assert.equal(result.model, 'local');
    const { semantic } = toAgent2(present(result.output));
    assert.equal(result.output.next_actions[0].operation, 'relay');
    assert.equal(semantic.intent.candidates[0].action, 'share');
    assert.equal(semantic.intent.candidates[0].object_type, type === 'file' ? type : 'other');
    assert.equal(semantic.intent.candidates[0].target, 'source');
    assert.equal(result.output.next_tasks[0].transition, 'resume');
    assert.doesNotMatch(JSON.stringify(semantic), /星图|linked-document|星表|place_lookup|share_location/);
    query.action.object_ref = 'another-document';
    assert.equal(prepare(frames, [], options).request, null);
  }
});

test('同一场景按不同会话计票，旧偏好摘要不跨应用或路径', () => {
  const records = [1, 2, 3, 4, 5].map(day => {
    const { frame, actual, meta } = observation(day);
    return learnVerifiedMemory([frame], actual, meta);
  });
  const { frame } = observation(10);
  const stats = rows => familyFor(frame, rows);
  const [a, b, c, d] = records;
  assert.equal(stats([a, b, c, c, { ...d, session: c.session }]), null);
  const other = unfamiliar(6);
  const added = learnVerifiedMemory([other.frame], other.actual, other.meta);
  assert.deepEqual(stats([...records, added]), { type: 'filter', support: 5, total: 5, recent_share: 1 });
  frame.action.type = 'back';
  assert.equal(stats(records), null);
  assert.doesNotMatch(JSON.stringify([records, added]), /星表|星图|cluster|整理|video|local_user/);
});

test('通用搜索入口只预测步骤，不将检索对象自动升级为最终目标', async () => {
  const { frame, v } = unfamiliar(7);
  frame.action.type = 'edit';
  v.targets = { submit: { label: '执行', operation: 'search', entity_ref: 'item', actions: ['tap'] } };
  const { model, output } = await predict([frame]);
  assert.equal(model, 'local');
  assert.equal(output.next_actions[0].target_id, 'submit');
  assert.equal(category(output.next_actions[0]), 'search');
  assert.equal(output.current_task, null);
  assert.deepEqual(output.user_intents, []);
});

test('历史摘要遵守显式作用域，复制的正文不能把私聊升级成群聊或伪造订单', () => {
  const { frames, memory } = structuredClone(primaryCases[0]);
  memory[0].app_id = 'different';
  memory[1].app_build = 'newer';
  frames[0].current_view.page = '单人会话';
  frames[0].action.region = '订单发回群聊';
  const view = frames.at(-1).current_view;
  view.targets.address = { ...view.targets.s1, operation: 'select_address' };
  assert.ok(!prepare(frames, memory).branches.some(b => b.type === 'product_purchase'));
  frames[0].action.order_ref = 'private-order-ref';
  const ctx = prepare(frames, memory);
  assert.deepEqual(
    ctx.payload.memory.map(r => r.id),
    ['m3']
  );
  assert.doesNotMatch(JSON.stringify(ctx.payload), /private-order-ref/);
  assert.equal(ctx.branches.find(b => b.transition === 'resume').type, 'chat');
  assert.ok(ctx.branches.some(b => b.type === 'product_purchase'));
});

test('额外工具不影响同页统计，目标控件消失时不能沿用类别', async () => {
  const history = Array.from({ length: 5 }, (_, i) => {
    const { frame, actual, meta } = observation(i + 1);
    return learnVerifiedMemory([frame], actual, meta);
  });
  const { frame, v } = observation(10);
  const run = async () => (await predict([frame], history, async () => ({
    proposal: { task: null, intents: [], actions: [] }
  }))).output;
  v.targets.different = { label: '保留', operation: 'archive', actions: ['tap'], behavior: 'share' };
  const out = await run();
  assert.equal(familyFor(frame, history)?.type, 'filter');
  assert.deepEqual(out.next_actions, []);
  assert.deepEqual(out.user_intents, []);
  delete v.targets.second;
  delete v.targets.k10;
  assert.equal(familyFor(frame, history), null);
});

test('公开学习入口对复制对象名称和含请求文字采用一致的读写边界', async () => {
  const sample = day => {
    const row = observation(day);
    row.frame.action.type = 'copy';
    row.frame.action.name_ref = row.v.entities.item.name_ref = 'id-' + day;
    row.frame.action.conversation_ref = 'origin-' + day;
    return row;
  };
  const rows = [1, 2, 3, 4].map(day => {
    const { frame, actual, meta } = sample(day);
    return learnVerifiedMemory([frame], actual, meta);
  });
  assert.ok(rows.every(Boolean));
  const { frame, actual, meta } = sample(12);
  const run = async () => (await predict([frame], rows, async () => ({
    proposal: { task: null, intents: [], actions: ['second'] }
  }))).output;
  assert.equal((await run()).next_actions[0].target_id, actual.target_id);
  frame.action.region += '的另一项要求';
  assert.equal(learnVerifiedMemory([frame], actual, meta), null);
  assert.equal((await run()).next_actions[0].target_id, 'second');
});
