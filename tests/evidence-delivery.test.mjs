import test from 'node:test';
import assert from 'node:assert/strict';
import { predict } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { goal, proposal, respond, screen } from './fixtures/state.mjs';

// Each simulated answer runs through a fresh prediction and the JSON consumer.
async function deliver(frames, reply) {
  const { output, error } = await predict(frames, [], respond(reply));
  assert.equal(error, null);
  const wire = JSON.parse(JSON.stringify(toAgent2(output)));
  const received = readAgent2(wire, frames.at(-1), {
    enabled: true, nowMs: 1, deadlineMs: 2, observation_id: output.observation_id
  });
  assert.ok(received);
  assert.equal(received.scene.status, output.scene.status);
  assert.equal(received.intent.status, output.intent.status);
  return { ...output, context: received.context };
}

function routeFrames(action) {
  const note = screen(null, { app: 'notes', tag: 'outing', words: '周末去松林公园', action });
  const map = screen(note, { app: 'map', tag: 'route', words: '路线规划', action: { type: 'switch_app' } });
  const walk = screen(map, { app: 'map', tag: 'route', words: '步行路线', action: { type: 'tap' } });
  return [note, map, walk];
}

const routeScene = '用户正在查看步行路线。';
const routeGoal = '用户可能想规划步行路线。';
const destinationGoal = '用户可能想规划去松林公园的步行路线。';
const routeReply = (evidence, description) => proposal([3], [
  goal('navigate', evidence, { object_type: 'location', description })
], { task: 'route_planning', scene_description: routeScene });

test('被动旧屏不能参与意图引证，也不能删掉旧帧后沿用仅在旧屏出现的目的地', async () => {
  const frames = routeFrames();
  for (const text of [routeGoal, destinationGoal]) {
    const out = await deliver(frames, routeReply([1, 2, 3], text));
    assert.equal(out.context.scene, routeScene);
    assert.equal(out.intent.status, 'failed');
    assert.deepEqual(out.invalid_fields, ['intent']);
    assert.deepEqual(out.intent.candidates, []);
    assert.equal(out.context.intent, null);
    assert.deepEqual(out.context.candidates, []);
  }
  for (const refs of [[2, 3], [3]]) {
    const out = await deliver(frames, routeReply(refs, routeGoal));
    assert.deepEqual(out.intent.candidates[0].evidence, refs);
    assert.equal(out.context.intent, routeGoal);
  }
});

test('可追溯的跨应用来源与当前活动共同支持具体目的，单独引用历史仍失败', async () => {
  const frames = routeFrames({ type: 'tap' });
  const valid = await deliver(frames, routeReply([1, 3], destinationGoal));
  assert.deepEqual(valid.intent.candidates[0].evidence, [1, 3]);
  assert.equal(valid.context.intent, destinationGoal);
  const old = await deliver(frames, routeReply([1], destinationGoal));
  assert.equal(old.intent.status, 'failed');
  assert.equal(old.context.intent, null);
  const mixed = await deliver(frames, { ...routeReply([1, 3], destinationGoal), evidence: [1, 3] });
  assert.equal(mixed.scene.status, 'failed');
  assert.equal(mixed.context.scene, null);
  assert.equal(mixed.context.intent, destinationGoal);
});

test('词表外的可见活动能独立交付，具体参数未知也可以表达有依据的整体目标', async () => {
  const frames = [screen(null, { app: 'audio', words: '音调转换 原调 目标调' })];
  const scene = { task: 'other', stage: 'other', scene_description: '用户正在查看音调转换界面。' };
  const unclear = await deliver(frames, proposal([1], [], { ...scene, task_support: 'insufficient' }));
  assert.equal(unclear.scene.status, 'insufficient');
  assert.equal(unclear.context.scene, null);
  for (const task_support of [null, 'unsupported']) {
    const invalid = await deliver(frames, proposal([1], [], { ...scene, task_support }));
    assert.equal(invalid.scene.status, 'failed');
    assert.equal(invalid.context.scene, null);
  }
  const visible = await deliver(frames, proposal([1], [], scene));
  assert.equal(visible.scene.status, 'available');
  assert.equal(visible.context.scene, scene.scene_description);
  assert.equal(visible.intent.status, 'insufficient');
  assert.equal(visible.context.intent, null);
  const description = '用户可能想给音频转调。';
  const purpose = goal('other', [1], { object_type: 'other', description });
  const out = await deliver(frames, proposal([1], [purpose], scene));
  assert.equal(out.intent.status, 'available');
  assert.equal(out.context.scene, scene.scene_description);
  assert.equal(out.context.intent, description);
});

test('窗口错位且当前无可读节点时，旧屏不能代替当前证据', async () => {
  const before = screen(null, { app: 'map', words: '步行路线' });
  const now = screen(before, { app: 'map', kind: 'shifted', action: { type: 'tap' } });
  const empty = proposal([], [], { task: null, stage: null, task_support: 'insufficient' });
  const stale = { ...routeReply([1], routeGoal), evidence: [1] };
  for (const reply of [empty, stale]) {
    const out = await deliver([before, now], reply);
    assert.equal(out.scene.status, 'insufficient');
    assert.equal(out.intent.status, 'insufficient');
    assert.equal(out.context.scene, null);
    assert.equal(out.context.intent, null);
  }
});


test('不存在的帧、只有历史来源的反证都不能支持当前目标', async () => {
  const frames = routeFrames({ type: 'tap' });
  for (const patch of [{ evidence: [3, 99] }, { conflicts: [1] }, { conflicts: [3, 99] }]) {
    const reply = routeReply([1, 3], destinationGoal);
    Object.assign(reply.intents[0], patch);
    const out = await deliver(frames, reply);
    assert.equal(out.context.scene, routeScene);
    assert.equal(out.intent.status, 'failed');
    assert.equal(out.context.intent, null);
  }
});
