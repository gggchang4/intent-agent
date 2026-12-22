import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare, predictOriginal as predict, forecast, assemble } from '../demo/engine.mjs';
import { linkedRequest } from '../demo/task-context.mjs';
import { pairedCases, primaryCases } from './fixtures/cases.mjs';
import { canUsePrediction, canUseForeground, isCurrent } from '../demo/snapshot.mjs';

const path = () => pairedCases()[1].frames;
const history = () =>
  Array.from({ length: 32 }, (_, i) => ({
    app: ['old_app', 'app_map', 'mail', 'music'][i % 4],
    t: 1700000000000 + i * 10000,
    s: 'prior',
    user_ref: 'local'
  }));
function owned() {
  const frames = path();
  for (const f of frames) f.context.user_ref = 'local';
  return frames;
}

test('同一应用路径的三项明确请求按对象、操作、意图和任务转移分别核验', async () => {
  const rows = pairedCases();
  assert.equal(rows.length, 3);
  for (const { frames, memory, gold } of rows) {
    const { model, output } = await predict(frames, memory);
    assert.equal(model, 'local');
    assert.equal(output.current_task.task_type, gold.task_type);
    assert.equal(output.current_task.stage, gold.stage);
    assert.equal(output.user_intents[0].intent_type, gold.intent);
    assert.equal(output.next_actions[0].type, gold.action.type);
    assert.equal(output.next_actions[0].target_id, gold.action.target_id);
    assert.equal(output.next_tasks[0]?.task_type ?? null, gold.next_task_type);
    assert.equal(output.next_tasks[0]?.transition ?? null, gold.transition);
  }
  const { output: o } = await predict(path());
  assert.equal(o.basis.action, 'linked_request');
  assert.equal(o.suspended_tasks[0].id, o.next_tasks[0].resume_task_id);
  assert.deepEqual(o.user_intents[0].evidence, [40, 41, 42]);
  assert.ok(canUsePrediction(o, path().at(-1), { enabled: true, nowMs: 1, deadlineMs: 2 }));
});

test('相同地点名称不足以覆盖歧义、改口、错误引用、重复控件、错误分店和新版本', () => {
  for (const alter of [
    ([a]) => (a.action.region = 'A 餐厅'),
    ([a]) => (a.action.region = '请不要把 A 餐厅东门店的位置发回群里'),
    ([a]) => (a.action.region = '请帮我查路线或把 A 餐厅东门店的位置发回群里'),
    ([a]) => (a.action.region = '请把 A 餐厅西门店的位置发回群里'),
    ([a]) => (a.action.region = '请把 A 餐厅东门店的位置发送到其他群'),
    ([a]) => (a.action.app_id = 'other'),
    ([, b]) => (b.action.name_ref = 'different'),
    ([, , c]) => (c.action.match = 'inferred'),
    ([, , c]) => (c.context.explicit_action = true),
    ([, , c]) => (c.current_view.app_id = 'stale'),
    ([, , c]) => (c.current_view.targets.d = structuredClone(c.current_view.targets.s1)),
    ([, , c]) => delete c.current_view.targets.s1
  ]) {
    const frames = path();
    alter(frames);
    assert.equal(linkedRequest(prepare(frames)), null, String(alter));
  }
  const frames = path(),
    last = structuredClone(frames.at(-1));
  last.revision++;
  last.available_at = new Date(Date.parse(last.available_at) + 100).toISOString();
  delete last.current_view.targets.s1;
  const full = [...frames, last];
  assert.ok(linkedRequest(prepare(full, [], { asOf: frames.at(-1).available_at })));
  assert.equal(linkedRequest(prepare(full)), null);
});

function returnFrames(kind, first, second) {
  const frames = path();
  const [a, , c] = frames;
  a.action = { type: 'tap', app_id: a.context.foreground_app_id, [kind]: first };
  c.action = { ...a.action, [kind]: second };
  c.context.foreground_app_id = a.context.foreground_app_id;
  c.current_view = structuredClone(a.current_view);
  return frames;
}

test('应用返回只报告同类引用，区分内容切换、未确认和取消', () => {
  for (const kind of ['media_ref', 'conversation_ref', 'order_ref']) {
    for (const [value, state] of [
      ['x', 'same_reference'],
      ['y', 'different_reference'],
      [null, 'unconfirmed']
    ]) {
      const frames = returnFrames(kind, 'x', value);
      const packet = forecast(frames);
      assert.equal(packet.task_context.return_state, state);
      assert.equal(packet.next_tasks.length, 0);
      assert.ok(isCurrent(packet, frames.at(-1)));
      assert.equal(isCurrent(packet, { ...frames.at(-1), revision: 9 }), false);
    }
  }
  const frames = returnFrames('order_ref', 'order', 'order');
  frames[0].action.type = 'order_cancelled';
  assert.equal(forecast(frames).task_context.return_state, 'closed');
});

test('已结束的来源不能再次挂起或进入恢复候选', () => {
  const { frames, memory } = structuredClone(primaryCases.find(c => c.id === 'group-share'));
  frames[1].action.type = 'task_cancelled';
  const ctx = prepare(frames, memory);
  assert.ok(!ctx.payload.branches.some(b => b.transition === 'resume'));
  const result = assemble(ctx, {
    task: 'place_lookup',
    intent: 'other',
    actions: ['s1'],
    prior: { seq: 40, type: 'group_chat' }
  });
  assert.deepEqual(result.suspended_tasks, []);
});

test('预组装快照不能绕过取消事件，接收时保留原数据', async () => {
  const frames = path();
  const prior = await predict(frames);
  frames[1].action.type = 'cancel';
  const { output } = await predict(frames, [], async () => prior);
  assert.deepEqual(output.suspended_tasks, []);
  assert.equal(output.current_task.source_task_id, null);
  assert.equal(output.next_tasks.length, 0);
  assert.equal(prior.output.next_tasks.length, 1);
});

test('前台回放与完整输出使用相同前缀，跨会话历史不进入模型，不读未来', async () => {
  const frames = owned(),
    log = history();
  const options = { foregroundHistory: log };
  const p = forecast(frames, options),
    pred = p.foreground_forecast;
  assert.deepEqual(pred.recent_app_ids, ['app_map', 'app_chat', 'music']);
  assert.equal(pred.candidate_count, 4);
  assert.equal(pred.age_ms, 3420);
  assert.equal(pred.timing.global_support, 31);
  assert.equal(pred.timing.median_remaining_ms, 6580);
  assert.ok(pred.outside && !pred.recent_app_ids.includes(pred.outside.app_id));
  const { output } = await predict(
    frames,
    [],
    async payload => {
      assert.deepEqual(payload, prepare(frames).payload);
      assert.ok(!JSON.stringify(payload).includes('old_app'));
      return { proposal: { task: 'place_lookup', intent: 'other', actions: [] } };
    },
    options
  );
  assert.deepEqual(output.foreground_forecast, pred);
  const future = Date.parse(frames[0].event_at) + 1;
  for (const extra of [
    { s: frames[0].session },
    { user_ref: 'different' },
    { t: future },
    { available_at: new Date(future).toISOString() }
  ]) {
    const item = { ...log[0], app: 'forbidden', ...extra };
    assert.deepEqual(forecast(frames, { foregroundHistory: [...log, item] }), p);
  }
  assert.equal(forecast(frames, { foregroundHistory: log.slice(0, 20) }).foreground_forecast.timing, null);
  assert.equal(forecast(frames.slice(1), options).foreground_forecast.timing, null);
  frames[1].context.personalization = false;
  assert.deepEqual(forecast(frames, options), forecast(frames));
});

test('无证据时不借入别人的应用，不把同应用刷新算作切换', () => {
  const frames = path(),
    options = { foregroundHistory: history() };
  assert.deepEqual(forecast(frames, options), forecast(frames));
  assert.equal(forecast(frames.slice(1)).foreground_forecast.candidate_count, 0);
  assert.equal(forecast(frames).foreground_forecast.candidate_count, 1);
  assert.throws(() => forecast(owned(), { foregroundHistory: history().reverse() }), /Unordered/);
  assert.throws(() => forecast(owned(), { foregroundHistory: {} }), /历史/);
  frames[1].event_at = frames[0].event_at;
  assert.equal(forecast(frames).foreground_forecast, null);
});

test('应用候选独立检查有效期、当前前台和额外名额', () => {
  const frames = owned(),
    last = frames.at(-1),
    gate = { enabled: true, nowMs: 5, deadlineMs: 10 };
  const packet = forecast(frames, { foregroundHistory: history() });
  assert.equal(canUseForeground(packet, last, gate), true);
  assert.equal(canUsePrediction(packet, last, gate), false);
  assert.equal(canUseForeground(packet, last, { ...gate, nowMs: 10 }), false);
  assert.equal(canUseForeground(packet, { ...last, revision: 2 }, gate), false);
  const f = packet.foreground_forecast;
  f.outside.app_id = f.recent_app_ids[1];
  assert.equal(canUseForeground(packet, last, gate), false);
});
