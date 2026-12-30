import { present } from '../demo/delivery/output.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../demo/runtime/finalize.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { prepare } from '../demo/runtime/prepare.mjs';
import { toAgent2 } from '../demo/agent2.mjs';
import { pairedCases } from './fixtures/cases.mjs';
import { observed, readings, share, phone, route } from './fixtures/request-evidence.mjs';

const deny = { ...share, state: 'deny' };
const request = () => pairedCases()[1].frames;
const proposal = (frames, goal = share, key = 's1') => {
  const evidence = [frames[0].seq, frames.at(-1).seq];
  const actions = [key];
  return { task: null, actions, intents: [{ ...goal, actions, evidence, support: 'supported', entity: 'e1' }] };
};
const reply = p => async () => ({ model: 'predictor', proposal: p });
const reader = directives => async () => ({ model: 'reader', proposal: { directives } });

test('预测提案不能自证。缺少独立读数、原文不符或引用越界时保留推测并禁止升级', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('自定义适配器不得隐式联网'));
  const frames = request();
  const p = { ...proposal(frames), directives: readings(frames, share) };
  for (const interpret of [
    undefined, reader([{ ...readings(frames, share)[0], seq: 999 }]),
    reader(readings(frames, { ...share, quote: '另一条消息' })),
    reader(readings(frames, { ...share, entity: 'unseen' })),
    reader(readings(frames, { ...share, state: 'uncertain' })),
    async () => { throw new Error('offline'); }
  ]) {
    const { output, error } = await predict(frames, [], reply(p), { interpret });
    assert.equal(error, null);
    assert.equal(output.user_intents[0].support, 'inferred');
    assert.equal(output.next_actions[0].target_id, 's1');
    assert.equal(toAgent2(present(output)).semantic.intent.candidates[0].support, 'inferred');
  }
  const legacy = { task: null, intent: 'share_location', intent_support: 'supported', evidence: [40,42], actions: ['s1'] };
  assert.equal(assemble(prepare(frames), legacy).semantic_state.intent.status, 'inferred');
});

test('解析只读取当前来源、对象和可用语义，顺序独立于预测结果，不接受候选自带的约束', async () => {
  const frames = request();
  const calls = [];
  const interpret = async input => {
    calls.push(input);
    assert.doesNotMatch(JSON.stringify(input), /history|candidates|intent_type|suggestion|app_chat|name_1|s1|r1/);
    assert.equal(input.events[0].text, frames[0].action.region);
    return { model: 'reader', proposal: { directives: readings(frames, share) }, tokens: { input: 30, output: 1 } };
  };
  for (const [goal, key] of [[share, 's1'], [route, 'r1']]) {
    const p = { ...proposal(frames, goal, key), directives: readings(frames, deny) };
    const { output, interpretation, tokens } = await predict(frames, [], reply(p), { interpret });
    assert.equal(interpretation.status, 'parsed');
    assert.equal(output.user_intents[0].support, goal === share ? 'supported' : 'inferred');
    assert.equal(output.next_actions[0].target_id, key);
    assert.equal(tokens.input, 30);
    assert.doesNotMatch(JSON.stringify(toAgent2(present(output))), /directives|quote|name_1|麻烦|scope_key/);
  }
  assert.deepEqual(calls[0], calls[1]);
});

test('不依赖提交或点击路径。改变中间事件及接收方粗标签不能绕过明确排除', async () => {
  for (const count of [0, 1, 4]) {
    const [a, b, c] = request();
    a.action.region = 'I changed my mind about returning it to the conversation.';
    a.action.type = 'instruction';
    const steps = Array.from({ length: count }, (_, i) => {
      const at = new Date(Date.parse(b.event_at) + 100 * i).toISOString();
      return { ...b, seq: b.seq + i, event_at: at, available_at: at, action: { ...b.action, type: 'swipe' } };
    });
    c.seq = 41 + count;
    const frames = [a, ...steps, c];
    const interpret = reader(readings(frames, deny));
    for (const target of [null, 'group', 'source', 'external']) {
      const { output } = await predict(frames, [], reply(proposal(frames, { ...share, target })), { interpret });
      assert.deepEqual(output.user_intents, []);
      assert.deepEqual(output.next_actions, []);
      assert.deepEqual(output.next_tasks, []);
    }
    const allowed = await predict(frames, [], reply(proposal(frames, phone, 'p1')), { interpret });
    assert.equal(allowed.output.next_actions[0].target_id, 'p1');
  }
});

test('同一对象的更新按真实事件时间生效，撤回后一项新确认可恢复，不复用其他会话的依据', async () => {
  const [source, later, last] = request();
  const frames = [source, later, last];
  later.action = { ...source.action, type: 'instruction', region: 'change of plan' };
  later.context = { ...source.context };
  later.current_view = structuredClone(source.current_view);
  const p = proposal(frames);
  p.intents[0].evidence = [40, 41, 42];
  for (const state of ['withdraw', 'affirm']) {
    const before = state === 'affirm' ? deny : share;
    const directives = readings(frames, { ...share, seq: 41, state }, before);
    const { output } = await predict(frames, [], reply(p), { interpret: reader(directives) });
    assert.equal(output.user_intents.length, state === 'affirm' ? 1 : 0);
    assert.equal(output.next_actions.length, state === 'affirm' ? 1 : 0);
  }
  const options = observed(frames, deny);
  for (const f of frames) f.session = 'another-session';
  const ctx = prepare(frames, [], options);
  assert.equal(ctx.providedEvidence, false);
  assert.equal(assemble(ctx, p).next_actions[0].target_id, 's1');
});

test('回放也要过滤冲突目标、专用控件与恢复分支，不能修改原包', async () => {
  const frames = request();
  const prior = await predict(frames, [], undefined, observed(frames, share));
  const frozen = structuredClone(prior);
  frames[0].action.region = 'withdraw this request';
  const { output } = await predict(frames, [], async () => prior, { interpret: reader(readings(frames, deny)) });
  assert.deepEqual(output.user_intents, []);
  assert.deepEqual(output.next_actions, []);
  assert.deepEqual(output.next_tasks, []);
  assert.deepEqual(prior, frozen);
});

test('一条坏引用不解除其他排除约束，也不能让剩余肯定项启动捷径', async () => {
  const frames = request();
  frames[0].action.region = 'multiple independent clauses';
  const directives = readings(frames, deny, route, { ...phone, quote: 'absent-quote' });
  const p = proposal(frames);
  p.intents.push(...proposal(frames, route, 'r1').intents);
  p.actions.push('r1');
  const result = await predict(frames, [], reply(p), { interpret: reader(directives) });
  assert.equal(result.interpretation.status, 'partial');
  assert.deepEqual(result.output.next_actions.map(a => a.target_id), ['r1']);
  assert.deepEqual(result.output.user_intents.map(i => [i.action, i.support]), [['navigate', 'inferred']]);
  const bad = observed(frames, route, { ...phone, quote: 'absent-quote' });
  assert.equal(prepare(frames, [], bad).request, null);
});

test('新对象和已有语义动作可直接组合，无需对话来源、复制、检索或专用操作映射', async () => {
  const [a, , c] = request();
  const frames = [a, c];
  const v = c.current_view;
  v.entities = { obj: { name: 'ξ', type: 'opaque', object_ref: 'anon-1' } };
  v.targets = { commit: { label: '珍藏', operation: 'save', entity_ref: 'obj', actions: ['tap'] } };
  const save = { action: 'save', object_type: 'other', entity: 'obj' };
  a.action = { type: 'instruction', app_id: a.context.foreground_app_id, region: 'Keep ξ.', match: 'event_source',
    object_ref: 'anon-1' };
  c.action = { ...c.action, region: 'ξ', object_ref: 'anon-1' };
  const options = observed(frames, save);
  const yes = await predict(frames, [], undefined, options);
  assert.equal(yes.model, 'local');
  assert.equal(yes.output.user_intents[0].action, 'save');
  assert.equal(yes.output.next_actions[0].target_id, 'commit');
  const interpret = reader(readings(frames, save));
  const missing = { task: null, actions: [], intents: [] };
  const added = await predict(frames, [], reply(missing), { interpret });
  assert.equal(added.model, 'predictor');
  assert.deepEqual(added.output.user_intents.map(i => [i.action, i.support]), [['save', 'inferred']]);
  assert.equal(added.output.next_actions[0].target_id, 'commit');
  assert.equal(added.output.current_task, null);
  assert.deepEqual(added.output.next_tasks, []);
  assert.deepEqual(missing, { task: null, actions: [], intents: [] });
  v.targets.duplicate = { ...v.targets.commit };
  const ambiguous = await predict(frames, [], reply(missing), { interpret });
  assert.deepEqual(ambiguous.output.next_actions, []);
  delete v.targets.duplicate;
  a.action.region = 'Discard that request.';
  const no = await predict(frames, [], reply(proposal(frames, save, 'commit')),
    { interpret: reader(readings(frames, { ...save, state: 'withdraw' })) });
  assert.deepEqual(no.output.user_intents, []);
  assert.deepEqual(no.output.next_actions, []);
});

test('单独的语义读数只补缺失候选，保留已有推测、不替换竞争操作、不激活模型猜出的分支', async () => {
  const frames = request();
  const interpret = reader(readings(frames, share));
  const rival = proposal(frames, route, 'r1');
  rival.intents[0].support = 'inferred';
  const competing = await predict(frames, [], reply(rival), { interpret });
  assert.deepEqual(competing.output.next_actions.map(a => a.target_id), ['r1']);
  assert.deepEqual(competing.output.user_intents.map(i => i.action), ['navigate']);
  const branch = prepare(frames).branches.find(b => b.via === 's1' && b.transition === 'resume').key;
  for (const actions of [[], ['s1']]) {
    const p = { task: null, actions, branch: actions.length ? null : branch,
      intents: [{ ...rival.intents[0], action: 'browse', support: 'supported', actions: [] }] };
    const { output } = await predict(frames, [], reply(p), { interpret });
    assert.deepEqual(output.user_intents.map(i => [i.action, i.support]), [['browse', 'inferred'], ['share', 'inferred']]);
    assert.deepEqual(output.next_actions.map(a => [a.target_id, a.intent_ids]), [['s1', ['i2']]]);
    assert.deepEqual(output.next_tasks, []);
  }
});

test('取消前的依据在回放和新提案中同时过期，独立操作和有新依据的共享操作仍有效', async () => {
  const frames = request();
  const first = await predict(frames, [], undefined, observed(frames, share));
  frames[1].action.type = 'task_cancelled';
  const ctx = prepare(frames);
  const replay = await predict(frames, [], async () => first);
  assert.deepEqual(replay.output.user_intents, []);
  assert.deepEqual(replay.output.next_actions, []);
  assert.deepEqual(replay.output.next_tasks, []);
  assert.equal(first.output.next_actions.length, 1);
  const stale = proposal(frames);
  stale.actions = [...stale.actions, 'p1'];
  const legacy = { task: null, intent: 'share_location', evidence: [40], actions: stale.actions };
  for (const p of [stale, legacy]) {
    const packet = assemble(ctx, p);
    assert.deepEqual(packet.user_intents, []);
    assert.deepEqual(packet.next_actions.map(a => a.target_id), ['p1']);
  }
  stale.intents.push({ ...stale.intents[0], target: 'contact', evidence: [42] });
  const live = assemble(ctx, stale);
  assert.deepEqual(live.user_intents.map(i => i.target), ['contact']);
  assert.deepEqual(live.next_actions.map(a => a.target_id), ['s1', 'p1']);
});

test('默认预测从两个独立输入取得候选和语义，不将未验证的对象类别或接收方标为直接支持', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const frames = request();
  frames.at(-1).current_view.entities.e1.type = { private: 'hidden' };
  const interpretations = readings(frames, share);
  let goal;
  const calls = t.mock.method(globalThis, 'fetch', async (_, req) => {
    const input = JSON.parse(JSON.parse(req.body).messages[1].content);
    assert.doesNotMatch(JSON.stringify(input), /hidden/);
    const result = input.trajectory ? proposal(frames, goal, 'K1') : { directives: interpretations };
    return Response.json({ model: 'stub', usage: { prompt_tokens: 10, completion_tokens: 3 },
      choices: [{ message: { content: JSON.stringify(result) } }] });
  });
  for (goal of [share, { ...share, object_type: 'file' }, { ...share, target: 'group' }]) {
    const { output, interpretation, tokens } = await predict(frames);
    assert.equal(interpretation.status, 'parsed');
    assert.equal(output.user_intents[0].support, goal === share ? 'supported' : 'inferred');
    assert.deepEqual(tokens, { input: 20, output: 6 });
  }
  assert.equal(calls.mock.callCount(), 6);
});

test('同对象同一动作的接收方存在分歧时，单路解析不能补操作，双路独立确认的接收方仍可保留', async () => {
  const frames = request();
  const contact = { ...share, target: 'contact' };
  const interpret = reader(readings(frames, contact, deny));
  const noPrediction = await predict(frames, [], reply({ task: null, actions: [], intents: [] }), { interpret });
  assert.deepEqual(noPrediction.output.next_actions, []);
  assert.deepEqual(noPrediction.output.user_intents, []);
  const yes = await predict(frames, [], reply(proposal(frames, contact)), { interpret });
  assert.deepEqual(yes.output.next_actions.map(a => a.target_id), ['s1']);
  assert.deepEqual(yes.output.user_intents.map(i => [i.target, i.support]), [['contact', 'supported']]);
});

test('无关联目标或事件的操作不能只靠按钮入选，只限制来源涉及的对象，独立步骤仍可预测', async () => {
  const frames = request();
  const view = frames.at(-1).current_view;
  view.entities.e2 = { name: 'Δ', object_ref: 'another' };
  view.targets.second = { ...view.targets.s1, entity_ref: 'e2' };
  const p = { task: null, actions: ['s1', 'second'], intents: [] };
  for (const evidence of [[], [999], [frames.at(-1).seq]]) {
    const { output } = await predict(frames, [], reply({ ...p, evidence }), { interpret: reader([]) });
    assert.deepEqual(output.next_actions.map(a => a.target_id), evidence.includes(42) ? ['s1', 'second'] : ['second']);
  }
  const other = proposal(frames, { ...share, target: 'contact' }, 'second');
  other.intents[0].entity = 'e2';
  other.intents[0].evidence = [42];
  const { output } = await predict(frames, [], reply(other), { interpret: reader(readings(frames, deny)) });
  assert.equal(output.user_intents[0].support, 'inferred');
  assert.equal(output.user_intents[0].object_id, prepare(frames).objects.e2);
  assert.equal(output.next_actions[0].target_id, 'second');
});

test('恢复会话需要来源身份与关联目标一致，粗类别、错序号和不确定读数都不能证明身份', async () => {
  const frames = request();
  const group = { ...share, target: 'group' };
  const branch = prepare(frames).branches.find(b => b.via === 's1' && b.transition === 'resume').key;
  const p = { ...proposal(frames, group), branch };
  let prior;
  for (const recipient_seq of [40, null, 41, 999]) {
    const interpret = reader(readings(frames, { ...group, recipient_seq }));
    const packet = await predict(frames, [], reply(p), { interpret });
    assert.equal(packet.output.next_actions[0].target_id, 's1');
    assert.equal(packet.output.next_tasks.length, recipient_seq === 40 ? 1 : 0);
    if (recipient_seq === 40) prior = packet;
    else {
      const replay = await predict(frames, [], async () => prior, { interpret });
      assert.deepEqual(replay.output.next_tasks, []);
      assert.equal(replay.output.next_actions[0].target_id, 's1');
    }
  }
  const tentative = reader(readings(frames, { ...group, state: 'uncertain' }));
  const { output } = await predict(frames, [], reply({ task: null, actions: ['s1'], intents: [], branch }),
    { interpret: tentative });
  assert.deepEqual(output.next_actions.map(a => a.target_id), ['s1']);
  assert.deepEqual(output.user_intents, []);
  assert.deepEqual(output.next_tasks, []);
  const noClaim = await predict(frames, [], reply({ task: null, actions: [], intents: [] }), { interpret: tentative });
  assert.deepEqual(noClaim.output.next_actions, []);
});

test('回指只能绑定唯一来源，多个同对象来源需点明序号，另一个接收方的限制不传到共享步骤', async () => {
  const frames = request();
  const target = { ...share, target: 'group', reference: 'prior' };
  const branch = prepare(frames).branches.find(b => b.via === 's1' && b.transition === 'resume').key;
  const p = { ...proposal(frames, { ...share, target: 'group' }), branch };
  p.intents[0].evidence = [40, 41, 42];
  const infer = async (goal, ...others) => {
    const interpret = reader(readings(frames, goal, ...others));
    return (await predict(frames, [], reply(p), { interpret })).output;
  };
  assert.equal((await infer(target)).next_tasks[0].transition, 'resume');
  assert.deepEqual((await infer({ ...target, reference: 'distinct' })).next_tasks, []);
  const differentGoal = { ...proposal(frames, { ...share, action: 'send' }), branch };
  const shared = await predict(frames, [], reply(differentGoal), { interpret: reader(readings(frames, target)) });
  assert.deepEqual(shared.output.next_tasks, []);
  assert.equal(shared.output.next_actions[0].intent_ids.length, 2);
  const { output } = await predict(frames, [], reply(differentGoal), { interpret: reader(readings(frames, target, phone)) });
  assert.equal(output.user_intents[0].support, 'inferred');
  assert.equal(output.next_tasks[0].transition, 'resume');
  frames[1].action = { ...frames[0].action, conversation_ref: 'another-room' };
  frames[1].context = structuredClone(frames[0].context);
  frames[1].current_view = structuredClone(frames[0].current_view);
  const repeated = { ...target, seq: 41 };
  const ambiguous = await infer(repeated);
  assert.deepEqual(ambiguous.next_tasks, []);
  assert.equal(ambiguous.next_actions[0].target_id, 's1');
  assert.equal((await infer({ ...repeated, recipient_seq: 40 })).next_tasks[0].transition, 'resume');
  p.intents[0].action = 'send';
  const linked = { ...repeated, action: 'send', recipient_seq: 40 };
  const other = { ...deny, seq: 41, target: 'contact', reference: 'distinct' };
  assert.equal((await infer(linked, other)).next_tasks[0].transition, 'resume');
  assert.deepEqual((await infer(linked, { ...other, reference: 'unknown' })).next_actions, []);
});
