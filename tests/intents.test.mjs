import { present } from '../demo/delivery/output.mjs';
import { observedTap, withObservation } from './fixtures/executed.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../demo/runtime/finalize.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { prepare } from '../demo/runtime/prepare.mjs';
import { toAgent2 } from '../demo/agent2.mjs';
import { observation } from './fixtures/observation.mjs';
import { primaryCases } from './fixtures/cases.mjs';

function example() {
  const { frame, v } = observation(12);
  v.entities = { left: { type: '实验记录', name: 'private-L' }, right: { type: '星图', name: 'private-R' } };
  const control = entity_ref => ({
    actions: ['tap'],
    operation: 'explore',
    behavior: 'browse',
    entity_ref,
    label: '查看'
  });
  v.targets = { a: control('left'), b: control('right') };
  const first = {
    action: 'share',
    object_type: 'file',
    target: 'group',
    entity: 'left',
    actions: ['a'],
    evidence: [1],
    support: 'inferred'
  };
  const second = {
    action: 'read',
    object_type: 'content',
    entity: 'right',
    actions: ['b'],
    evidence: [1],
    support: 'supported'
  };
  const proposal = {
    task: 'other',
    task_support: 'supported',
    evidence: [1],
    intents: [first, second],
    actions: ['a', 'b']
  };
  return { frame, proposal, first, second };
}

test('独立证据决定主候选和步骤，不同对象上的同名操作在投影后仍一一对应', async () => {
  const { frame, proposal } = example();
  const unverified = assemble(prepare([frame]), proposal);
  assert.ok(unverified.user_intents.every(row => row.support === 'inferred'));
  assert.equal(toAgent2(present(unverified)).semantic.intent.primary_rank, null);
  const frames = withObservation(frame, 'read', 'content', 'right');
  const { output } = await predict(frames, [], async () => ({ model: 'mock', proposal }), {
    semanticMode: 'enhanced'
  });
  assert.deepEqual(
    output.user_intents.map(i => i.action),
    ['read', 'share']
  );
  assert.deepEqual(
    output.next_actions.map(a => a.target_id),
    ['b', 'a']
  );
  assert.deepEqual(
    output.next_actions.map(a => a.intent_ids),
    [['i1'], ['i2']]
  );
  const { semantic } = toAgent2(present(output));
  assert.equal(semantic.intent.primary_rank, 1);
  assert.deepEqual(semantic.intent.candidates.map(i => [i.action, i.support]), [['read','supported'], ['share','inferred']]);
  assert.equal(output.next_actions.length, 2);
  for (const [index, row] of output.user_intents.entries()) {
    assert.equal(row.object_id, output.next_actions[index].object_id);
  }
  assert.notEqual(output.next_actions[0].object_id, output.next_actions[1].object_id);
  assert.equal(semantic.next_actions, undefined);
  assert.doesNotMatch(JSON.stringify(semantic), /private|left|right|obj_|星图/);
});

test('同级候选不给多数票，独立的前置操作不受目标排序影响', () => {
  const { frame, proposal, first, second } = example();
  const ctx = prepare([frame]);
  first.support = 'supported';
  proposal.intents.push(structuredClone(second));
  const result = assemble(ctx, proposal);
  assert.equal(result.user_intents.length, 2);
  assert.deepEqual(
    result.next_actions.map(a => a.target_id),
    ['a', 'b']
  );
  assert.equal(toAgent2(present(result)).semantic.intent.primary_rank, null);
  first.support = 'inferred';
  first.actions = [];
  assert.deepEqual(
    assemble(ctx, proposal).next_actions.map(a => a.target_id),
    ['a', 'b']
  );
});

test('候选必须引用本次观察和真实操作，无效候选不从顶层或其他候选借用证据', () => {
  const { frame, proposal, first } = example();
  const ctx = prepare([frame]);
  for (const patch of [
    { evidence: [] },
    { evidence: undefined },
    { evidence: [1, 999] },
    { evidence: '1' },
    { action: 'private-secret' },
    { entity: 'unknown' },
    { entity: 'right' },
    { object_type: 'private-object' },
    { actions: ['not-a-choice'] },
    { target: 'source' },
    { target: 'private-name' },
    { support: 'insufficient' },
    { support: 'certain' },
    { actions: 'a' }
  ]) {
    const result = assemble(ctx, { ...proposal, intents: [{ ...first, ...patch }] });
    assert.deepEqual(result.user_intents, [], JSON.stringify(patch));
    assert.equal(result.semantic_state.intent.status, 'insufficient');
    assert.deepEqual(
      result.next_actions.map(a => a.intent_ids),
      [[], []]
    );
  }
});

test('强证据换首选后清除原分支，不能恢复已经结束的任务', () => {
  const { frames } = structuredClone(primaryCases[0]);
  const unverified = prepare(frames);
  const verified = structuredClone(frames);
  verified[2].current_view.entities.e1.object_ref = 'seen';
  observedTap(verified[1], verified[2], 'navigate', 'location', null, 'seen');
  const ctx = prepare(verified);
  const branch = ctx.branches.find(b => b.via === 's1' && b.transition === 'resume');
  const share = {
    action: 'share',
    object_type: 'location',
    target: 'source',
    entity: 'e1',
    evidence: [40, 42],
    support: 'inferred',
    actions: ['s1']
  };
  const route = {
    action: 'navigate',
    object_type: 'location',
    entity: 'e1',
    evidence: [42],
    support: 'supported',
    actions: ['r1']
  };
  const p = {
    task: 'place_lookup',
    intents: [share, route],
    evidence: [42],
    actions: ['s1', 'r1'],
    branch: branch.key
  };
  const tentative = assemble(unverified, p);
  assert.equal(tentative.next_actions[0].target_id, 's1');
  assert.ok(tentative.user_intents.every(row => row.support === 'inferred'));
  const out = assemble(ctx, p);
  assert.equal(out.next_actions[0].target_id, 'r1');
  assert.equal(out.user_intents.length, 2);
  assert.deepEqual(out.next_tasks, []);
  assert.deepEqual(out.suspended_tasks, []);
  frames[1].action.type = 'task_cancelled';
  const closed = assemble(prepare(frames), p);
  assert.deepEqual(
    closed.user_intents.map(i => i.intent_type),
    ['check_route']
  );
  assert.deepEqual(closed.suspended_tasks, []);
});

test('任务关闭后旧证据不能单独支持当前目标，后续新事件仍可独立支持', () => {
  const { frames } = structuredClone(primaryCases[0]);
  const goal = { action: 'navigate', object_type: 'location', entity: 'e1', support: 'supported' };
  const run = (ctx, evidence) => assemble(ctx, {
    task: 'place_lookup', task_support: 'supported', evidence: [42], actions: [], intents: [{ ...goal, evidence }]
  });
  assert.equal(run(prepare(frames), [40]).semantic_state.intent.status, 'inferred');
  for (const type of ['cancel', 'task_cancelled', 'task_completed']) {
    frames[1].action.type = type;
    const ctx = prepare(frames);
    assert.deepEqual(run(ctx, [40]).user_intents, [], type);
    assert.deepEqual(run(ctx, [41]).user_intents, [], type);
    assert.equal(run(ctx, [42]).semantic_state.intent.status, 'inferred', type);
    const later = structuredClone(frames);
    later[2].current_view.entities.e1.object_ref = 'fresh';
    observedTap(later[1], later[2], 'navigate', 'location', null, 'fresh');
    assert.equal(run(prepare(later), [42]).semantic_state.intent.status, 'supported', type);
  }
});

test('结构化动作拒绝混合协议和超额候选，正文不受牵连，空答不补写', async () => {
  const { frame, proposal, first, second } = example();
  for (const patch of [
    { intents: null },
    { intents: 'bad' },
    { intent: 'other' },
    { intents: [first, second, first, second] }
  ]) {
    const result = await predict([frame], [], async () => ({ proposal: { ...proposal, ...patch } }));
    if (typeof patch.intents === 'string') {
      assert.equal(result.error, null);
      assert.equal(present(result.output).intent.description, patch.intents);
    } else assert.equal(result.error, 'malformed');
    assert.deepEqual(result.output.next_actions, []);
  }
  const ctx = prepare(withObservation(frame, 'read', 'content', 'right'));
  const empty = assemble(ctx, { ...proposal, intents: [] });
  assert.equal(toAgent2(present(empty)).semantic.intent.primary_rank, null);
  const third = { ...first, action: 'save', object_type: 'other' };
  const packet = assemble(ctx, { ...proposal, intents: [first, second, third] });
  assert.equal(packet.user_intents.length, 3);
  assert.deepEqual(packet.next_actions[1].intent_ids, ['i2', 'i3']);
  assert.equal(packet.user_intents[2].object_id, ctx.objects.left);
});

test('旧对象编号只在原快照中迁移，过界编号、错误关联和伪造候选被拒绝', async () => {
  const { frames } = primaryCases[0];
  const ctx = prepare(frames);
  const branch = ctx.branches.find(b => b.via === 'r1').key;
  const source = assemble(ctx, { task: 'place_lookup', intent: 'check_route', actions: ['r1'], evidence: [42], branch });
  const legacy = JSON.parse(JSON.stringify(source).replaceAll('"obj_1"', '"place_1"'));
  const replay = output => predict(frames, [], async () => ({ model: 'frozen', output }));
  const valid = await replay(legacy);
  assert.equal(valid.error, null);
  assert.equal(valid.output.next_actions[0].object_id, ctx.objects.e1);
  assert.equal(legacy.user_intents[0].object_id, 'place_1');
  assert.equal(valid.output.semantic_state.intent.status, 'insufficient');
  for (const alter of [
    p => (p.user_intents[0].object_id = 'place_2'),
    p => (p.next_actions[0].target_id = 's1'),
    p => (p.next_actions[0].intent_ids = ['missing']),
    p => (p.next_tasks[0].state = 'supported'),
    p => (p.next_tasks[0].via_action_id = 'stale'),
    p => (p.user_intents[0].memory_refs = ['unknown']),
    p => p.user_intents.push(structuredClone(p.user_intents[0])),
    p => delete p.user_intents[0].memory_refs
  ]) {
    const changed = structuredClone(legacy);
    alter(changed);
    assert.equal((await replay(changed)).error, 'malformed');
  }
});

test('共享步骤不会自动选定后续任务，组合协议默认可表达通用任务和阶段', () => {
  const { frames } = primaryCases[0];
  const ctx = prepare(frames);
  const p = {
    task: 'content_browse',
    stage: 'browsing',
    task_support: 'supported',
    evidence: [42],
    actions: ['s1'],
    branch: ctx.branches.find(b => b.via === 's1' && b.transition === 'resume').key
  };
  const goal = {
    action: 'share',
    object_type: 'location',
    entity: 'e1',
    actions: ['s1'],
    support: 'inferred',
    evidence: [40, 42]
  };
  const packet = assemble(ctx, {
    ...p,
    intents: [
      { ...goal, target: 'source' },
      { ...goal, target: 'contact' }
    ]
  });
  const { semantic } = toAgent2(present(packet));
  assert.equal(semantic.scene.task_type, 'content_browse');
  assert.equal(semantic.scene.stage, 'browsing');
  assert.equal(semantic.intent.primary_rank, null);
  assert.deepEqual(packet.next_tasks, []);
  assert.equal(packet.next_actions[0].intent_ids.length, 2);
  assert.deepEqual(semantic.intent.candidates.map(row => row.target), ['source', 'contact']);
});
