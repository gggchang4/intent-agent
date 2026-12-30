import test from 'node:test';
import assert from 'node:assert/strict';
import { primaryCases } from './fixtures/cases.mjs';
import { forecast, prepare } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { present } from '../demo/delivery/output.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';

const sample = () => structuredClone(primaryCases.find(c => c.id === 'group-share'));
const answer = { model: 'fixture', proposal: { task: null, intent: null, actions: [] } };

test('跨账号和退出登录只保留连续的当前账号轨迹，历史及旧观测不能进入任何模型模式', async () => {
  for (const user of ['second', undefined]) {
    const { frames, memory } = sample();
    for (const frame of frames) frame.context.user_ref = 'first';
    const last = frames.at(-1);
    frames[0].action.label = 'private-old';
    Object.assign(last.context, { user_ref: user, previous_completed_sessions: [['private-session']] });
    const before = structuredClone(frames);
    const options = {
      installedApps: ['a', 'b', 'c'],
      foregroundHistory: [{ user_ref: user, t: 0, s: 'prior', app: 'private-history' }]
    };
    for (const semanticFusion of [undefined, false, 'dependency', 'shadow', 'llm_final', 'grounded']) {
      let sent;
      const run = await predict(
        frames,
        memory,
        async payload => {
          sent = payload;
          return answer;
        },
        { ...options, semanticFusion }
      );
      assert.deepEqual(
        sent.trajectory.map(row => row.event.seq),
        [last.seq]
      );
      assert.doesNotMatch(JSON.stringify(sent), /private-|previous_completed_sessions|user_ref|personal_L/);
      assert.equal(run.output.task_context, undefined);
      assert.equal(run.output.observed.events, undefined);
      assert.doesNotMatch(JSON.stringify(run.output), /private-|previous_completed_sessions|user_ref|personal_L/);
    }
    assert.equal(prepare(frames, [], options).taskContext, null);
    assert.deepEqual(frames, before);
  }
});

test('任一可见帧关闭个性化时，模型请求和完整快照都不透传历史或任意扩展字段', async () => {
  const { frames, memory } = sample();
  frames[0].context.personalization = false;
  const last = frames.at(-1);
  Object.assign(last.context, {
    extra: 'private-extra',
    previous_completed_sessions: [['private-history']],
    ongoing: [{ type: 'audio_playback', notes: 'private-ongoing' }],
    recent_device_state: { battery: 45, unknown: 'private-state' }
  });
  last.current_view.entities.e1 = { ...last.current_view.entities.e1, private: 'private-entity' };
  last.action.notes = 'private-action';
  memory.at(-1).custom = 'private-note';
  const ctx = prepare(frames, memory);
  assert.equal(ctx.payload.context.recent_device_state.battery, 45);
  assert.deepEqual(
    ctx.payload.memory.map(m => m.source),
    ['ui_transition']
  );
  assert.doesNotMatch(JSON.stringify(ctx.payload), /private-/);
  assert.equal(last.context.extra, 'private-extra');
  const run = await predict(frames, memory, async () => ({
    model: 'fixture',
    proposal: { task: 'place_lookup', intent: 'other', entity: 'e1', actions: [] }
  }));
  assert.doesNotMatch(JSON.stringify(run.output), /private-|previous_completed_sessions/);
});

test('慢速结果与本地预判在消费时都拒绝同版本跨账号、退出登录或截点变化', async () => {
  const gate = { enabled: true, nowMs: 1, deadlineMs: 10 };
  for (const owner of ['account-A', undefined]) {
    for (const personalization of [true, false]) {
      const { frames } = sample();
      for (const f of frames) Object.assign(f.context, { user_ref: owner, personalization });
      const latest = frames.at(-1);
      const { output } = await predict(frames, [], async () => answer);
      for (const packet of [forecast(frames), output]) {
        const envelope = JSON.parse(JSON.stringify(toAgent2(present(packet))));
        assert.deepEqual(readAgent2(envelope, latest, gate), { ...envelope.semantic, context: envelope.context });
        assert.doesNotMatch(JSON.stringify(envelope), /account-A|user_ref/);
        assert.ok(!('account_scope' in envelope.semantic));
        for (const user_ref of ['account-B', owner ? undefined : 'account-A']) {
          const other = { ...latest, context: { ...latest.context, user_ref } };
          assert.equal(readAgent2(envelope, other, gate), null);
        }
        assert.equal(readAgent2(envelope, { ...latest, available_at: '2000-01-01T00:00:00Z' }, gate), null);
      }
    }
  }
});

test('账户记忆必须与当前用户一致，模型只收到允许的记忆字段', () => {
  const { frames, memory } = sample();
  for (const frame of frames) frame.context.user_ref = 'user-A';
  memory[0].user_ref = 'user-A';
  memory[0].note = 'private-note';
  memory[1].user_ref = 'user-B';
  const { payload } = prepare(frames, memory);
  assert.deepEqual(
    payload.memory.map(row => row.id),
    ['m1', 'm3']
  );
  assert.doesNotMatch(JSON.stringify(payload), /user-A|user-B|private-note/);
  delete memory[0].user_ref;
  assert.deepEqual(
    prepare(frames, memory).payload.memory.map(row => row.id),
    ['m3']
  );
  memory.at(-1).user_ref = 'user-A';
  frames.at(-1).context.personalization = false;
  assert.deepEqual(prepare(frames, memory).payload.memory, []);
  frames.at(-1).context.personalization = 'false';
  assert.throws(() => prepare(frames, memory), /个性化/);
});

test('不可通过已知候选字段嵌入未声明的对象', () => {
  const { frames } = sample();
  frames.at(-1).current_view.targets.r1.label = { user_ref: 'private' };
  assert.throws(() => prepare(frames), /控件树/);
});
