import { present } from '../demo/delivery/output.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createAgent1Server } from '../demo/server.mjs';
import { assemble } from '../demo/runtime/finalize.mjs';
import { forecast, prepare } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { primaryCases } from './fixtures/cases.mjs';
import { observedTap } from './fixtures/executed.mjs';
import { category } from '../demo/shared/capabilities.mjs';
import { systemPrompt } from '../demo/context/prompt.mjs';

function step(seq, object = 'private-1', app_id = 'tool', type = 'tap') {
  const time = new Date(Date.UTC(2026, 8, 15, 3, 1, seq)).toISOString();
  return {
    session: 'visit', schema_version: 1, seq, revision: 1, event_at: time, available_at: time,
    context: { user_ref: 'me', foreground_app_id: app_id }, system_actions: [],
    kind: type ? 'user_action' : 'state_change',
    action: type && { app_id, type, match: 'event_source', label: '选取', window: 'w', view: 'v' + (seq - 1),
      object_ref: object },
    current_view: { app_id, app: app_id, app_build: '2', window: 'w', id: 'v' + seq, page: '原料',
      entities: { x: { type: '胚料标本', name: '同名', object_ref: object } },
      targets: { choose: { actions: ['tap'], entity_ref: 'x', label: '转入', operation: 'unfamiliar' } } }
  };
}
const empty = { task: null, intents: [], actions: [] };

test('同名异物、跨应用接续、恢复和失效修订都由截点前的稳定引用决定', () => {
  const a = step(1, 'private-1', 'A'), b = step(2), c = step(3, 'private-2'), d = step(4);
  const same = prepare([a, b]);
  const other = prepare([step(1, 'private-2', 'A'), b]);
  assert.notDeepEqual(same.payload, other.payload);
  assert.deepEqual(same.state.progress, { active: 1, suspended: [] });
  assert.deepEqual(other.state.progress, { active: 2, suspended: [1] });
  assert.doesNotMatch(JSON.stringify(same.payload), /private-/);
  const ctx = prepare([a, b, c, d]);
  assert.equal(ctx.events.at(-1).change, 'resume');
  assert.deepEqual(ctx.state.active.evidence, [1, 2, 4]);
  assert.deepEqual(prepare([a, b, c, d]).state.progress, { active: 1, suspended: [3] });
  const replacement = { ...step(3), revision: 2, available_at: step(5).available_at };
  assert.deepEqual(prepare([a, b, replacement, c, d]).payload, ctx.payload);
  assert.deepEqual(prepare([a, b, replacement, c, d, step(6)]).state.active.evidence, [1, 2, 3, 4, 6]);
  const out = assemble(ctx, { ...empty, task: 'other', start: 3, evidence: [1, 2, 3, 4] });
  assert.deepEqual(out.current_task.evidence, [1, 2, 4]);
  assert.equal(out.current_task.id, 't1');
  assert.equal(toAgent2(present(out)).semantic.progress, undefined);
});

test('完成或取消只影响对应任务，已关闭的来源不能挂起，同一实体的两件事仍可分离', () => {
  for (const end of ['task_completed', 'task_cancelled']) {
    const frames = [step(1), step(2), step(3, 'private-1', 'tool', end), step(4)];
    for (const [i, ref] of ['left', 'right', 'right', 'left'].entries()) frames[i].action.task_ref = ref;
    const ctx = prepare(frames);
    assert.deepEqual([...ctx.liveEvents], [1, 4]);
    assert.deepEqual([...ctx.sources], [1, 4]);
    assert.equal(ctx.state.progress.active, 1);
    assert.equal(ctx.state.progress.suspended.length, 0);
    const p = { ...empty, task: 'record_edit', evidence: [4], actions: ['choose'],
      next: { transition: 'resume', type: 'content_browse', seq: 2, via: 'choose', evidence: [2, 4] } };
    assert.deepEqual(assemble(ctx, p).next_tasks, []);
    assert.doesNotMatch(JSON.stringify(ctx.payload), /left|right/);
  }
});

test('匿名的新任务接续不依赖操作码或页面名称，失配步骤、来源和证据均不成立', () => {
  const ctx = prepare([step(1, 'earlier', 'A'), step(2)]);
  const p = { ...empty, task: 'record_edit', evidence: [2], actions: ['choose'],
    next: { via: 'choose', type: 'content_browse', transition: 'resume', seq: 1, evidence: [1, 2] } };
  const out = assemble(ctx, p);
  assert.equal(out.next_tasks[0].app_id, 'A');
  assert.equal(out.next_tasks[0].resume_task_id, out.suspended_tasks[0].id);
  for (const change of [{ via: 'unknown' }, { seq: 2 }, { evidence: [2] }, { evidence: [1, 9] }, { type: 'free-text' }])
    assert.deepEqual(assemble(ctx, { ...p, next: { ...p.next, ...change } }).next_tasks, []);
  const next = { via: 'choose', type: 'content_search', transition: 'new', evidence: [2], app_id: 'invented' };
  const created = assemble(ctx, { ...p, next }).next_tasks[0];
  assert.equal(created.task_type, 'content_search');
  assert.equal(created.app_id, null);
});

test('同一浏览动作不能为相互竞争的目的背书，仍保留可执行的第一步', () => {
  const { frames } = primaryCases.find(c => c.id === 'group-cold');
  const ctx = prepare(frames);
  for (const [action, object_type, key] of [['share', 'location', 's1'], ['navigate', 'location', 'r1'], ['call', 'store', 'p1']]) {
    const goal = { action, object_type, support: 'supported', evidence: [42], entity: 'e1', actions: [key] };
    const result = assemble(ctx, { task: 'place_lookup', intents: [goal], actions: [key] });
    assert.equal(result.user_intents[0].support, 'inferred');
    assert.equal(toAgent2(present(result)).semantic.intent.candidates[0].support, 'inferred');
    assert.equal(result.next_actions[0].target_id, key);
  }
});

test('只有绑定旧树、真实动作、同一对象且及时的观测才独立支持具体目的', () => {
  const before = step(1), after = step(2);
  observedTap(before, after, 'save', 'file', null, 'private-1');
  const goal = { action: 'save', object_type: 'file', support: 'supported', evidence: [2], entity: 'x' };
  const check = frames => assemble(prepare(frames), { ...empty, intents: [goal] }).user_intents[0].support;
  assert.equal(check([before, after]), 'supported');
  for (const alter of [
    ([f]) => f.available_at = after.event_at,
    ([f]) => f.current_view.app_build = 'new',
    ([,f]) => f.action.view = 'wrong',
    ([f]) => f.current_view.targets.k.operation = 'open',
    ([f]) => f.current_view.entities.item.object_ref = 'different',
    ([f]) => f.current_view.entities.item.type = 'other',
    ([f]) => f.current_view.targets.k.recipient_type = 'contact'
  ]) {
    const copy = structuredClone([before, after]);
    alter(copy);
    assert.equal(check(copy), 'inferred', String(alter));
  }
});

test('控件类别取自可见输入，模型的旧行为字段不能覆盖控件或生成输出', () => {
  for (const structured of [false, true]) {
    assert.doesNotMatch(systemPrompt(undefined, undefined, structured), /behavior/);
  }
  const frame = step(1);
  const target = frame.current_view.targets.choose;
  for (const value of ['browse', 'secret', 'constructor', undefined]) {
    target.behavior = value;
    const ctx = prepare([frame]);
    const candidate = ctx.payload.candidates[0];
    assert.equal(candidate.behavior, value === 'browse' ? 'browse' : undefined);
    assert.equal(category(candidate), value === 'browse' ? 'browse' : 'other');
    const p = { ...empty, actions: ['choose'], evidence: [1] };
    const expected = assemble(ctx, p);
    for (const behavior of ['input', 'secret']) {
      assert.deepEqual(assemble(ctx, { ...p, behavior }), expected);
    }
    assert.equal(expected.next_actions[0].target_id, 'choose');
    assert.deepEqual(expected.user_intents, []);
    assert.doesNotMatch(JSON.stringify(expected), /next_behavior|behavior_type|secret/);
    const stale = assemble(ctx, { ...empty, behavior: 'input', evidence: [42] });
    assert.deepEqual(stale.next_actions, []);
    assert.deepEqual(stale.user_intents, []);
  }
  target.operation = 'digit';
  target.behavior = 'browse';
  assert.equal(category(prepare([frame]).options[0]), 'input');
});

test('能力只在连续对象、活跃操作、同一需求且目录唯一时改变冷启动排序', async () => {
  const frames = [step(1, 'private-1', 'origin'), step(2)];
  const intent = { action: 'edit', object_type: 'other', entity: 'x', support: 'inferred', requires: 'edit',
    evidence: [1, 2], actions: ['choose'] };
  const opts = { installedApps: ['tool', 'origin', 'editor', 'another'],
    appProfiles: { editor: { capabilities: ['edit'] }, another: { capabilities: ['media'] } } };
  async function run(prefix = frames, options = opts, intents = [intent]) {
    return predict(prefix, [], async payload => {
      assert.ok(!JSON.stringify(payload).includes('editor'));
      return { model: 'stub', proposal: { task: 'other', actions: ['choose'], intents } };
    }, options);
  }
  const out = await run();
  assert.equal(forecast(frames, opts).foreground_forecast.destinations[0].app_id, 'origin');
  assert.equal(out.transfer.reason, 'applied');
  assert.equal(toAgent2(present(out.output)).semantic.next_app.app_ids[0], 'editor');
  assert.equal(out.output.foreground_forecast.weight_kind, 'ordinal');
  const other = { ...intent, action: 'watch' };
  assert.equal((await run(frames, opts, [intent, other])).transfer.reason, 'applied');
  const guards = [
    await run(frames, opts, [intent, { ...other, requires: 'media' }]),
    await run(frames, opts, [{ ...intent, requires: 'invented' }]),
    await run(frames, opts, [{ ...intent, evidence: [2] }]),
    await run(frames, opts, [{ ...intent, evidence: [1] }]),
    await run(frames, opts, [intent, { ...intent, requires: 'media' }]),
    await run([step(1, 'other', 'origin'), step(2)]),
    await run(frames, { ...opts, installedApps: ['tool', 'origin', 'another'] }),
    await run(frames, { ...opts, appProfiles: { ...opts.appProfiles, tool: opts.appProfiles.editor } }),
    await run(frames, { ...opts, appProfiles: { ...opts.appProfiles, another: opts.appProfiles.editor } }),
    await run(frames, { ...opts, foregroundHistory: [{ user_ref: 'me', t: 10, app: 'origin', s: 'old' }] })
  ];
  for (const { output, transfer } of guards) {
    assert.notEqual(transfer?.reason, 'applied');
    assert.equal(output.foreground_forecast.destinations[0].app_id, 'origin');
  }
});

const gate = { enabled: true, nowMs: 1, deadlineMs: 2 };
const reply = proposal => Response.json({ model: 'stub', choices: [{ message: { content: JSON.stringify(proposal) } }] });
function refresh(n, from) {
  const frame = step(n, 'private-1', 'tool', null);
  frame.current_view = structuredClone(from.current_view);
  return frame;
}

test('独立调用在连续刷新后给出新截点的有效操作，旧包、超时和跨账号包仍被拒收', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const fake = t.mock.method(globalThis, 'fetch', async () => reply({ ...empty, actions: ['K1'] }));
  const frames = [step(1)];
  let previous;
  for (let n = 1; n <= 4; n++) {
    if (n > 1) frames.push(refresh(n, frames[0]));
    const last = frames.at(-1);
    const result = await predict(frames);
    const envelope = toAgent2(present(result.output));
    assert.equal(result.error, null);
    assert.equal(result.output.next_actions[0].target_id, 'choose');
    assert.ok(readAgent2(envelope, last, gate));
    if (previous) assert.equal(readAgent2(previous, last, gate), null);
    assert.equal(readAgent2(envelope, last, { ...gate, nowMs: 2 }), null);
    assert.equal(readAgent2(envelope, { ...last, revision: 2 }, gate), null);
    assert.equal(readAgent2(envelope, { ...last, context: { ...last.context, user_ref: 'other' } }, gate), null);
    previous = envelope;
  }
  assert.equal(fake.mock.callCount(), 4);
});

test('组词阶段不联网，视图版本或控件更新需要新推理', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const fake = t.mock.method(globalThis, 'fetch', async () => reply(empty));
  const frames = [step(1), step(2, 'private-1', 'tool', null)];
  const composing = step(3, 'private-1', 'tool', 'edit');
  composing.action.composing = true;
  assert.equal((await predict([composing])).deferred, 'composing');
  assert.equal(fake.mock.callCount(), 0);
  assert.equal(prepare(frames).state.unchanged, false);
  assert.equal((await predict(frames)).model, 'stub');
  frames[1] = refresh(2, frames[0]);
  frames[1].current_view.targets.extra = { actions: ['edit'] };
  assert.equal(prepare(frames).state.unchanged, false);
  assert.equal((await predict(frames)).model, 'stub');
  assert.equal(fake.mock.callCount(), 2);
});

async function streaming(t, provider) {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => url.origin === 'https://api.deepseek.com'
    ? provider(url, options) : originalFetch(url, options));
  const server = createAgent1Server();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  return (frames, signal, options) => fetch(origin + '/api/predict?stream=1&include=agent2', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ frames, ...options }), signal
  });
}
const read = async res => (await res.text()).trim().split('\n').map(JSON.parse).at(-1);

test('默认服务复用同一截点，断开一个消费者不影响另一个，旧预测被更新截点取消', { timeout: 5000 }, async t => {
  let waiting = true;
  const provider = t.mock.fn(async (_, { signal }) => {
    if (waiting) {
      waiting = false;
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
    return Response.json({ model: 'stub', choices: [{ message: { content: JSON.stringify(empty) } }] });
  });
  const post = await streaming(t, provider);
  const client = new AbortController();
  const first = await post([step(1)], client.signal);
  const same = await post([step(1)]);
  assert.equal(first.status, 200);
  assert.equal(same.status, 200);
  assert.equal(provider.mock.callCount(), 1);
  client.abort();
  const outsider = step(2);
  outsider.context.user_ref = 'other';
  assert.equal((await post([outsider])).status, 429);
  const newer = await post([step(1), step(2)]);
  assert.equal((await read(same)).error, 'cancelled');
  assert.equal((await read(newer)).output.through_seq, 2);
  assert.equal(provider.mock.callCount(), 2);
});

test('连续手势本身不能覆盖当前操作提案或生成意图', () => {
  const sparse = kinds => kinds.map((type, i) => {
    const f = step(i + 1, null, 'reader', type);
    Object.assign(f.current_view, { page: null, entities: {}, targets: {
      x: { label: 'A', actions: ['swipe'] }, y: { label: 'B', actions: ['tap'] }
    } });
    return f;
  });
  const run = frames => assemble(prepare(frames), { ...empty, actions: ['y'] });
  const base = sparse(['swipe', 'tap', 'swipe']);
  const out = run(base);
  assert.deepEqual(out.next_actions.map(a => a.type), ['tap']);
  assert.deepEqual(assemble(prepare(base), empty).next_actions, []);
  assert.equal(out.user_intents.length, 0);
  assert.equal(run(sparse(['tap', 'swipe'])).next_actions[0].type, 'tap');
  for (const mutate of [
    v => v.targets.z = structuredClone(v.targets.x),
    v => v.entities.a = { name: 'item' },
    v => v.targets.y.operation = 'filter',
    v => v.page = 'list'
  ]) {
    const frames = structuredClone(base);
    mutate(frames.at(-1).current_view);
    assert.equal(run(frames).next_actions[0].type, 'tap');
  }
});

test('匿名中间手势不能变成待恢复任务，先前明确来源仍保留', () => {
  const source = step(1, 'shared', 'mail');
  source.action.conversation_ref = 'origin';
  const scroll = step(2, null, 'reader', 'swipe');
  scroll.current_view = null;
  assert.deepEqual(prepare([source, scroll, step(3, 'shared', 'reader')]).state.progress,
    { active: 1, suspended: [1] });
});

test('内置模型两路只收匿名对象键，重复稳定引用不能充当当前实体，未知键不可回填', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const source = step(1, 'private-1', 'origin', 'copy');
  source.action.region = '请处理同名';
  const f = step(2);
  const v = f.current_view;
  v.entities = { 'private-key': v.entities.x };
  v.targets.choose.entity_ref = 'private-key';
  let answer = 'e1', duplicate = false;
  const fake = t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const text = JSON.parse(body).messages[1].content;
    assert.doesNotMatch(text, /private-|user_ref/);
    const input = JSON.parse(text);
    let proposal;
    if (input.trajectory) {
      assert.equal(input.controls.K1.entity_ref, 'e1');
      assert.equal(input.trajectory[0].event.acted === 'e1', !duplicate);
      assert.ok(input.current_view.entities.e1);
      proposal = { ...empty, actions: ['K1'], intents: [{ action: 'edit', object_type: 'other',
        entity: answer, support: 'inferred', evidence: [2], actions: ['K1'] }] };
    } else {
      assert.ok(input.objects.e1);
      assert.ok(input.events[0].objects.includes('e1'));
      proposal = { directives: [] };
    }
    return Response.json({ model: 'stub', choices: [{ message: { content: JSON.stringify(proposal) } }] });
  });
  const call = async () => (await predict([source, f])).output;
  assert.equal((await call()).user_intents[0].object_id, 'obj_1');
  answer = 'not-sent';
  assert.deepEqual((await call()).user_intents, []);
  duplicate = true;
  v.entities.second = structuredClone(v.entities['private-key']);
  answer = 'r1';
  assert.deepEqual((await call()).user_intents, []);
  assert.equal(fake.mock.callCount(), 6);
});

test('模型提交的后续任务只链接本轮首选控件，旧分支和无效任务都不能挤掉当前操作', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const f = step(2);
  const base = f.current_view.targets.choose;
  // Local IDs deliberately collide with different wire aliases.
  f.current_view.targets = { K2: base, K1: { ...base, label: '结束' } };
  const frames = [step(1, 'earlier', 'source'), f];
  const valid = { via: 'K1', transition: 'resume', type: 'content_browse', seq: 1, evidence: [1, 2] };
  let next, intents = [];
  const fake = t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const { messages } = JSON.parse(body);
    const data = JSON.parse(messages[1].content);
    assert.equal(data.controls.K1.label, '转入');
    assert.deepEqual(data.progress.suspended, [1]);
    const p = { task: 'record_edit', evidence: [2], intents, actions: ['K1', 'K2'], next, branch: 'b1' };
    return Response.json({ model: 'offline', choices: [{ message: { content: JSON.stringify(p) } }] });
  });
  const run = async step => {
    next = step;
    const { output, error } = await predict(frames);
    assert.equal(error, null);
    assert.equal(output.next_actions[0].target_id, 'K2');
    return output;
  };
  const [resumed] = (await run(valid)).next_tasks;
  assert.deepEqual([resumed.task_type, resumed.transition, resumed.app_id, resumed.via_action_id],
    ['content_browse', 'resume', 'source', 'a1']);
  for (const change of [{ via: 'K2' }, { via: 'unknown' }, { seq: 2 }, { evidence: [1] }, { type: 'invalid' }]) {
    assert.deepEqual((await run({ ...valid, ...change })).next_tasks, []);
  }
  intents = ['edit', 'share'].map(action => ({
    action, entity: 'e1', object_type: 'other', evidence: [2], actions: ['K1'], support: 'inferred'
  }));
  const shared = await run(valid);
  assert.deepEqual(shared.next_tasks, []);
  assert.equal(shared.next_actions[0].intent_ids.length, 2);
  assert.equal(fake.mock.callCount(), 7);
});

test('中途丢失任务标识的点击或刷新仍属于唯一对象，关闭后不留下可引用的证据', () => {
  for (const end of ['task_cancelled', 'task_completed']) {
    for (const kind of ['tap', null]) {
      const frames = [step(1), step(2, 'private-1', 'tool', kind), step(3), step(4, 'private-1', 'tool', end)];
      frames[0].action.task_ref = frames[2].context.task_ref = frames[3].action.task_ref = 'T';
      const middle = prepare(frames.slice(0, 3));
      assert.deepEqual(middle.state.active.evidence, [1, 2, 3]);
      assert.deepEqual(middle.events.map(e => e.change), ['start', undefined, undefined]);
      const ctx = prepare(frames);
      assert.deepEqual(ctx.events.map(e => e.thread), [1, 1, 1, 1]);
      assert.deepEqual(ctx.state.progress, { active: null, suspended: [] });
      assert.equal(ctx.liveEvents.size + ctx.sources.size, 0);
      const goal = { action: 'edit', object_type: 'other', entity: 'x', actions: ['choose'],
        support: 'supported', evidence: [2] };
      const out = assemble(ctx, { ...empty, actions: ['choose'], intents: [goal] });
      assert.deepEqual([out.user_intents, out.next_actions], [[], []]);
    }
  }
});

test('共享对象的并行任务不争用无归属证据，未指名的结束信号不能取消任何一方', () => {
  const tagged = (n, tag, type = 'tap') => {
    const f = step(n, 'private-1', 'tool', type);
    if (tag) f.action.task_ref = tag;
    return f;
  };
  const pair = [tagged(1, 'one'), tagged(2, 'two')];
  const ambiguous = [...pair, tagged(3), tagged(4, null, 'task_cancelled')];
  const ctx = prepare(ambiguous);
  assert.deepEqual(ctx.state.progress, { active: null, suspended: [1, 2] });
  assert.deepEqual([...ctx.liveEvents], [1, 2]);
  assert.deepEqual([...ctx.sources], [1, 2]);
  assert.equal(ctx.events[2].thread, undefined);
  const unknown = prepare([...pair, tagged(3, 'unknown', 'task_cancelled')]);
  assert.deepEqual(unknown.state.progress, { active: 2, suspended: [1] });
  const conflicting = tagged(3, 'two', 'task_completed');
  conflicting.context.task_ref = 'one';
  assert.deepEqual([...prepare([...pair, conflicting]).liveEvents], [1, 2]);
  const resumed = prepare([...ambiguous, tagged(5, 'one', 'task_completed'), tagged(6, 'two')]);
  assert.deepEqual(resumed.state.active.evidence, [2, 6]);
  assert.deepEqual([...resumed.liveEvents], [2, 6]);
  assert.equal(resumed.events.at(-1).change, 'resume');

  const prefix = [tagged(1), tagged(2, 'one'), tagged(3), tagged(4, 'one', 'task_completed')];
  assert.equal(prepare(prefix).liveEvents.size, 0);
  const correction = { ...tagged(3, 'two'), revision: 2, available_at: step(5).available_at };
  const updated = prepare([...prefix, correction, tagged(6, 'two')]);
  assert.deepEqual(updated.state.active.evidence, [3, 6]);
  assert.deepEqual([...updated.liveEvents], [3, 6]);
});

test('在途推理跨连续等价刷新只调用一次，按最后一帧重验并投影，完成后不缓存', { timeout: 5000 }, async t => {
  const upstream = Promise.withResolvers();
  const fake = t.mock.fn(async () => { await upstream.promise; return reply({ ...empty, actions: ['K1'] }); });
  const post = await streaming(t, fake);
  const f = step(1), same = refresh(2, f), last = refresh(3, f);
  const first = await post([f]), second = await post([f, same]), final = await post([f, same, last]);
  assert.equal(fake.mock.callCount(), 1);
  assert.equal((await read(first)).error, 'cancelled');
  assert.equal((await read(second)).error, 'cancelled');
  assert.equal(fake.mock.calls[0].arguments[1].signal.aborted, false);
  upstream.resolve();
  const result = await read(final);
  assert.equal(result.error, null);
  assert.equal(result.output.through_seq, 3);
  assert.equal(result.output.as_of, last.available_at);
  assert.ok(readAgent2(result.agent2, last, gate));
  assert.equal(readAgent2(result.agent2, same, gate), null);
  const later = await post([f, same, last, refresh(4, last)]);
  assert.equal((await read(later)).error, null);
  assert.equal(fake.mock.callCount(), 2);
});

test('刷新中对象、版本、页面、控件、历史修订或推理范围变化都会切断在途共享', { timeout: 8000 }, async t => {
  let calls = 0;
  const fake = t.mock.fn(async (_, { signal }) => {
    if (++calls % 2) await new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return reply(empty);
  });
  const post = await streaming(t, fake);
  for (const mutate of [
    (_, b) => { b.current_view.entities.x.object_ref = 'other'; },
    (_, b) => { b.current_view.id = 'new'; },
    (_, b) => { b.current_view.page = '另一页'; },
    (_, b) => { b.current_view.targets.choose.actions = ['edit']; },
    (_, b) => { b.revision++; },
    (a, _) => { a.revision++; a.action.type = 'task_cancelled'; },
    (a, _) => { a.action.region = 'revision'; },
    (_, b, opts) => { opts.installedApps = ['tool', 'extra']; }
  ]) {
    const f = step(1), b = refresh(2, f), opts = {};
    const old = await post([f]);
    const count = fake.mock.callCount();
    mutate(f, b, opts);
    const next = await post([f, b], undefined, opts);
    assert.equal((await read(old)).error, 'cancelled');
    assert.equal(fake.mock.callCount(), count + 1);
    assert.equal(fake.mock.calls[count - 1].arguments[1].signal.aborted, true);
    assert.equal((await read(next)).error, null);
  }
});

test('刷新不能延长在途请求的原始时限', { timeout: 5000 }, async t => {
  let now = performance.now();
  t.mock.method(performance, 'now', () => now);
  const ready = Promise.withResolvers();
  const fake = t.mock.fn(async () => { await ready.promise; return reply({ ...empty, actions: ['K1'] }); });
  const post = await streaming(t, fake);
  const f = step(1);
  const opts = { timeoutMs: 3000 };
  const old = await post([f], undefined, opts);
  now += 1200;
  const next = await post([f, refresh(2, f)], undefined, opts);
  now += 2000;
  ready.resolve();
  assert.equal((await read(old)).error, 'cancelled');
  const packet = await read(next);
  assert.equal(fake.mock.callCount(), 1);
  assert.equal(packet.error, 'timeout');
  assert.equal(packet.output.intent.status, 'failed');
  assert.deepEqual(packet.output.intent.candidates, []);
});

test('结束后的同页刷新不能重建证据，新动作、独立任务和实际界面变化仍能开启进展', () => {
  for (const kind of ['task_cancelled', 'task_completed']) {
    const a = step(1), end = step(2, 'private-1', 'tool', kind);
    a.action.task_ref = end.action.task_ref = 'A';
    const b = refresh(3, end), c = refresh(4, end);
    c.context.task_ref = 'A';
    const frames = [a, end, b, c];
    const ctx = prepare(frames);
    assert.deepEqual(ctx.state.progress, { active: null, suspended: [] });
    assert.deepEqual([...ctx.liveEvents], []);
    assert.deepEqual([...ctx.sources], []);
    const restart = refresh(5, end);
    restart.context.task_ref = 'B';
    const changed = refresh(5, end);
    changed.current_view.entities.x.object_ref = 'other';
    for (const start of [restart, changed, step(5)]) {
      const updated = prepare([...frames, start]);
      assert.deepEqual([...updated.liveEvents], [5]);
      assert.equal(updated.state.progress.active, 5);
    }
  }
});

test('同一对象连续五帧的所有标识缺省与刷新组合，结束后均无残留', () => {
  for (const end of ['task_cancelled', 'task_completed']) {
    for (const path of combinations(['tap', 'tagged', 'refresh', 'tagged-refresh'])) {
      const frames = [taggedFrame(step(1), 'A')];
      for (const mode of path) {
        const n = frames.length + 1;
        const f = mode.endsWith('refresh') ? refresh(n, frames.at(-1)) : step(n);
        frames.push(mode.startsWith('tagged') ? taggedFrame(f, 'A') : f);
      }
      assert.ok(prepare(frames).events.every(e => e.thread === 1));
      const ctx = prepare([...frames, taggedFrame(step(7, undefined, undefined, end), 'A')]);
      assert.equal(ctx.liveEvents.size + ctx.sources.size, 0);
      assert.deepEqual(ctx.state.progress, { active: null, suspended: [] });
    }
  }
});

test('同一对象上的两项任务任意交错，无归属的结束不影响另一方的证据', () => {
  for (const end of ['task_cancelled', 'task_completed']) {
    for (const path of combinations(['A', 'B', null])) {
      const tags = ['A', 'B', ...path];
      const frames = tags.map((id, i) => taggedFrame(step(i + 1), id));
      frames.push(step(8, undefined, undefined, end), taggedFrame(step(9, undefined, undefined, end), 'A'));
      const keep = tags.flatMap((id, i) => id === 'B' ? [i + 1] : []);
      const ctx = prepare(frames);
      assert.deepEqual([...ctx.liveEvents], keep);
      assert.deepEqual([...ctx.sources], keep);
    }
  }
});

function combinations(values) {
  let paths = [[]];
  for (let i = 0; i < 5; i++) paths = paths.flatMap(p => values.map(v => [...p, v]));
  return paths;
}

function taggedFrame(f, id) {
  if (id) (f.action && f.seq % 2 ? f.action : f.context).task_ref = id;
  return f;
}
