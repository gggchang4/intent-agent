import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, forecast, prepare } from '../demo/engine.mjs';
import { primaryCases } from './fixtures/cases.mjs';
import { extraCases } from './fixtures/cases-extra.mjs';
import { holdoutCases } from './fixtures/holdout.mjs';
import forecastExample from './fixtures/forecast.json' with { type: 'json' };
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { canUseBehavior, canUseForeground, canUsePrediction } from '../demo/snapshot.mjs';

const cases = [...primaryCases, ...extraCases, ...holdoutCases];

// Use the recorded expectation only to script a model reply for projection tests.
function row(id) {
  const { frames, memory, gold } = structuredClone(cases.find(c => c.id === id));
  const ctx = prepare(frames, memory);
  const action = ctx.options.find(o => o.target_id === gold.action?.target_id && o.type === gold.action?.type);
  const branch = ctx.payload.branches.find(b => b.via === action?.key && b.type === gold.next_task_type);
  const output = assemble(ctx, {
    task: gold.task_type,
    stage: gold.stage,
    intent: gold.intent,
    evidence: ctx.prefix.map(f => f.seq),
    actions: action ? [action.key] : [],
    branch: branch?.key
  });
  return { frames, output };
}

const gate = { enabled: true, nowMs: 99, deadlineMs: 100 };

test('19 条完整预测和本地预判均为确定性投影，不修改输入或共享可变对象', () => {
  assert.equal(cases.length, 19);
  for (const { id } of cases) {
    const { frames, output } = row(id);
    const latest = frames.at(-1);
    for (const snapshot of [output, forecast(frames)]) {
      const before = structuredClone(snapshot);
      const first = toAgent2(snapshot);
      const second = toAgent2(snapshot);
      assert.deepEqual(first, second, id);
      const s = readAgent2(JSON.parse(JSON.stringify(first)), latest, gate);
      assert.deepEqual(s, second.semantic, id);
      assert.equal(!!s.next_behavior, canUseBehavior(snapshot, latest, gate), id);
      assert.equal(!!s.app_forecast, canUseForeground(snapshot, latest, gate), id);
      assert.equal(!!(s.next_actions.length || s.next_tasks.length), canUsePrediction(snapshot, latest, gate), id);
      const forbidden =
        /"(events|summary|memory_refs|memory_evidence|basis|evidence|user_ref|target_id|task_id|id|object_id|conversation_ref|label|why|observed|transition_evidence|view|session)":/;
      assert.doesNotMatch(JSON.stringify(s), forbidden, id);
      first.semantic.next_actions.push({});
      if (first.semantic.app_forecast) first.semantic.app_forecast.destinations[0].rank_weight = 100;
      if (first.semantic.scene.ongoing?.length) first.semantic.scene.ongoing[0].type = 'changed';
      assert.deepEqual(snapshot, before, id);
    }
  }
});

test('分享后即时留在地图、恢复原群聊、下一应用为微信，目标文本不引用原始解释', () => {
  const { output: o } = row('group-share');
  const marker = '历史记忆 m12345 曾选择 17/20 次';
  o.user_intents[0].goal = o.current_task.goal = o.scene.micro_scene = o.summary = marker;
  o.next_tasks[0].goal = o.suspended_tasks[0].stage = o.next_actions[0].label = marker;
  o.current_task.object.name = o.observed.user_ref = marker;
  o.foreground_forecast.destinations[0].notes = marker;
  const { semantic: s } = toAgent2(o);
  assert.ok(!JSON.stringify(s).includes(marker));
  assert.deepEqual(s.current_task, { type: 'place_lookup', stage: 'details', goal: '查看地点详情' });
  assert.deepEqual(s.intent, { type: 'share_location', goal: '把位置分享回原群聊' });
  assert.equal(s.next_behavior, 'share');
  assert.equal(s.next_actions[0].expected_foreground_app_id, 'app_map');
  assert.deepEqual(s.next_tasks, [
    { type: 'group_chat', app_id: 'app_chat', transition: 'resume', via_action_rank: 1, resume_rank: 1 }
  ]);
  assert.deepEqual(s.suspended_tasks, [{ type: 'group_chat', app_id: 'app_chat' }]);
  assert.equal(s.app_forecast.given_next_in_session, true);
  assert.equal(s.app_forecast.candidate_count, 1);
  assert.deepEqual(s.app_forecast.destinations, [{ app_id: 'app_chat', rank_weight: 1 }]);
  assert.equal(s.app_forecast.timing, null);
});

test('去重按实际顺序重绑动作与挂起来源，条件任务保留独立名次', () => {
  const { output: o } = row('group-share');
  const first = o.next_actions[0];
  o.next_actions.unshift({ ...first, id: 'copy' });
  o.next_actions.push({ id: 'back', type: 'back' }, { id: 'route', type: 'tap', operation: 'route' });
  o.suspended_tasks.unshift({ ...o.suspended_tasks[0], id: 'other' });
  o.conditional_tasks = [
    { ...o.next_tasks[0] },
    { ...o.next_tasks[0], via_action_id: 'missing' },
    { task_type: 'route_planning', via_action_id: 'route', transition: 'new' }
  ];
  const s = toAgent2(o).semantic;
  assert.deepEqual(
    s.next_actions.map(a => a.type),
    ['tap', 'back', 'tap']
  );
  assert.equal(s.next_tasks[0].via_action_rank, 1);
  assert.equal(s.next_tasks[0].resume_rank, 1);
  assert.equal(s.conditional_tasks.length, 1);
  assert.equal(s.conditional_tasks[0].via_action_rank, 3);
  assert.equal(toAgent2(row('parcel-carrier-and-code').output).semantic.next_actions.length, 1);
});

test('区分未知、确认没有活动、背景播放、无意图、未知目的和未知目标应用', () => {
  const idle = toAgent2(row('idle-refresh').output).semantic;
  assert.equal(idle.current_task, null);
  assert.equal(idle.intent, null);
  assert.deepEqual(idle.scene.ongoing, []);
  const music = row('music-and-chat').output;
  music.observed.ongoing.push({ ...music.observed.ongoing[0], task_id: 'extra' });
  assert.deepEqual(toAgent2(music).semantic.scene.ongoing, [
    { app_id: 'app_music', type: 'audio_playback', status: 'playing' }
  ]);
  const packet = row('idle-refresh').output;
  packet.observed.ongoing = null;
  packet.user_intents = [{ intent_type: 'other' }];
  packet.next_behavior = { type: 'input', specificity: 'behavior_only', action_ids: [] };
  const coarse = toAgent2(packet).semantic;
  assert.equal(coarse.next_behavior, 'input');
  assert.equal(coarse.scene.ongoing, null);
  assert.deepEqual(coarse.next_actions, []);
  assert.deepEqual(coarse.intent, { type: 'other', goal: null });
  const payment = toAgent2(row('checkout-submit').output).semantic.next_tasks[0];
  assert.equal(payment.transition, 'new');
  assert.equal(payment.app_id, null);
});

test('无具体动作时仍保留前台分布和时长，独立提名不与前三合并', () => {
  const input = structuredClone(forecastExample);
  const packet = forecast(input.frames, input);
  const f = packet.foreground_forecast;
  const { semantic: s, meta } = toAgent2(packet);
  assert.equal(meta.as_of, input.frames.at(-1).available_at);
  assert.deepEqual(s.next_actions, []);
  assert.equal(s.next_behavior, null);
  assert.equal(s.app_forecast.candidate_count, 4);
  assert.deepEqual(s.app_forecast.destinations, f.destinations);
  assert.deepEqual(s.app_forecast.outside, f.outside);
  assert.equal(f.outside.app_id, f.destinations[2].app_id);
  assert.notEqual(f.outside.rank_weight, f.destinations[2].rank_weight);
  assert.equal(s.app_forecast.timing.median_remaining_ms, 10580);
  assert.deepEqual(s.app_forecast.timing.cdf, f.timing.cdf);
  f.timing.cdf[1].probability = -1;
  assert.equal(toAgent2(packet).semantic.app_forecast.timing, null);
  f.destinations[0].rank_weight = 2;
  assert.equal(toAgent2(packet).semantic.app_forecast, null);
});

test('验收在消费时重新检查会话、页面、前台、修订、版本及单调时钟', () => {
  const { output, frames } = row('group-share');
  const envelope = toAgent2(output),
    last = frames.at(-1);
  assert.equal(readAgent2(envelope, last, gate), envelope.semantic);
  for (const patch of [
    { session: 'other' },
    { seq: 43 },
    { revision: 2 },
    { schema_version: 2 },
    { context: { foreground_app_id: 'other' } },
    { current_view: { ...last.current_view, id: 'changed' } }
  ]) {
    assert.equal(readAgent2(envelope, { ...last, ...patch }, gate), null);
  }
  for (const patch of [{ nowMs: 100 }, { deadlineMs: 50 }, { enabled: false }, { nowMs: NaN }])
    assert.equal(readAgent2(envelope, last, { ...gate, ...patch }), null);
  assert.equal(readAgent2(envelope, last), null);
  envelope.meta.version++;
  assert.equal(readAgent2(envelope, last, gate), null);
  assert.throws(() => toAgent2({ ...output, schema_version: 2 }), /快照/);
  assert.throws(() => toAgent2({ frames }), /快照/);
});

test('应用排序来源与权重类型仅进入传输元数据，既有语义和时限校验不变', () => {
  const input = structuredClone(forecastExample);
  const packet = forecast(input.frames, input),
    f = packet.foreground_forecast;
  const baseline = toAgent2(packet),
    latest = input.frames.at(-1);
  assert.ok(!('app_rank_source' in baseline.meta) && !('app_weight_kind' in baseline.meta));
  for (const [source, kind] of [
    ['model', 'ordinal'],
    ['fallback', 'statistical'],
    ['single', 'statistical']
  ]) {
    Object.assign(f, { rank_source: source, weight_kind: kind, reason: 'internal', prior: [{ secret: true }] });
    const projected = toAgent2(packet);
    assert.deepEqual(projected, {
      meta: { ...baseline.meta, app_rank_source: source, app_weight_kind: kind },
      semantic: baseline.semantic
    });
    assert.deepEqual(readAgent2(projected, latest, gate), baseline.semantic);
    assert.equal(readAgent2(projected, latest, { ...gate, nowMs: 100 }), null);
    assert.equal(readAgent2(projected, { ...latest, revision: latest.revision + 1 }, gate), null);
  }
  for (const [source, kind] of [
    ['internal', 'ordinal'],
    ['model', 'private'],
    [{}, 'statistical'],
    ['fallback', 'ordinal'],
    ['model', 'statistical'],
    ['none', 'statistical']
  ]) {
    Object.assign(f, { rank_source: source, weight_kind: kind });
    assert.deepEqual(toAgent2(packet), baseline);
  }
});

test('桌面可作即时动作结果，不能作独立应用预测起点、候选或集合外提名', () => {
  const { output, frames } = row('group-share');
  const last = frames.at(-1);
  output.next_actions[0].expected_foreground_app_id = 'home';
  const envelope = toAgent2(output);
  assert.equal(envelope.semantic.next_actions[0].expected_foreground_app_id, 'home');
  assert.ok(envelope.semantic.app_forecast);
  for (const id of ['home', 'com.ohos.sceneboard', 'system_overlay', 'locked', 'app_map']) {
    for (const key of ['outside', 'destinations']) {
      const bad = structuredClone(output);
      const entry = { app_id: id, rank_weight: 1 };
      bad.foreground_forecast[key] = key === 'outside' ? entry : [entry];
      assert.equal(canUseForeground(bad, last, gate), false);
      assert.equal(toAgent2(bad).semantic.app_forecast, null);
      const legacy = structuredClone(envelope);
      legacy.semantic.app_forecast[key] = bad.foreground_forecast[key];
      const accepted = readAgent2(legacy, last, gate);
      assert.equal(accepted.app_forecast, null);
      assert.deepEqual(accepted.next_actions, envelope.semantic.next_actions);
    }
  }
  output.foreground_forecast.recent_app_ids.push('home');
  assert.equal(toAgent2(output).semantic.app_forecast, null);
  output.foreground_forecast.recent_app_ids.pop();
  output.observed.foreground_app_id = output.foreground_forecast.current_app_id = 'home';
  assert.equal(toAgent2(output).semantic.app_forecast, null);
});
