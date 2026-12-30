import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare, forecast } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { assemble } from '../demo/runtime/finalize.mjs';
import { explicitRequest } from '../demo/observation/requests.mjs';
import { pairedCases, primaryCases } from './fixtures/cases.mjs';
import { phone, route, share, observed, readings } from './fixtures/request-evidence.mjs';
import { withinWindow, canUseForeground, isCurrent } from '../demo/delivery/snapshot.mjs';

const path = () => pairedCases()[1].frames;
const requests = [route, share, phone];
const exclusions = {
  check_route: '我想知道A餐厅东门店几点关门，暂时无需查路线',
  share_location: '我想看看A餐厅东门店的位置，暂时无需发回群里',
  call_store: '我想看看A餐厅东门店的菜单，无需打电话'
};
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
  for (const [index, { frames, memory, gold }] of rows.entries()) {
    assert.equal(prepare(frames).request, null);
    const options = observed(frames, requests[index]);
    const { model, output } = await predict(frames, memory, undefined, options);
    assert.equal(model, 'local');
    assert.equal(output.current_task, null);
    assert.equal(output.user_intents[0].support, 'supported');
    assert.equal(output.user_intents[0].intent_type, gold.intent);
    assert.equal(output.next_actions[0].type, gold.action.type);
    assert.equal(output.next_actions[0].target_id, gold.action.target_id);
    assert.equal(output.next_tasks[0]?.task_type ?? null, gold.next_task_type);
    assert.equal(output.next_tasks[0]?.transition ?? null, gold.transition);
    // A separate current-task observation is required for the full prediction.
    const proposal = prepare(frames, memory, options).request;
    const full = await predict(frames, memory, async () => ({
      model: 'offline', proposal: { ...proposal, task: 'place_lookup', stage: 'details' }
    }), options);
    assert.equal(full.output.current_task.task_type, gold.task_type);
    assert.equal(full.output.current_task.stage, gold.stage);
    assert.equal(full.output.user_intents[0].intent_type, gold.intent);
    assert.equal(full.output.next_actions[0].target_id, gold.action.target_id);
  }
  const { output: o } = await predict(path(), [], undefined, observed(path(), share));
  assert.equal(o.basis.action, 'linked_request');
  assert.equal(o.suspended_tasks[0].id, o.next_tasks[0].resume_task_id);
  assert.deepEqual(o.user_intents[0].evidence, [40, 41, 42]);
  assert.ok(withinWindow(o, path().at(-1), { enabled: true, nowMs: 1, deadlineMs: 2 }));
  assert.equal(o.next_tasks[0].via_action_id, o.next_actions[0].id);
});

test('改写的肯定请求仍能定位控件，后到的否定修订只影响新截点', () => {
  const wording = {
    check_route: '麻烦规划去A餐厅东门店的行车路径',
    share_location: '请把A餐厅东门店的位置发到刚才的聊天群',
    call_store: '请给A餐厅东门店打个电话'
  };
  for (const [index, { frames, gold }] of pairedCases().entries()) {
    const [source, , last] = frames;
    source.action.region = wording[gold.intent];
    const correction = structuredClone(source);
    correction.revision++;
    correction.available_at = new Date(Date.parse(last.available_at) + 100).toISOString();
    correction.action.region = exclusions[gold.intent];
    const updated = { ...last, revision: last.revision + 1, available_at: correction.available_at };
    const log = [...frames, correction, updated];
    const options = observed(frames, requests[index]);
    const earlier = prepare(log, [], { ...options, asOf: last.available_at });
    assert.deepEqual(earlier.request.actions, [gold.action.target_id]);
    assert.equal(prepare(log, [], options).request, null);
    assert.equal(prepare(log, [], options).providedEvidence, false);
  }
});

test('否定、转述和撤回不能跨分句拼成直接证据，模型不可用时也不执行本地捷径', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: '', DEEPSEEK_API_URL: '' });
  for (const text of [
    ...Object.values(exclusions),
    '请勿帮我查去A餐厅东门店的路线',
    '请避免把A餐厅东门店的位置发回群里',
    '我想看看A餐厅东门店的菜单无须打电话',
    '请帮我打电话问问A餐厅东门店，算了',
    '请打电话问问A餐厅东门店是否有包间同时查路线',
    '请打电话问问A餐厅东门店这件事先放一放',
    '请打电话问问A餐厅东门店有没有包间以及怎么走',
    '请把A餐厅东门店的位置发回群里这件事先搁置',
    '我想知道A餐厅东门店有没有打电话的地方',
    '麻烦看一下“请把A餐厅东门店的位置发回群里”这条消息',
    '我想看看A餐厅东门店，群友在查路线',
    '我想去A餐厅东门店，帮我查B餐厅的路线'
  ]) {
    const frames = path();
    frames[0].action.region = text;
    assert.equal(prepare(frames).request, null, text);
    const { model, error, output } = await predict(frames);
    assert.equal(model, null, text);
    assert.equal(error, 'unconfigured', text);
    assert.deepEqual(output.next_actions, [], text);
    assert.deepEqual(output.next_tasks, [], text);
  }
});

test('肯定和否定并存时完整保留原文，常规推理仍可支持未被否定的目标', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const frames = path();
  const original = pairedCases()[0].frames;
  const proposal = prepare(original, [], observed(original, route)).request;
  const calls = t.mock.method(globalThis, 'fetch', async (_, req) => {
    const payload = JSON.parse(JSON.parse(req.body).messages[1].content);
    assert.ok(payload.trajectory[0].event.fact.includes(frames[0].action.region));
    assert.equal(payload.controls.K2.operation, 'view_routes');
    proposal.actions = proposal.intents[0].actions = ['K2'];
    return Response.json({ model: 'offline', choices: [{ message: { content: JSON.stringify(proposal) } }] });
  });
  for (const text of [
    '无需打电话，请帮我查一下去A餐厅东门店的路线',
    '请帮我查去A餐厅东门店的路线，不用打电话'
  ]) {
    frames[0].action.region = text;
    assert.equal(prepare(frames).request, null);
    const interpret = async () => ({ proposal: { directives: readings(frames, { ...phone, state: 'deny' }, route) } });
    const { model, output } = await predict(frames, [], undefined, { interpret });
    assert.equal(model, 'offline');
    assert.equal(output.basis.action, 'model');
    assert.deepEqual(output.user_intents.map(i => [i.action, i.support]), [['navigate', 'supported']]);
    assert.deepEqual(output.next_actions.map(a => a.target_id), ['r1']);
  }
  assert.equal(calls.mock.callCount(), 2);
});

test('模型误报直接支持时只移除被否定的目标和独占操作，保留共享操作与其他接收方', () => {
  const goals = Object.fromEntries(pairedCases().map(({ frames, gold }, i) => [
    gold.intent, prepare(frames, [], observed(frames, requests[i])).request.intents[0]
  ]));
  const run = (text, directives, ...intents) => {
    const frames = path();
    frames[0].action.region = text;
    const ctx = prepare(frames, [], observed(frames, ...directives));
    const branch = ctx.branches.find(b => b.via === 's1' && b.transition === 'resume')?.key;
    return assemble(ctx, { task: null, actions: intents.flatMap(i => i.actions), intents, branch });
  };
  for (const [intent, text] of Object.entries(exclusions)) {
    const output = run(text, [{ ...goals[intent], state: 'deny' }], goals[intent]);
    assert.deepEqual(output.user_intents, []);
    assert.deepEqual(output.next_actions, []);
    assert.equal(output.semantic_state.intent.status, 'insufficient');
  }
  const mixed = run('不用打电话，请帮我查去A餐厅东门店的路线', [{ ...phone, state: 'deny' }, route],
    goals.call_store, goals.check_route);
  assert.deepEqual(mixed.user_intents.map(i => i.action), ['navigate']);
  assert.deepEqual(mixed.next_actions.map(a => a.target_id), ['r1']);
  const other = run('请把A餐厅东门店的位置发给小王，无需发回群里',
    [{ ...share, state: 'deny' }, { ...share, target: 'contact' }],
    goals.share_location, { ...goals.share_location, target: 'contact' });
  assert.deepEqual(other.user_intents.map(i => i.target), ['contact']);
  assert.deepEqual(other.next_actions.map(a => a.target_id), ['s1']);
  assert.deepEqual(other.next_tasks, []);
});

test('否定约束按对象生效，旧标签和缺少目标关联的控件不能绕过约束', () => {
  const frames = path();
  frames[0].action.region = exclusions.call_store;
  const view = frames.at(-1).current_view;
  view.entities.e2 = { name: 'B餐厅', type: '餐厅门店' };
  view.targets.p2 = { ...view.targets.p1, entity_ref: 'e2' };
  const ctx = prepare(frames, [], observed(frames, { ...phone, state: 'deny' }));
  const goal = { action: 'call', object_type: 'store', support: 'supported', evidence: [40, 42] };
  for (const patch of [
    { intent: 'call_store', intent_support: 'supported', evidence: [40, 42] },
    { intent: 'call_store', intent_support: 'supported', evidence: [40, 42], actions: ['p1', 'r1'] },
    { intents: [{ ...goal, entity: 'e1' }] },
    { intents: [] }
  ]) {
    const result = assemble(ctx, { task: null, actions: ['p1'], ...patch });
    assert.deepEqual(result.user_intents, []);
    assert.deepEqual(result.next_actions.map(a => a.target_id), patch.actions ? ['r1'] : []);
  }
  for (const entity of [null, 'e2']) {
    const result = assemble(ctx, { task: null, actions: ['p2'], intents: [{ ...goal, entity, actions: ['p2'] }] });
    assert.equal(result.user_intents.length, 1);
    assert.equal(result.next_actions[0].target_id, 'p2');
  }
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
    const options = observed(frames, share);
    alter(frames);
    assert.equal(explicitRequest(prepare(frames, [], options)), null, String(alter));
  }
  const frames = path(),
    last = structuredClone(frames.at(-1));
  last.revision++;
  last.available_at = new Date(Date.parse(last.available_at) + 100).toISOString();
  delete last.current_view.targets.s1;
  const full = [...frames, last];
  const options = observed(frames, share);
  assert.ok(explicitRequest(prepare(full, [], { ...options, asOf: frames.at(-1).available_at })));
  assert.equal(explicitRequest(prepare(full, [], options)), null);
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
      assert.equal(prepare(frames).taskContext.return_state, state);
      assert.equal(packet.next_tasks.length, 0);
      assert.ok(isCurrent(packet, frames.at(-1)));
      assert.equal(isCurrent(packet, { ...frames.at(-1), revision: 9 }), false);
    }
  }
  const frames = returnFrames('order_ref', 'order', 'order');
  frames[0].action.type = 'order_cancelled';
  assert.equal(prepare(frames).taskContext.return_state, 'closed');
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
  const proposal = prepare(frames, [], observed(frames, share)).request;
  const prior = await predict(frames, [], async () => ({
    model: 'offline', proposal: { ...proposal, task: 'place_lookup', stage: 'details' }
  }), observed(frames, share));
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
  assert.deepEqual(packet.next_actions, []);
  assert.equal(canUseForeground(packet, last, { ...gate, nowMs: 10 }), false);
  assert.equal(canUseForeground(packet, { ...last, revision: 2 }, gate), false);
  const f = packet.foreground_forecast;
  f.outside.app_id = f.recent_app_ids[1];
  assert.equal(canUseForeground(packet, last, gate), false);
});
