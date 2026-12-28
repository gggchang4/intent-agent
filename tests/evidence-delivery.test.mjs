import test from 'node:test';
import assert from 'node:assert/strict';
import { createPredictionSession, predict } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { goal, proposal, respond, screen } from './fixtures/state.mjs';

// Each simulated answer runs through a fresh prediction and the JSON consumer.
async function deliver(frames, reply) {
  const scene = reply.scene_description ?? null;
  const intent = reply.intents[0]?.description ?? null;
  const sessionState = createPredictionSession();
  const { output, error } = await predict(frames, [], respond(reply), { sessionState });
  assert.equal(error, null);
  const wire = JSON.parse(JSON.stringify(toAgent2(output)));
  const received = readAgent2(wire, frames.at(-1), {
    enabled: true, nowMs: 1, deadlineMs: 2, observation_id: output.observation_id
  });
  assert.ok(received);
  assert.equal(received.scene.status, output.scene.status);
  assert.equal(received.intent.status, output.intent.status);
  assert.equal(output.scene.status, scene ? 'available' : 'insufficient');
  assert.equal(output.intent.status, intent ? 'available' : 'insufficient');
  assert.equal(output.scene.description, scene);
  assert.equal(output.intent.description, intent);
  assert.equal(received.context.trust, 'untrusted');
  assert.equal(received.context.scene, scene);
  assert.equal(received.context.intent, intent);
  assert.deepEqual(received.context.candidates, intent ? [{ rank: 1, description: intent }] : []);
  return { ...output, hypotheses: sessionState.inspect().hypotheses };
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

test('被动旧屏混入引用时整组证据失效，正文照常传递，不能只删错帧建立假设', async () => {
  const frames = routeFrames();
  for (const text of [routeGoal, destinationGoal]) {
    const out = await deliver(frames, routeReply([1, 2, 3], text));
    assert.deepEqual(out.invalid_fields, ['intent']);
    assert.deepEqual(out.scene.evidence, [3]);
    assert.deepEqual(out.intent.candidates, [{ evidence: [] }]);
    assert.deepEqual(out.hypotheses, []);
  }
  for (const refs of [[2, 3], [3]]) {
    const out = await deliver(frames, routeReply(refs, routeGoal));
    assert.deepEqual(out.intent.candidates[0].evidence, refs);
    assert.deepEqual(out.hypotheses[0].evidence, refs);
  }
});

test('场景与意图独立核验引用，跨应用来源需锚定当前活动才能进入假设', async () => {
  const frames = routeFrames({ type: 'tap' });
  const valid = await deliver(frames, routeReply([1, 3], destinationGoal));
  assert.deepEqual(valid.intent.candidates[0].evidence, [1, 3]);
  assert.deepEqual(valid.hypotheses[0].evidence, [1, 3]);
  const old = await deliver(frames, routeReply([1], destinationGoal));
  assert.deepEqual(old.scene.evidence, [3]);
  assert.deepEqual(old.intent.candidates, [{ evidence: [] }]);
  assert.deepEqual(old.hypotheses, []);
  const mixed = await deliver(frames, { ...routeReply([1, 3], destinationGoal), evidence: [1, 3] });
  assert.deepEqual(mixed.invalid_fields, ['scene']);
  assert.deepEqual(mixed.scene.evidence, []);
  assert.equal(mixed.scene.task_type, null);
  assert.deepEqual(mixed.intent.candidates[0].evidence, [1, 3]);
  assert.deepEqual(mixed.hypotheses[0].evidence, [1, 3]);
});

test('词表外活动按正文独立交付，支持度只影响结构化元数据', async () => {
  const frames = [screen(null, { app: 'audio', words: '音调转换 原调 目标调' })];
  const scene = { task: 'other', stage: 'other', scene_description: '用户正在查看音调转换界面。' };
  for (const task_support of ['insufficient', null, 'unsupported']) {
    const out = await deliver(frames, proposal([1], [], { ...scene, task_support }));
    assert.equal(out.scene.task_type, null);
    assert.equal(out.scene.stage, null);
    assert.deepEqual(out.scene.evidence, []);
    assert.deepEqual(out.invalid_fields, task_support === 'insufficient' ? undefined : ['scene']);
  }
  const visible = await deliver(frames, proposal([1], [], scene));
  assert.equal(visible.scene.task_type, 'other');
  assert.deepEqual(visible.scene.evidence, [1]);
  const description = '用户可能想给音频转调。';
  for (const support of ['inferred', 'insufficient', null, 'unsupported']) {
    const purpose = goal('other', [1], { object_type: 'other', description, support });
    const out = await deliver(frames, proposal([1], [purpose], scene));
    assert.deepEqual(out.scene.evidence, [1]);
    assert.deepEqual(out.intent.candidates[0].evidence, support === 'inferred' ? [1] : []);
  }
});

test('当前窗口无可读节点时不借旧屏建立假设，空答与本轮有限描述分开处理', async () => {
  const before = screen(null, { app: 'map', words: '步行路线' });
  const now = screen(before, { app: 'map', kind: 'shifted', action: { type: 'tap' } });
  const empty = proposal([], [], { task: null, stage: null, task_support: 'insufficient' });
  const partial = { ...routeReply([1], routeGoal), evidence: [1], scene_description: '用户正在地图应用内操作。' };
  for (const reply of [empty, partial]) {
    const out = await deliver([before, now], reply);
    assert.deepEqual(out.scene.evidence, []);
    assert.equal(out.scene.task_type, null);
    assert.deepEqual(out.intent.candidates.flatMap(c => c.evidence), []);
    assert.deepEqual(out.hypotheses, []);
  }
});

test('不存在的帧和无当前锚点的反证不能写入状态，合法反证也不否决模型原句', async () => {
  const frames = routeFrames({ type: 'tap' });
  for (const patch of [{ evidence: [3, 99] }, { conflicts: [1] }, { conflicts: [3, 99] }]) {
    const reply = routeReply([1, 3], destinationGoal);
    Object.assign(reply.intents[0], patch);
    const out = await deliver(frames, reply);
    assert.deepEqual(out.invalid_fields, ['intent']);
    assert.deepEqual(out.intent.candidates, [{ evidence: [] }]);
    assert.deepEqual(out.hypotheses, []);
  }
  const reply = routeReply([1, 3], destinationGoal);
  reply.intents[0].conflicts = [3];
  const out = await deliver(frames, reply);
  assert.equal(out.hypotheses[0].status, 'conflict');
  assert.deepEqual(out.hypotheses[0].conflicts, [3]);
});
