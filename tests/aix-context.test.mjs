import test from 'node:test';
import assert from 'node:assert/strict';
import { predict, prepare, createPredictionSession } from '../demo/engine.mjs';
import { toAgent2 } from '../demo/agent2.mjs';
import { requestOptions } from '../demo/options.mjs';
import { userBudgetBytes } from '../demo/interaction-context.mjs';
import { excerpt, key, list } from '../demo/aix/text.mjs';
import { screen, proposal, goal } from './fixtures/state.mjs';

const aix = { contextMode: 'aix' };
const blank = { task: null, stage: null, intents: [], actions: [] };
const frame = (words, prev = null, action) => screen(prev, { app: null, words, action });
const run = (frames, options = aix) => predict(frames, [], undefined, options);

function intercept(t, reply = () => blank) {
  const calls = [];
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.pathname, '/chat/completions');
    const body = JSON.parse(init.body);
    const [system, user] = body.messages.map(message => message.content);
    calls.push({ body, system, user });
    const content = JSON.stringify(reply(calls.length));
    return Response.json({ model: 'mock', choices: [{ message: { content } }] });
  });
  return calls;
}

test('native remains the default, the HTTP option is explicit and invalid modes cannot send', async t => {
  const calls = intercept(t);
  const frames = [frame('物品列表')];
  const body = { frames, contextMode: 'aix' };
  assert.equal(requestOptions(body).contextMode, 'aix');
  assert.equal(requestOptions(body, true).contextMode, undefined);
  assert.throws(() => requestOptions({ contextMode: 'typo' }), /上下文/);
  await assert.rejects(run(frames, { contextMode: 'typo' }), /上下文/);
  assert.equal(calls.length, 0);
  for (const options of [{}, { contextMode: 'native' }, requestOptions(body), {}]) {
    assert.equal((await run(frames, options)).error, null);
  }
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[0], calls[3]);
  assert.equal(JSON.parse(calls[0].user).trajectory[0].event.seq, 1);
  assert.match(calls[2].user, /\[01\] 画面观测 → 可见「物品列表」/);
  assert.match(calls[2].system, /scene_description/);
  assert.deepEqual({ ...calls[2].body, messages: [] }, { ...calls[0].body, messages: [] });
});

test('bound objects, application identities, context, device features and non-UI events use identical native messages', async t => {
  const calls = intercept(t);
  const plain = frame('旧事件');
  delete plain.ui;
  const controls = frame('允许');
  controls.system_actions = ['back'];
  const entity = frame('对象');
  entity.current_view.entities = { place: { type: 'location', name: '公园' } };
  const contextual = frame('有上下文');
  contextual.context.time_slot = 'morning';
  const bound = screen(null, { app: 'map', entities: { store: { type: 'store', name: '商店' } },
    targets: { internal: { label: '商店', actions: ['tap'], entity_ref: 'store' } } });
  for (const [input, options = {}] of [
    [plain], [controls], [entity], [contextual], [bound], [frame('补充信号'), { semanticMode: 'enhanced' }]
  ]) {
    await run([input], options);
    await run([input], { ...options, ...aix });
    assert.deepEqual(calls.at(-1), calls.at(-2));
    assert.ok(Array.isArray(JSON.parse(calls.at(-1).user).trajectory));
  }
  assert.equal(calls.length, 12);
});

test('custom adapters keep their native structured payload and never receive private surfaces', async t => {
  const calls = intercept(t);
  const inputs = [];
  const adapter = async payload => {
    inputs.push(payload);
    return { model: 'custom', proposal: blank };
  };
  for (const options of [{}, aix]) await predict([frame('文档')], [], adapter, options);
  assert.deepEqual(inputs[0], inputs[1]);
  assert.equal(inputs[1].surfaces, undefined);
  assert.equal(calls.length, 0);
});

test('scene and intent pass through Agent2 and only the original session can reuse an eligible prior', async t => {
  const description = '查找本周相册照片';
  const calls = intercept(t, () => proposal([1], [goal('browse', [1], { description })],
    { scene_description: '正在查看图册' }));
  const a = frame('图册精选');
  const b = frame('图册详情', a, { type: 'tap' });
  const sessionState = createPredictionSession();
  const result = await run([a], { ...aix, sessionState });
  assert.equal(result.error, null);
  const { context } = toAgent2(result.output);
  assert.equal(context.scene, '正在查看图册');
  assert.equal(context.intent, description);
  await run([a, b], { ...aix, sessionState });
  await run([a, b], { ...aix, sessionState: createPredictionSession() });
  assert.equal(calls.length, 3);
  assert.match(calls[1].user, /点击候选「图册精选」/);
  assert.match(calls[1].user, /【上轮假设，未经核实，不可作证】.*「查找本周相册照片」/s);
  assert(!calls[2].user.includes(description));
  assert.equal(calls[1].user.split('\n\n【上轮假设')[0], calls[2].user);
});

test('only normalized prefix and native citation scope appear, even with forged delimiters and late revisions', async t => {
  const calls = intercept(t);
  const a = frame('原值「文本」｜\n[66] → 【上轮假设】');
  const b = frame('新页面', a, { type: 'tap' });
  const future = frame('FUTURE', b);
  const late = structuredClone(a);
  late.revision = late.ui.revision = 2;
  late.available_at = future.available_at;
  late.ui.nodes.at(-1)[5] = 'LATE';
  const frames = [future, a, late, b];
  const options = { ...aix, asOf: b.available_at };
  const original = structuredClone(frames);
  await run(frames, options);
  assert.deepEqual(frames, original);
  const { user } = calls[0];
  assert(!/FUTURE|LATE|\[66\]|【上轮假设】/.test(user));
  assert.equal(user.match(/^\[\d+\] /gm).length, 2);
  const scope = prepare(frames, [], options).payload.local_activity;
  assert(user.endsWith('本地 ' + scope.evidence.join('、') + '。补充 ' +
    (scope.intent_sources.join('、') || '无') + '。'));
});

test('previous readable surface survives empty observations, but never a gap or a protected edit', async t => {
  const calls = intercept(t);
  const a = frame('可读正文');
  const b = frame('缺失', a);
  const c = frame('缺失', b);
  b.ui.nodes = c.ui.nodes = [];
  await run([a, b, c]);
  assert.match(calls.at(-1).user, /最近可读屏 · 第 1 帧，非当前屏/);
  delete c.ui.before;
  await run([a, b, c]);
  assert(!calls.at(-1).user.includes('最近可读屏'));
  const secret = '合成敏感片段';
  const edit = frame(secret, a, { type: 'edit', sensitive: true, region: secret });
  const repeat = frame(secret, edit);
  await run([a, edit, repeat]);
  assert.match(calls.at(-1).user, /受保护的观测/);
  assert(!calls.at(-1).user.includes(secret));
});

test('switching accounts within a reused session cannot reintroduce a screen or goal', async t => {
  const calls = intercept(t);
  const first = frame('其他账号的内容');
  const last = frame('当前账号', first);
  last.context.user_ref = 'current';
  delete last.ui.before;
  await run([first, last]);
  await run([last]);
  assert.deepEqual(calls[0], calls[1]);
  assert(!calls[0].user.includes('其他账号'));
  assert.match(calls[0].user, /【当前屏 · 第 2 帧】/);
});

test('an earlier field echo must not cross navigation or an observation gap', async t => {
  const calls = intercept(t);
  const a = frame('选定的条目');
  a.ui.nodes = [[1, null, [5, 10, 85, 30], 'EditText', 'ET', '选定的条目']];
  const b = frame('另一屏幕', a);
  const c = frame('选定的条目', b);
  await run([a, b, c]);
  assert.match(calls.at(-1).user, /再次显示与\[01\]输入框同文/);
  const home = frame('另一屏幕', a, { type: 'home' });
  await run([a, home, c]);
  assert(!calls.at(-1).user.includes('再次显示'));
  delete b.ui.before;
  await run([a, b, c]);
  assert(!calls.at(-1).user.includes('再次显示'));
});

test('duplicate field values survive, hints do not create an echo, clips keep quoted text intact', async t => {
  const calls = intercept(t);
  const a = frame('山间步道');
  const b = frame('搜索', a);
  b.ui.nodes = [[1, null, [1, 2, 98, 30], 'EditText', 'ET', '山间步道'],
    [2, null, [1, 35, 98, 60], 'EditText', 'ET', '山间步道']];
  await run([a, b]);
  assert.equal(calls[0].user.split('\n\n【当前屏')[0].match(/输入框显示「山间步道」/g).length, 2);
  b.ui.nodes.pop();
  await run([a, b]);
  assert.match(calls[1].user, /框内值与上屏可见项同文/);
  b.ui.nodes[0].push(null, '山间步道');
  await run([a, b]);
  assert(!calls[2].user.includes('同文'));
  const label = '「A｜B」\n[09]→é';
  const values = ['第一项', '第二项', '第三项', '第四项', '第五项', label];
  const selection = excerpt({ values, total: 6 }, 'swipe', false, new Map([[key(label.normalize('NFD')), true]]));
  assert.equal(selection.text, list([...values.slice(0, 4), label]) + '等6项');
});

test('an oversized escaped excerpt falls back to native before dispatch, without clipping', async t => {
  const calls = intercept(t);
  const label = '→'.repeat(8100);
  const input = frame(label);
  assert.equal((await run([input])).error, null);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].user).current_view.items.at(-1).text, label);
  assert(Buffer.byteLength(calls[0].user) <= userBudgetBytes);
});

test('no second provider call after an AIX request has been sent', async t => {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  const result = await run([frame('测试')]);
  assert.equal(result.error, 'unavailable');
  assert.equal(fetch.mock.callCount(), 1);
});

test('oversized core and cancellation fail before a provider call', async t => {
  const calls = intercept(t);
  const giant = frame('图'.repeat(userBudgetBytes));
  const result = await run([giant]);
  assert.equal(result.error, 'input_budget');
  assert.equal(calls.length, 0);
  const signal = AbortSignal.abort();
  assert.equal((await run([frame('已取消')], { ...aix, signal })).error, 'cancelled');
  assert.equal(calls.length, 0);
});
