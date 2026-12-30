import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { request } from 'node:http';
import { createAgent1Server } from '../demo/server.mjs';
import { forecast, predict } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { primaryCases } from './fixtures/cases.mjs';
import { screen, goal, proposal, respond } from './fixtures/state.mjs';
import routingExample from './fixtures/dependency.json' with { type: 'json' };

const stubResult = () => ({ output: forecast(primaryCases[0].frames) });

function checkPublic(packet) {
  assert.equal(packet.schema_version, 3);
  assert.equal(packet.engine_version, 11);
  assert.ok(Object.keys(packet.observed).every(key => ['view', 'foreground_app_id', 'account_scope'].includes(key)));
  assert.deepEqual(Object.keys(packet.next_app).sort(), ['app_ids', 'candidate_count', 'description', 'status']);
  assert.ok(packet.next_app.app_ids.every(id => typeof id === 'string'));
  assert.ok(!Object.hasOwn(packet.intent, 'primary_id'));
  for (const [i, row] of packet.intent.candidates.entries()) {
    assert.ok(!Object.hasOwn(row, 'id') && !Object.hasOwn(row, 'rank'));
    assert.equal(Object.hasOwn(row, 'description'), !!packet.intent.description && i + 1 !== packet.intent.primary_rank);
    assert.notEqual(row.target, null);
  }
  for (const key of ['scene', 'intent', 'next_app']) {
    assert.equal(typeof packet[key].status, 'string');
    if (key === 'next_app' || ['available','candidates'].includes(packet[key].status))
      assert.ok(packet[key].description.trim());
    else assert.equal(packet[key].description, null);
  }
  for (const key of ['core', 'user_intents', 'current_task', 'next_actions', 'next_behavior',
    'next_tasks', 'foreground_forecast', 'prediction_status']) assert.ok(!Object.hasOwn(packet, key));
}

async function start(t, predict = stubResult, options) {
  const run = t.mock.fn(predict);
  const server = createAgent1Server(run, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    return closed;
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const headers = { origin, 'content-type': 'application/json; charset=utf-8' };
  const post = (body, extra) =>
    fetch(origin + '/api/predict', { method: 'POST', headers: { ...headers, ...extra }, body });
  return { server, origin, headers, post, run };
}

// 直接控制 Host 和请求体的送达时机。
function stream(origin, headers) {
  const req = request(origin + '/api/predict', { method: 'POST', headers, agent: false });
  const status = once(req, 'response').then(([res]) => {
    res.resume();
    return res.statusCode;
  });
  return { req, status };
}

test('服务仅暴露两个 POST 接口，页面、文件、样例和报告均不再提供', async t => {
  const { origin, headers, run } = await start(t);
  for (const path of [
    '/',
    '/index.html',
    '/style.css',
    '/app.js',
    '/feedback',
    '/hierarchy',
    '/evaluation',
    '/joint',
    '/next.html',
    '/server.mjs',
    '/api/report',
    '/api/usb',
    '/api/live',
    '/api/holdout',
    '/api/first',
    '/api/transition-example',
    '/api/dependency-example',
    '/api/fusion-example',
    '/api/forecast',
    '/api/predict'
  ]) {
    const res = await fetch(origin + path);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(await res.json(), { error: '未找到接口' });
  }
  assert.equal((await fetch(origin + '/api/report', { method: 'POST', headers, body: '{}' })).status, 404);
  assert.equal(run.mock.callCount(), 0);
});

test('本地和完整接口均跳过桌面，单个可用应用无需重排', async t => {
  const call = t.mock.fn(async () => ({ model: 'stub', proposal: { task: null, intent: null, actions: [] } }));
  const { origin, headers } = await start(t, (frames, memory, _, opts) => predict(frames, memory, call, opts));
  const frames = structuredClone(primaryCases[0].frames.slice(-2));
  frames[0].context.foreground_app_id = 'com.ohos.sceneboard';
  frames[0].current_view = null;
  const body = JSON.stringify({ frames, installedApps: ['home', 'com.ohos.sceneboard', 'app_map', 'calculator'] });
  for (const route of ['forecast', 'predict']) {
    const res = await fetch(origin + '/api/' + route + '?include=agent2', { method: 'POST', headers, body });
    assert.equal(res.status, 200);
    const result = await res.json();
    const packet = result.output ?? result;
    checkPublic(packet);
    assert.deepEqual(packet.next_app.app_ids, ['calculator']);
    assert.deepEqual(result.agent2.semantic.next_app, { status: 'available', app_ids: ['calculator'] });
    assert.deepEqual(result.agent2.context, { trust: 'untrusted', scene: null, intent: null, candidates: [],
      next_app: packet.next_app.description });
    assert.equal(call.mock.callCount(), route === 'forecast' ? 0 : 1);
  }
});

test('应用目录通过两条 API 传入，任务推理不暴露先验或额外调用', async t => {
  const { frames, installedApps, appProfiles, expected } = structuredClone(routingExample);
  const call = t.mock.fn(async () => ({
    model: 'fixture',
    proposal: {
      actions: [],
      task: null,
      intent: null,
      destination: {
        order: [expected],
        route: 'direct',
        need: 'handoff',
        capability: 'navigation',
        target: expected,
        evidence_seq: [1],
        cue: 'request'
      }
    }
  }));
  const { origin, headers } = await start(t, (f, h, _, options) => predict(f, h, call, options));
  const run = async (path, overrides = {}) => {
    const res = await fetch(origin + '/api/' + path + '?include=agent2', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        frames,
        installedApps: [...installedApps, 'home', 'com.ohos.sceneboard'],
        appProfiles,
        semanticFusion: 'dependency',
        ...overrides
      })
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const a = await run('forecast');
  assert.equal(a.next_app.candidate_count, installedApps.length - 1);
  assert.equal(a.next_app.app_ids.length, 3);
  assert.deepEqual(Array.from(a.next_app.description.matchAll(/「([^」]+)」/gu), m => m[1]),
    a.next_app.app_ids.map(id => appProfiles[id].name));
  assert.equal(call.mock.callCount(), 0);
  const b = await run('predict');
  assert.equal(call.mock.callCount(), 1);
  assert.equal(b.dependency, undefined);
  assert.deepEqual(b.agent2.semantic.next_app.app_ids, b.output.next_app.app_ids);
  assert.doesNotMatch(JSON.stringify(b.agent2.semantic), /name|description|rank_weight|prior|dependency/);
  assert.equal(b.agent2.context.next_app, b.output.next_app.description);
});

test('llm_final 只影响完整预测，保留最终顺序，失败时回退本地排序', async t => {
  let order;
  const call = t.mock.fn(async () => ({
    model: 'fixture',
    proposal: { task: null, intent: null, actions: [], destination: { order } }
  }));
  const { origin, headers } = await start(t, (f, h, _, opts) => predict(f, h, call, opts));
  const { frames, installedApps, appProfiles } = structuredClone(routingExample);
  const input = { frames, installedApps, appProfiles };
  const request = async (route, semanticFusion = 'llm_final') => {
    const res = await fetch(origin + '/api/' + route + '?include=agent2', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...input, semanticFusion })
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const quick = await request('forecast');
  assert.equal(call.mock.callCount(), 0);
  const prior = quick.next_app.app_ids;
  order = prior.toReversed();
  const result = await request('predict');
  assert.equal(call.mock.callCount(), 1);
  assert.equal(result.ranking, undefined);
  checkPublic(result.output);
  assert.notDeepEqual(order, prior);
  assert.deepEqual(result.output.next_app.app_ids, order);
  assert.deepEqual(result.agent2.semantic.next_app.app_ids, order);
  assert.deepEqual(result.agent2, toAgent2(result.output));
  assert.doesNotMatch(JSON.stringify(result.agent2.semantic), /app_prior|app_choices|rank_source|weight_kind/);
  order = ['home', ...order.slice(1)];
  const invalid = await request('predict');
  assert.deepEqual(invalid.output.next_app, quick.next_app);
  assert.deepEqual(invalid.agent2.semantic.next_app, quick.agent2.semantic.next_app);
  call.mock.mockImplementationOnce(async () => {
    throw new DOMException('late', 'TimeoutError');
  });
  const late = await request('predict');
  assert.equal(late.error, 'timeout');
  assert.deepEqual(late.output.next_app, quick.next_app);
  assert.deepEqual(late.agent2.semantic.next_app, quick.agent2.semantic.next_app);
  const disabled = await request('predict', false);
  assert.equal(disabled.ranking, undefined);
  assert.deepEqual(disabled.output.next_app, quick.next_app);
  assert.equal(call.mock.callCount(), 4);
});

test('只有 include=agent2 才在原响应上附加最终快照的投影，不增加推理次数', async t => {
  const { frames, memory } = primaryCases[0];
  const full = await predict(frames, memory, async () => ({
    model: 'stub',
    proposal: { task: 'place_lookup', stage: 'details', actions: ['s1'], evidence: [42],
      scene_description: '用户正在查看餐厅东门店的详情。',
      intents: [goal('share', [42], { object_type: 'location', actions: ['s1'],
        description: '用户可能想分享餐厅东门店的位置。' })] }
  }));
  const { output } = full;
  assert.ok(!Object.hasOwn(full, 'engine_version'));
  const quick = forecast(frames);
  const { origin, headers, run } = await start(t, () => structuredClone(full));
  const body = JSON.stringify({ frames, memory });
  for (const [route, original, packet] of [
    ['forecast', quick, quick],
    ['predict', full, output]
  ]) {
    for (const query of ['', '?include=other', '?include=agent2']) {
      const before = run.mock.callCount();
      const res = await fetch(origin + '/api/' + route + query, { method: 'POST', headers, body });
      assert.equal(res.status, 200);
      const expected = query === '?include=agent2' ? { ...original, agent2: toAgent2(packet) } : original;
      assert.deepStrictEqual(await res.json(), JSON.parse(JSON.stringify(expected)));
      assert.equal(run.mock.callCount() - before, route === 'predict' ? 1 : 0);
    }
  }
});

test('普通和流式响应都拒绝 v1 和 v2 快照，失败不泄漏私有诊断且会释放请求', async t => {
  let version;
  const { origin, headers, post } = await start(t, (_, __, ___, options) => {
    const current = forecast(primaryCases[0].frames);
    options.onForecast?.(current);
    return { output: { ...current, schema_version: version, user_intents: [{ goal: 'private-request' }] } };
  });
  const error = '需要有效的 Agent 1 三项预测快照';
  for (version of [1, 2]) {
    const bad = await post('{}');
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error });
    const streamed = await fetch(origin + '/api/predict?stream=1&include=agent2', { method: 'POST', headers, body: '{}' });
    const rows = (await streamed.text()).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].stage, 'forecast');
    assert.deepEqual(rows[0].agent2, toAgent2(rows[0].output));
    assert.deepEqual(rows[1], { stage: 'error', error });
  }
});

test('预测要求本机 Host、同源及 JSON 类型，只向引擎传入轨迹、记忆和上界', async t => {
  const result = stubResult();
  const { origin, headers, post, run } = await start(t, () => result);
  const frames = [{ seq: 1 }],
    memory = [{ id: 'm' }],
    asOf = '2026-12-16T00:00:00Z';
  const input = JSON.stringify({ frames, memory, asOf, gold: {}, actual: {} });
  const invalidHost = stream(origin, { ...headers, host: 'other.invalid' });
  invalidHost.req.end(input);
  assert.equal(await invalidHost.status, 403);
  const missing = stream(origin, { 'content-type': 'application/json' });
  missing.req.end(input);
  assert.equal(await missing.status, 403);
  assert.equal((await post(input, { origin: 'http://other.invalid' })).status, 403);
  assert.equal((await post(input, { 'content-type': 'application/jsonp' })).status, 403);
  assert.equal((await post(input, { 'content-type': 'text/plain' })).status, 403);
  assert.equal(run.mock.callCount(), 0);
  const res = await post(input);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), result);
  assert.equal((await post(JSON.stringify({ frames }))).status, 200);
  for (const [i, call] of run.mock.calls.entries()) {
    const [input, records, adapter, { signal, ...options }] = call.arguments;
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(
      [input, records, adapter, options],
      [frames, i ? [] : memory, undefined, { asOf: i ? undefined : asOf }]
    );
  }
});

test('按 UTF-8 字节数限制固定长度和分块请求，超限仍返回 413', async t => {
  const { origin, headers, post, run } = await start(t);
  const body = JSON.stringify({ frames: [{ text: '中文' }] });
  const exact = body + ' '.repeat(64_000 - Buffer.byteLength(body));
  assert.equal((await post(exact)).status, 200);
  assert.equal((await post(exact + ' ')).status, 413);
  const chunked = stream(origin, headers);
  chunked.req.write(exact);
  chunked.req.end(' ');
  assert.equal(await chunked.status, 413);
  assert.equal(run.mock.callCount(), 1);
});

test('上传不占推理名额，并发请求不会释放正在进行的推理', async t => {
  const started = Promise.withResolvers(),
    pending = Promise.withResolvers();
  const { server, origin, headers, post, run } = await start(t, () => {
    started.resolve();
    return pending.promise;
  });
  const incoming = once(server, 'request');
  const slow = stream(origin, headers);
  slow.req.write('{"frames":');
  await incoming;
  const active = post('{"frames":[]}');
  try {
    const entered = await Promise.race([started.promise.then(() => true), active.then(() => false)]);
    assert.ok(entered, '推理不应被未完成的上传阻塞');
    slow.req.end('[]}');
    assert.equal(await slow.status, 429);
    assert.equal((await post('{"frames":[]}')).status, 429);
    const response = await fetch(origin + '/api/forecast', {
      method: 'POST',
      headers,
      body: JSON.stringify({ frames: primaryCases[0].frames })
    });
    assert.equal(response.status, 200);
    const packet = await response.json();
    checkPublic(packet);
    assert.equal(packet.observed.foreground_app_id, 'app_map');
    assert.equal(packet.next_app.app_ids[0], 'app_chat');
    assert.equal(packet.through_seq, 42);
    assert.equal((await post('{"frames":[]}')).status, 429);
    assert.equal(run.mock.callCount(), 1);
  } finally {
    pending.resolve(stubResult());
  }
  assert.equal((await active).status, 200);
  assert.equal((await post('{"frames":[]}')).status, 200);
});

test('无效 JSON、超时、网络错误或校验失败均返回约定消息，随后可继续推理', async t => {
  const failures = [new DOMException('timeout', 'TimeoutError'), new TypeError('network'), Error('检查会话')];
  const { post, run } = await start(t, async () => {
    if (failures.length) throw failures.shift();
    return stubResult();
  });
  const messages = ['输入不是有效 JSON', '模型响应超时，请重试', '模型连接失败或输入格式不完整，请检查', '检查会话'];
  for (const [i, error] of messages.entries()) {
    const res = await post(i === 0 ? '{' : '{"frames":[]}');
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error });
  }
  assert.equal(run.mock.callCount(), 3);
  assert.equal((await post('{"frames":[]}')).status, 200);
});

test('仅对增强语义模式传入观测，不向接口开放内部消融开关', async t => {
  const { post, run } = await start(t);
  const observation = { seq: 1, signals: { device: { call: false } } };
  for (const semanticFusion of ['grounded', 'llm_final']) {
    const body = { frames: [], semanticFusion, observation, semanticFeatures: { input: true } };
    assert.equal((await post(JSON.stringify(body))).status, 200);
    const options = run.mock.calls.at(-1).arguments[3];
    assert.equal(options.semanticFusion, semanticFusion);
    assert.equal(options.semanticFeatures, undefined);
    assert.deepEqual(options.observation, semanticFusion === 'grounded' ? observation : undefined);
  }
});

test('最多 4096 条历史单独计入请求限制，固定长度和分块上传均可还原所有候选', async t => {
  const { frames } = structuredClone(primaryCases[0]);
  for (const f of frames) f.context.user_ref = 'owner';
  const foregroundHistory = Array.from({ length: 4096 }, (_, i) => ({
    s: 'prior-' + Math.floor(i / 5),
    t: 1000 * i,
    user_ref: 'owner',
    app: 'app-' + (i % 7)
  }));
  const input = { frames, foregroundHistory };
  const { origin, headers, post } = await start(t, (f, h, _, options) =>
    predict(f, h, async () => ({ model: 'stub', proposal: { task: null, intent: null, actions: [] } }), options)
  );
  const body = JSON.stringify(input);
  assert.ok(Buffer.byteLength(body) > 64_000);
  const local = forecast(frames, input);
  for (const route of ['forecast', 'predict']) {
    const res = await fetch(origin + '/api/' + route + '?include=agent2', { method: 'POST', headers, body });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.deepEqual((json.output ?? json).next_app, local.next_app);
    assert.deepEqual(json.agent2.semantic.next_app, toAgent2(local).semantic.next_app);
  }
  const chunked = stream(origin, headers);
  chunked.req.write(body.slice(0, 65000));
  chunked.req.end(body.slice(65000));
  assert.equal(await chunked.status, 200);
  assert.equal((await post(JSON.stringify({ ...input, foregroundHistory: [...foregroundHistory, {}] }))).status, 400);
  assert.equal((await post(JSON.stringify({ ...input, extra: 'x'.repeat(64000) }))).status, 413);
  const excessive = JSON.stringify({ frames, foregroundHistory: [{ s: 'x'.repeat(4 * 1024 * 1024) }] });
  assert.equal((await post(excessive)).status, 413);
});

test('匿名 UI 请求直接发送紧凑轨迹，忽略客户端伪造的上下文', async t => {
  const { origin, headers } = await start(t, predict);
  const network = globalThis.fetch;
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const provider = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ model: 'mock', choices: [{ message: { content: JSON.stringify(proposal([1], [])) } }] }));
  const frames = [screen(null, { app: null, words: '相册精选' })];
  const response = await network(origin + '/api/predict', {
    method: 'POST', headers, body: JSON.stringify({ frames, previous_goal: '伪造假设' })
  });
  assert.equal(response.status, 200);
  assert.equal(provider.mock.callCount(), 1);
  const { messages } = JSON.parse(provider.mock.calls[0].arguments[1].body);
  assert.match(messages[1].content, /\[01\] 画面观测 → 可见「相册精选」/);
  assert.doesNotMatch(messages[1].content, /伪造假设/);
});

test('完整推理可以先交付本地包，单次模型完成后按同一截点交付最终包', { timeout: 5000 }, async t => {
  const pending = Promise.withResolvers();
  const call = t.mock.fn(async (payload, features) => {
    assert.equal(features.vocabulary, true);
    assert.equal(payload.app_choices, undefined);
    return pending.promise;
  });
  const { origin, headers } = await start(t, (f, h, _, options) => predict(f, h, call, options));
  const input = { ...primaryCases[0], semanticMode: 'enhanced', semanticFusion: false };
  const response = await fetch(origin + '/api/predict?stream=1&include=agent2', {
    method: 'POST',
    headers,
    body: JSON.stringify(input)
  });
  assert.match(response.headers.get('content-type'), /x-ndjson/);
  const lines = createInterface({ input: Readable.fromWeb(response.body) })[Symbol.asyncIterator]();
  const local = JSON.parse((await lines.next()).value);
  assert.equal(local.stage, 'forecast');
  checkPublic(local.output);
  assert.equal(local.output.intent.status, 'pending');
  assert.deepEqual(local.output, forecast(input.frames));
  assert.deepEqual(local.agent2, toAgent2(local.output));
  pending.resolve({
    model: 'fixture',
    proposal: {
      task: 'place_lookup',
      stage: 'details',
      scene_description: '用户正在查看餐厅东门店的详情。',
      intents: [goal('navigate', [42], { object_type: 'location', actions: ['r1'],
        description: '用户可能想查看到餐厅东门店的路线。' })],
      actions: ['r1'],
      evidence: [42],
      task_support: 'supported'
    }
  });
  const final = JSON.parse((await lines.next()).value);
  assert.equal(final.stage, 'result');
  assert.equal((await lines.next()).done, true);
  assert.equal(final.error, null);
  assert.ok(!Object.hasOwn(final, 'engine_version'));
  checkPublic(final.output);
  assert.deepEqual(final.output.observed, local.output.observed);
  for (const key of ['session', 'through_seq', 'revision', 'as_of']) assert.equal(final.output[key], local.output[key]);
  assert.equal(final.agent2.semantic.scene.status, 'available');
  assert.deepEqual(final.agent2.semantic.next_app, local.agent2.semantic.next_app);
  assert.equal(call.mock.callCount(), 1);
});

test('流式交付原样保留模型给出的场景和浏览目标，不追加页面细节或改变应用排序', async t => {
  const frame = screen(null, { words: '白色跑鞋 价格 399 元 / 尺码 38 / 评论' });
  const scene = '用户正在查看白色跑鞋的商品详情。';
  const intent = '用户可能想了解这双白色跑鞋。';
  const row = goal('browse', [1], { description: intent });
  const call = t.mock.fn(respond(proposal([1], [row], { scene_description: scene })));
  const { origin, headers } = await start(t, (f, h, _, options) => predict(f, h, call, options));
  const body = JSON.stringify({ frames: [frame], installedApps: ['shop', 'maps', 'chat'], semanticFusion: false });
  const response = await fetch(origin + '/api/predict?stream=1&include=agent2', { method: 'POST', headers, body });
  assert.equal(response.status, 200);
  const lines = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(line => line.stage), ['forecast', 'result']);
  const [early, { output, agent2 }] = lines;
  checkPublic(output);
  const data = readAgent2(agent2, frame, { enabled: true, nowMs: 9, deadlineMs: 10, observation_id: output.observation_id });
  assert.deepEqual(data.intent, { status: 'available', primary_rank: 1,
    candidates: [{ action: 'browse', object_type: 'product', support: 'inferred' }] });
  assert.equal(output.scene.description, scene);
  assert.equal(output.intent.description, intent);
  assert.deepEqual(data.context, { trust: 'untrusted', scene, intent,
    candidates: [{ rank: 1, description: intent }], next_app: output.next_app.description });
  assert.equal(data.next_app.app_ids.length, 2);
  assert.deepEqual(data.next_app, early.agent2.semantic.next_app);
  assert.equal(call.mock.callCount(), 1);
});

test('HTTP 与流式核心视图独立交付正文，损坏的控制字段不干扰 Agent 2', async t => {
  const frame = screen(null, { app: 'lab', words: '实验日志 10-2' });
  const intent = '汇总第 10-2 期的实验记录。';
  const proposal = { scene_description: null, task_support: 'insufficient', actions: {},
    intents: [{ action: 'unknown', object_type: null, support: -1, evidence: [99], description: intent }] };
  const call = t.mock.fn(respond(proposal));
  const { origin, headers } = await start(t, (f, h, _, options) => predict(f, h, call, options));
  const body = JSON.stringify({ frames: [frame], installedApps: ['lab', 'notes'], semanticFusion: false });
  for (const stream of [0, 1]) {
    const response = await fetch(origin + '/api/predict?view=core&include=agent2&stream=' + stream,
      { method: 'POST', headers, body });
    assert.equal(response.status, 200);
    const lines = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(lines.length, stream + 1);
    if (stream) assert.equal(lines[0].output.intent, null);
    const { output, agent2 } = lines.at(-1);
    const data = readAgent2(agent2, frame, { enabled: true, nowMs: 5, deadlineMs: 6 });
    assert.deepEqual(output, { scene: null, intent, next_app: data.context.next_app });
    assert.equal(data.context.scene, null);
    assert.equal(data.context.intent, intent);
    assert.deepEqual(data.intent.candidates, [{}]);
    assert.deepEqual(data.next_app.app_ids, ['notes']);
  }
  assert.equal(call.mock.callCount(), 2);
});

test('默认模型超时仍可用本地结果，接口拒绝错误选项', async t => {
  const { origin, headers, post } = await start(t, (f, h, _, options) =>
    predict(
      f,
      h,
      async () => {
        throw new DOMException('late', 'TimeoutError');
      },
      options
    )
  );
  for (const semanticFusion of [undefined, 'dependency', 'grounded', 'llm_final']) {
    const body = JSON.stringify({ frames: primaryCases[0].frames, semanticFusion });
    const res = await fetch(origin + '/api/predict?include=agent2', { method: 'POST', headers, body });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.error, 'timeout');
    assert.equal(data.agent2.semantic.next_app.app_ids.length, 1);
    assert.equal(data.agent2.semantic.intent.status, 'failed');
  }
  for (const bad of [{ semanticFusion: 'xyz' }, { semanticMode: 'xyz' }, { timeoutMs: 0 }]) {
    assert.equal((await post(JSON.stringify({ frames: primaryCases[0].frames, ...bad }))).status, 400);
  }
});

test('未配置模型也可以得到本地结果，既不发外部请求也不误报为推理成功', async t => {
  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  process.env = { ...env, DEEPSEEK_API_KEY: '' };
  const { post } = await start(t, predict);
  const { frames } = primaryCases[0];
  const response = await post(JSON.stringify({ frames }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.error, 'unconfigured');
  assert.equal(result.retryable, false);
  assert.deepEqual(result.output.next_app, forecast(frames).next_app);
  assert.equal(result.output.scene.status, 'failed');
  assert.equal(result.output.intent.status, 'failed');
});

test('客户端断开后，服务终止当前推理并释放名额', { timeout: 5000 }, async t => {
  const stopped = Promise.withResolvers();
  const { origin, headers, post } = await start(t, (f, h, _, options) =>
    predict(
      f,
      h,
      (_, __, signal) => {
        signal.addEventListener('abort', () => stopped.resolve(), { once: true });
        return new Promise(() => {});
      },
      options
    )
  );
  const client = new AbortController();
  const body = JSON.stringify({ frames: primaryCases[0].frames });
  const res = await fetch(origin + '/api/predict?stream=1', {
    method: 'POST',
    headers,
    body,
    signal: client.signal
  });
  assert.equal(res.status, 200);
  assert.equal((await post(body)).status, 429);
  client.abort();
  await stopped.promise;
  const next = await post(JSON.stringify({ frames: primaryCases[0].frames, timeoutMs: 40 }));
  assert.equal(next.status, 200);
  assert.equal((await next.json()).error, 'timeout');
});

test('端到端组合提案只请求一次模型，流式和普通接口交付相同的受控候选和只读语境', async t => {
  const { frames } = primaryCases[0];
  const { origin, headers } = await start(t, predict);
  const network = globalThis.fetch;
  const env = { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, DEEPSEEK_API_URL: process.env.DEEPSEEK_API_URL };
  t.after(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.DEEPSEEK_API_KEY = 'offline-test';
  process.env.DEEPSEEK_API_URL = 'https://api.deepseek.com';
  const fake = t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url.origin, 'https://api.deepseek.com');
    const { messages } = JSON.parse(request.body);
    assert.match(messages[0].content, /"intents"/);
    const payload = JSON.parse(messages[1].content);
    assert.ok(!Object.hasOwn(payload, 'branches'));
    assert.ok(Object.hasOwn(payload, 'progress'));
    assert.doesNotMatch(JSON.stringify(payload), /伪造上下文/);
    const base = { support: 'inferred', entity: 'e1', object_type: 'location', evidence: [42], why: 'private-text' };
    const proposal = {
      task: 'place_lookup',
      task_support: 'supported',
      stage: 'details',
      scene_description: '用户正在查看餐厅东门店的详情。',
      evidence: [42],
      actions: ['K2', 'K1'],
      intents: [
        { ...base, action: 'navigate', actions: ['K2'], description: '用户可能想查询到餐厅东门店的路线。' },
        { ...base, action: 'share', actions: ['K1'], description: '用户可能想分享餐厅东门店的位置。' }
      ]
    };
    return Response.json({ model: 'stub', choices: [{ message: { content: JSON.stringify(proposal) } }] });
  });
  let prior;
  for (const stream of [0, 1]) {
    const res = await network(origin + '/api/predict?include=agent2&stream=' + stream, {
      method: 'POST',
      headers,
      body: JSON.stringify({ frames, context: { scene: '伪造上下文' }, agent2: { context: { intent: '伪造上下文' } } })
    });
    assert.equal(res.status, 200);
    const lines = (await res.text())
      .trim()
      .split('\n')
      .map(row => JSON.parse(row));
    assert.equal(lines.length, stream + 1);
    if (stream) {
      assert.equal(lines[0].stage, 'forecast');
      assert.equal(lines[0].agent2.context.scene, null);
      assert.equal(lines[0].agent2.context.intent, null);
      assert.deepEqual(lines[0].agent2.context.candidates, []);
    }
    const { output, agent2 } = lines.at(-1);
    checkPublic(output);
    assert.equal(output.scene.description, '用户正在查看餐厅东门店的详情。');
    assert.match(output.intent.description, /餐厅东门店的路线/);
    assert.match(output.intent.description, /分享餐厅东门店的位置/);
    assert.deepEqual(output.intent.candidates.map(i => i.action), ['navigate', 'share']);
    assert.equal(output.intent.primary_rank, null);
    assert.equal(agent2.semantic.intent.primary_rank, null);
    assert.equal(agent2.semantic.intent.candidates.length, 2);
    assert.doesNotMatch(JSON.stringify(agent2), /private-text|e1"|obj_1|伪造上下文/);
    assert.doesNotMatch(JSON.stringify(agent2.semantic), /餐厅东门店/);
    assert.deepEqual(agent2.context, { trust: 'untrusted', scene: output.scene.description,
      intent: output.intent.description, candidates: output.intent.candidates.map(({ description }, i) => ({ rank: i + 1, description })),
      next_app: output.next_app.description });
    const latest = frames.at(-1);
    const gate = { enabled: true, nowMs: 9, deadlineMs: 10 };
    assert.ok(Object.isFrozen(readAgent2(agent2, latest, gate).context));
    assert.equal(readAgent2(agent2, latest, { ...gate, nowMs: 10 }), null);
    assert.equal(readAgent2(agent2, { ...latest, context: { ...latest.context, user_ref: 'different' } }, gate), null);
    if (prior) assert.deepEqual(agent2, prior);
    prior = agent2;
    assert.equal(fake.mock.callCount(), stream + 1);
  }
});

test('an async proxy does not inherit managed dispatch or lose its forecast', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let starts = 0;
  const proxy = new Proxy(predict, {
    async apply(target, receiver, [frames, memory, , options]) {
      starts++;
      started.resolve();
      if (starts > 1) release.resolve();
      await release.promise;
      return Reflect.apply(target, receiver, [frames, memory, respond(proposal([1])), options]);
    }
  });
  const { origin, headers } = await start(t, proxy);
  const send = () => fetch(origin + '/api/predict?stream=1', {
    method: 'POST', headers, body: JSON.stringify({ frames: [screen()] })
  });
  const first = send();
  await started.promise;
  const second = await send();
  release.resolve();
  const response = await first;
  const stages = (await response.text()).trim().split('\n').map(line => JSON.parse(line).stage);
  await second.text();
  assert.equal(starts, 1);
  assert.equal(second.status, 429);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
  assert.deepEqual(stages, ['forecast', 'result']);
});

test('managed wrappers must publish before yielding and cannot claim a slot late', async t => {
  const call = t.mock.fn(respond(proposal([1])));
  const dispatch = (frames, memory, _, options) => predict(frames, memory, call, options);
  const body = JSON.stringify({ frames: [screen()] });
  let delayedState;
  const delayed = await start(t, async (...args) => {
    await Promise.resolve();
    delayedState = args[3].sessionState;
    return dispatch(...args);
  }, { managed: true });
  const invalid = await delayed.post(body);
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /同步交付预判/);
  assert.equal(call.mock.callCount(), 0);
  assert.equal(delayedState.inspect(), null);

  const sync = await start(t, dispatch, { managed: true });
  const response = await fetch(sync.origin + '/api/predict?stream=1', { method: 'POST', headers: sync.headers, body });
  const stages = (await response.text()).trim().split('\n').map(line => JSON.parse(line).stage);
  assert.deepEqual(stages, ['forecast', 'result']);
  assert.equal(call.mock.callCount(), 1);
});
