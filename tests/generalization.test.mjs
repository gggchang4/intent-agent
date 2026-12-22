import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, learnVerifiedMemory, predict, prepare } from '../demo/engine.mjs';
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

test('陌生控件可以声明通用行为，精确控件不跨应用，弱偏好只用于行为层', async () => {
  const history = [1, 2, 3, 4, 5].map(day => {
    const { frame, actual, meta } = unfamiliar(day);
    return learnVerifiedMemory([frame], actual, meta);
  });
  const { frame } = unfamiliar(9);
  const run = async () =>
    (
      await predict([frame], history, async () => ({
        proposal: { task: null, intent: null, actions: [] }
      }))
    ).output;
  const out = await run();
  assert.equal(out.next_behavior?.type, 'filter');
  assert.equal(out.next_behavior.specificity, 'behavior_only');
  assert.deepEqual(out.next_actions, []);
  assert.deepEqual(out.user_intents, []);
  assert.deepEqual(out.memory_evidence, []);
  frame.context.personalization = false;
  assert.equal((await run()).next_behavior, null);
  frame.context.personalization = true;
  frame.context.user_ref = 'different';
  assert.equal((await run()).next_behavior, null);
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
  assert.equal(output.next_actions[0].behavior_type, 'browse');
  const { semantic } = toAgent2(output);
  assert.equal(semantic.intent, null);
  assert.equal(semantic.recognition.intent.status, 'insufficient');
  assert.deepEqual(
    semantic.intent_candidates.map(i => [i.action, i.object_type, i.target, i.action_ranks]),
    [
      ['share', 'record', 'contact', [1]],
      ['edit', 'record', null, [1]]
    ]
  );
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
    const { semantic } = toAgent2(result.output);
    assert.equal(semantic.next_actions[0].operation, 'relay');
    assert.equal(semantic.intent_candidates[0].action, 'share');
    assert.equal(semantic.intent_candidates[0].object_type, type === 'file' ? type : 'other');
    assert.equal(semantic.intent_candidates[0].target, 'source');
    assert.equal(semantic.next_tasks[0].transition, 'resume');
    assert.doesNotMatch(JSON.stringify(semantic), /星图|linked-document|星表|place_lookup|share_location/);
    query.action.object_ref = 'another-document';
    assert.equal(prepare(frames, [], options).request, null);
  }
});

test('同一种行为迁移需要不同提供方的独立核验，不跨操作路径，不选具体控件', async () => {
  const build = day => {
    const { frame, actual, meta } = unfamiliar(day);
    frame.context.foreground_app_id = frame.current_view.app_id = frame.action.app_id = actual.app_id = 'same-app';
    return learnVerifiedMemory([frame], actual, meta);
  };
  const records = [1, 2, 3, 4, 5].map(build);
  const { frame } = unfamiliar(10);
  const forecast = async rows =>
    (
      await predict([frame], rows, async () => ({
        proposal: { task: null, intents: [], actions: [] }
      }))
    ).output;
  assert.equal((await forecast(records)).next_behavior, null);
  const other = unfamiliar(6);
  const added = learnVerifiedMemory([other.frame], other.actual, other.meta);
  assert.equal((await forecast([added, added, added, records[0]])).next_behavior, null);
  assert.equal((await forecast([...records, added])).next_behavior.basis, 'shared_behavior');
  frame.action.type = 'back';
  assert.equal((await forecast([...records, added])).next_behavior, null);
  assert.doesNotMatch(JSON.stringify(records), /星表|星图|cluster|整理|same-app|local_user/);
});

test('通用搜索入口只预测步骤，不将检索对象自动升级为最终目标', async () => {
  const { frame, v } = unfamiliar(7);
  frame.action.type = 'edit';
  v.targets = { submit: { label: '执行', operation: 'search', entity_ref: 'item', actions: ['tap'] } };
  const { model, output } = await predict([frame]);
  assert.equal(model, 'local');
  assert.equal(output.next_behavior.type, 'search');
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

test('可比较的任务允许工具栏有额外选项，缺少共同竞争机会时不迁移行为', async () => {
  const history = Array.from({ length: 5 }, (_, i) => {
    const { frame, actual, meta } = unfamiliar(i + 1);
    return learnVerifiedMemory([frame], actual, meta);
  });
  const { frame, v } = unfamiliar(10);
  const run = async () => (await predict([frame], history, async () => ({
    proposal: { task: null, intents: [], actions: [] }
  }))).output;
  v.targets.different = { label: '保留', operation: 'archive', actions: ['tap'], behavior: 'share' };
  const out = await run();
  assert.equal(out.next_behavior?.basis, 'shared_behavior');
  assert.deepEqual(out.next_actions, []);
  assert.deepEqual(out.user_intents, []);
  delete v.targets.second;
  assert.equal((await run()).next_behavior, null);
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
