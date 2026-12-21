import test from 'node:test';
import assert from 'node:assert/strict';
import {primaryCases} from './cases.mjs';
import {forecast, predict, prepare} from './engine.mjs';
import {legacyFrame} from './model-input.mjs';

const sample = () => structuredClone(primaryCases.find(c => c.id === 'group-share'));
const answer = {model:'fixture', proposal:{task:null, intent:null, actions:[]}};

test('跨账号和退出登录只保留连续的当前账号轨迹，历史及旧观测不能进入任何模型模式', async () => {
  for (const user of ['second', undefined]) {
    const {frames, memory} = sample();
    for (const frame of frames) frame.context.user_ref = 'first';
    const last = frames.at(-1);
    frames[0].action.label = 'private-old';
    Object.assign(last.context, {user_ref:user, previous_completed_sessions:[['private-session']]});
    const before = structuredClone(frames);
    const options = {installedApps:['a','b','c'], foregroundHistory:[
      {user_ref:user, t:0, s:'prior', app:'private-history'}
    ]};
    for (const semanticFusion of [undefined, false, 'dependency', 'shadow', 'llm_final', 'grounded']) {
      let sent;
      const run = await predict(frames, memory, async payload => {
        sent = payload;
        return answer;
      }, {...options,semanticFusion});
      assert.deepEqual(sent.trajectory.map(row => row.event.seq), [last.seq]);
      assert.doesNotMatch(JSON.stringify(sent), /private-|previous_completed_sessions|user_ref|personal_L/);
      assert.equal(run.output.task_context, undefined);
      assert.equal(run.output.observed.events.length, 1);
    }
    assert.equal(forecast(frames, options).task_context, null);
    assert.deepEqual(frames, before);
  }
});

test('任一可见帧关闭个性化时，当前与旧版链路都不透传历史或任意扩展字段', () => {
  const {frames, memory} = sample();
  frames[0].context.personalization=false;
  const last=frames.at(-1);
  Object.assign(last.context, {extra:'private-extra',previous_completed_sessions:[['private-history']],
    ongoing:[{type:'audio_playback', notes:'private-ongoing'}],
    recent_device_state:{battery:45, unknown:'private-state'}});
  last.current_view.entities.e1={...last.current_view.entities.e1, private:'private-entity'};
  last.action.notes='private-action';
  memory.at(-1).custom='private-note';
  const ctx=prepare(frames, memory);
  assert.equal(ctx.payload.context.recent_device_state.battery,45);
  assert.deepEqual(ctx.payload.memory.map(m=>m.source),['ui_transition']);
  assert.doesNotMatch(JSON.stringify([ctx.payload,ctx.records,legacyFrame(last,ctx.allowHistory)]),/private-/);
  assert.equal(last.context.extra,'private-extra');
});

test('账户记忆必须与当前用户一致，模型只收到允许的记忆字段', () => {
  const {frames, memory}=sample();
  for (const frame of frames) frame.context.user_ref='user-A';
  memory[0].user_ref='user-A';
  memory[0].note='private-note';
  memory[1].user_ref='user-B';
  const {payload}=prepare(frames,memory);
  assert.deepEqual(payload.memory.map(row=>row.id),['m1','m3']);
  assert.doesNotMatch(JSON.stringify(payload), /user-A|user-B|private-note/);
  delete memory[0].user_ref;
  assert.deepEqual(prepare(frames,memory).payload.memory.map(row=>row.id),['m3']);
  frames.at(-1).context.personalization='false';
  assert.throws(()=>prepare(frames,memory), /个性化/);
});

test('不可通过已知候选字段嵌入未声明的对象', () => {
  const {frames}=sample();
  frames.at(-1).current_view.targets.r1.label={user_ref:'private'};
  assert.throws(()=>prepare(frames), /控件树/);
});
