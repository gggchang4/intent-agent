import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, bindRequestEvidence, coreText, createPredictionSession, forecast, predict, prepare } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { observation } from './fixtures/observation.mjs';
import { goal, proposal, respond, screen } from './fixtures/state.mjs';

const scene = '正在核对第 07 期刊物的目录。';
const intent = '整理 2024 年的访谈，为口述史项目编写索引。';
const copy = x => JSON.parse(JSON.stringify(x));

function verify(packet, frame, expectedScene, expectedIntent) {
  const expected = { scene: expectedScene, intent: expectedIntent };
  const wire = copy(toAgent2(copy(packet)));
  const read = readAgent2(wire, frame, {
    enabled: true, nowMs: 1, deadlineMs: 2, observation_id: packet.observation_id
  });
  assert.ok(read);
  assert.equal(read.context.trust, 'untrusted');
  assert.ok(Object.isFrozen(read.context));
  for (const actual of [coreText(packet), wire.context, read.context]) {
    assert.deepEqual({ scene: actual.scene, intent: actual.intent }, expected);
  }
  assert.equal(packet.scene.description, expectedScene);
  assert.equal(packet.intent.description, expectedIntent);
  return read;
}

test('text is invariant under reproducible auxiliary metadata corruption with and without UI', async () => {
  let seed = 58671;
  const value = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return [undefined, null, 0, 27, -2, 'unknown', false, 'insufficient', {}, [1], [99, -2],
      [null, 'k'], { toString: null }, 'other', ['bad'], true][seed >>> 28];
  };
  const fields = keys => Object.fromEntries(keys.split(' ').map(k => [k, value()]));
  for (const frame of [screen(null, { words: '第 07 期 目录 访谈' }), observation(12).frame]) {
    const frames = [frame], ctx = prepare(frames);
    for (let i = 0; i < 100; ++i) {
      const raw = copy({
        ...fields('task stage task_support actions evidence entity next rank support intent memory invalid_fields branch status primary_rank'),
        scene_description: scene,
        intents: [{ ...fields('action actions support object_type target evidence conflicts entity rank status'), description: intent }]
      });
      const sync = assemble(ctx, raw);
      const result = await predict(frames, [], respond(raw));
      assert.equal(result.error, null);
      for (const packet of [sync, result.output]) verify(packet, frame, scene, intent);
    }
  }
});

test('one damaged or missing head never supplies, suppresses or rewrites its sibling', async () => {
  const frame = screen();
  const variants = [
    [{ scene_description: scene }, scene, null],
    [{ intents: [{ description: intent }] }, null, intent],
    [{ scene_description: {}, intents: { description: intent } }, null, intent],
    [{ scene_description: scene, intents: [null, 42, {}, { description: [] }] }, scene, null],
    [{ scene_description: scene, intents: [{ description: '  ' }], scene_detail: 'extra' }, scene, null],
    [{ scene_description: '  ', intents: intent }, null, intent],
    [{ scene_description: 'token=synthetic', intents: [intent] }, null, intent],
    [{ scene_description: scene, intents: ['API_KEY:', 'synthetic'] }, scene, null],
    [{ scene_description: scene, intents: ['token=synthetic', { description: intent }] }, scene, intent],
    [{ task: 'other', intents: [], summary: scene, goal: intent }, null, null]
  ];
  const options = { installedApps: ['reader', 'timer', 'shop'] };
  const next = forecast([frame], options).next_app;
  assert.equal(next.status, 'available');
  for (const [raw, s, i] of variants) {
    const result = await predict([frame], [], respond(raw), options);
    verify(result.output, frame, s, i);
    assert.doesNotMatch(JSON.stringify(result.output), /synthetic/);
    assert.deepEqual(result.output.next_app, next);
  }
});

test('keep original order and every distinct sentence even with bad ranks or too many controls', async () => {
  const frame = screen();
  const goals = [intent, 'Consult the glossary', '翻訳を依頼する', '联系受访者\n约定下一次访谈'];
  const raw = { scene_description: scene,
    intents: [null, ...goals.map((description,i) => ({ description, rank: 9-i, support: i === 1 ? 'supported' : null })),
      { description: ' ' + intent + ' ' }] };
  const { output } = await predict([frame], [], respond(raw));
  const read = verify(output, frame, scene, goals.join('\n'));
  assert.equal(output.intent.primary_rank, null);
  assert.deepEqual(read.context.candidates.map(c => c.description), goals);
  assert.ok(output.intent.candidates.every(c => c.evidence.length === 0));
  const damaged = copy(output);
  Object.assign(damaged.intent, { candidates: { bad: true }, primary_rank: -99, status: 'failed' });
  Object.assign(damaged.scene, { task_type: {}, status: 'unknown' });
  verify(damaged, frame, scene, goals.join('\n'));
});

test('an independently affirmed new goal lifts abstention without undoing the earlier object veto', async () => {
  const sessionState = createPredictionSession();
  const entities = { x: { type: 'file', object_ref: 'orig', name: '素材' },
    y: { type: 'file', object_ref: 'new', name: '副本' } };
  const a = screen(null, { entities, action: { type: 'instruction', region: '停止分享素材', object_ref: 'orig' } });
  const b = screen(a, { entities, action: { type: 'instruction', region: '分享副本', object_ref: 'new' } });
  const veto = { seq: 1, entity: 'x', quote: '停止分享', action: 'share', object_type: 'file', state: 'withdraw' };
  const yes = { ...veto, seq: 2, entity: 'y', quote: '分享副本', state: 'affirm' };
  const ask = (frames, directives, p) => predict(frames, [], respond(p),
    { sessionState, requestEvidence: bindRequestEvidence(prepare(frames), directives) });
  const old = goal('share', [1], { entity: 'x', object_type: 'file', description: '分享素材。' });
  const now = goal('share', [2], { entity: 'y', object_type: 'file', description: '分享副本。' });
  const rejected = await ask([a], [veto], { scene_description: scene, intents: [{ description: old.description }] });
  verify(rejected.output, a, scene, null);
  const fresh = await ask([a,b], [veto, yes], proposal([2], [now]));
  verify(fresh.output, b, null, now.description);
  assert.equal(fresh.output.intent.candidates[0].action, 'share');
  const stale = await ask([a,b], [yes], proposal([2], [{ ...old, evidence: [2], description: null }]));
  assert.ok(stale.output.intent.candidates.every(c => c.support !== 'supported'));
  assert.ok(!sessionState.inspect().hypotheses.some(h => h.object_id === 'obj_1' && h.status === 'active'));
});
