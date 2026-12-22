import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { request } from 'node:http';
import { createAgent1Server } from '../demo/server.mjs';
import { forecast, predict, predictOriginal } from '../demo/engine.mjs';
import { toAgent2 } from '../demo/agent2.mjs';
import { primaryCases } from './fixtures/cases.mjs';
import routingExample from './fixtures/dependency.json' with { type: 'json' };

async function start(t, predict = () => ({ ok: true })) {
  const run = t.mock.fn(predict);
  const server = createAgent1Server(run);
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
    assert.deepEqual(packet.foreground_forecast.destinations, [{ app_id: 'calculator', rank_weight: 1 }]);
    assert.deepEqual(result.agent2.semantic.app_forecast.destinations, packet.foreground_forecast.destinations);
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
  const { origin, headers } = await start(t, (f, h, _, options) => predictOriginal(f, h, call, options));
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
  assert.equal(a.foreground_forecast.candidate_count, installedApps.length - 1);
  assert.equal(call.mock.callCount(), 0);
  const b = await run('predict');
  assert.equal(call.mock.callCount(), 1);
  assert.ok(b.dependency.decision.supported);
  assert.deepEqual(b.dependency.prior, a.foreground_forecast.destinations);
  assert.deepEqual(b.agent2.semantic.app_forecast.destinations, b.output.foreground_forecast.destinations);
});

test('llm_final 仅影响完整预测，精简包使用最终顺序，失败时标明统计回退', async t => {
  let order;
  const call = t.mock.fn(async () => ({
    model: 'fixture',
    proposal: { task: null, intent: null, actions: [], destination: { order } }
  }));
  const { origin, headers } = await start(t, (f, h, _, opts) => predictOriginal(f, h, call, opts));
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
  assert.equal(quick.agent2.meta.app_rank_source, undefined);
  const prior = quick.foreground_forecast.destinations;
  order = prior.map(r => r.app_id).reverse();
  const result = await request('predict');
  assert.equal(call.mock.callCount(), 1);
  assert.equal(result.ranking.source, 'model');
  assert.deepEqual(result.ranking.prior, prior);
  assert.equal(result.agent2.meta.app_rank_source, 'model');
  assert.equal(result.agent2.meta.app_weight_kind, 'ordinal');
  assert.deepEqual(
    result.agent2.semantic.app_forecast.destinations,
    order.map((app_id, i) => ({ app_id, rank_weight: (3 - i) / 6 }))
  );
  assert.deepEqual(result.agent2, toAgent2(result.output));
  assert.doesNotMatch(JSON.stringify(result.agent2.semantic), /app_prior|app_choices|rank_source|weight_kind/);
  order = ['home', ...order.slice(1)];
  const invalid = await request('predict');
  assert.equal(invalid.agent2.meta.app_rank_source, 'fallback');
  assert.equal(invalid.agent2.meta.app_weight_kind, 'statistical');
  assert.deepEqual(invalid.agent2.semantic.app_forecast, quick.agent2.semantic.app_forecast);
  call.mock.mockImplementationOnce(async () => {
    throw new DOMException('late', 'TimeoutError');
  });
  const late = await request('predict');
  assert.equal(late.ranking.reason, 'timeout');
  assert.equal(late.agent2.meta.app_rank_source, 'fallback');
  assert.deepEqual(late.agent2.semantic.app_forecast, quick.agent2.semantic.app_forecast);
  const disabled = await request('predict', false);
  assert.equal(disabled.ranking, undefined);
  assert.equal(disabled.agent2.meta.app_rank_source, undefined);
  assert.equal(call.mock.callCount(), 4);
});

test('只有 include=agent2 才在原响应上附加最终快照的投影，不增加推理次数', async t => {
  const { frames, memory } = primaryCases[0];
  const full = await predict(frames, memory, async () => ({
    model: 'stub',
    proposal: { task: 'place_lookup', intent: 'share_location', actions: ['s1'], evidence: [42] }
  }));
  const { output } = full;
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

test('预测要求本机 Host、同源及 JSON 类型，只向引擎传入轨迹、记忆和上界', async t => {
  const result = { output: { summary: '本地回放' }, engine_version: 5 };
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
    assert.equal(packet.foreground_forecast.current_app_id, 'app_map');
    assert.equal(packet.task_context.from_app_id, 'app_chat');
    assert.equal(packet.observed.seq, 42);
    assert.equal((await post('{"frames":[]}')).status, 429);
    assert.equal(run.mock.callCount(), 1);
  } finally {
    pending.resolve({ ok: true });
  }
  assert.equal((await active).status, 200);
  assert.equal((await post('{"frames":[]}')).status, 200);
});

test('无效 JSON、超时、网络错误或校验失败均返回约定消息，随后可继续推理', async t => {
  const failures = [new DOMException('timeout', 'TimeoutError'), new TypeError('network'), Error('检查会话')];
  const { post, run } = await start(t, async () => {
    if (failures.length) throw failures.shift();
    return { ok: true };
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
    predictOriginal(f, h, async () => ({ model: 'stub', proposal: { task: null, intent: null, actions: [] } }), options)
  );
  const body = JSON.stringify(input);
  assert.ok(Buffer.byteLength(body) > 64_000);
  const local = forecast(frames, input);
  for (const route of ['forecast', 'predict']) {
    const res = await fetch(origin + '/api/' + route + '?include=agent2', { method: 'POST', headers, body });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.deepEqual((json.output ?? json).foreground_forecast, local.foreground_forecast);
    assert.deepEqual(json.agent2.semantic.app_forecast, toAgent2(local).semantic.app_forecast);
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
  assert.deepEqual(local.output, forecast(input.frames));
  assert.deepEqual(local.agent2, toAgent2(local.output));
  pending.resolve({
    model: 'fixture',
    proposal: {
      task: 'place_lookup',
      stage: 'details',
      intent: 'check_route',
      actions: ['r1'],
      evidence: [42],
      task_support: 'supported'
    }
  });
  const final = JSON.parse((await lines.next()).value);
  assert.equal(final.stage, 'result');
  assert.equal((await lines.next()).done, true);
  assert.equal(final.error, null);
  assert.equal(final.agent2.semantic.recognition.task.status, 'supported');
  assert.deepEqual(final.agent2.semantic.app_forecast, local.agent2.semantic.app_forecast);
  assert.equal(call.mock.callCount(), 1);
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
    assert.equal(data.agent2.semantic.app_forecast.destinations.length, 1);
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
  assert.deepEqual(result.output, forecast(frames));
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

test('端到端组合提案只请求一次模型，流式和普通接口交付相同的受控候选', async t => {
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
    assert.ok(payload.branches.every(b => !b.goal && !b.type));
    const base = { support: 'inferred', entity: 'e1', object_type: 'location', evidence: [42], why: 'private-text' };
    const proposal = {
      task: 'place_lookup',
      task_support: 'supported',
      stage: 'details',
      evidence: [42],
      actions: ['r1', 's1'],
      intents: [
        { ...base, action: 'navigate', actions: ['r1'] },
        { ...base, action: 'share', actions: ['s1'] }
      ]
    };
    return Response.json({ model: 'stub', choices: [{ message: { content: JSON.stringify(proposal) } }] });
  });
  let prior;
  for (const stream of [0, 1]) {
    const res = await network(origin + '/api/predict?include=agent2&stream=' + stream, {
      method: 'POST',
      headers,
      body: JSON.stringify({ frames })
    });
    assert.equal(res.status, 200);
    const lines = (await res.text())
      .trim()
      .split('\n')
      .map(row => JSON.parse(row));
    assert.equal(lines.length, stream + 1);
    if (stream) assert.equal(lines[0].stage, 'forecast');
    const { output, agent2 } = lines.at(-1);
    assert.deepEqual(
      output.user_intents.map(i => i.intent_type),
      ['check_route', 'share_location']
    );
    assert.equal(agent2.semantic.intent, null);
    assert.equal(agent2.semantic.intent_candidates.length, 2);
    assert.doesNotMatch(JSON.stringify(agent2), /private-text|e1"|obj_1/);
    if (prior) assert.deepEqual(agent2, prior);
    prior = agent2;
    assert.equal(fake.mock.callCount(), stream + 1);
  }
});
