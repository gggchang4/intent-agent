import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { forecast, learnVerifiedMemory, predict, predictOriginal } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { createAgent1Server } from '../demo/server.mjs';
import input from './fixtures/forecast.json' with { type: 'json' };
import { observation } from './fixtures/observation.mjs';

const { frames } = input;
const last = frames.at(-1);
const gate = { enabled: true, nowMs: 1, deadlineMs: 2 };
const goal = { entity: 'e1', object_type: 'location', evidence: [40, 42], support: 'inferred' };
const route = { ...goal, action: 'navigate', actions: ['r1'] };
const share = { ...goal, action: 'share', target: 'source', actions: ['s1'] };
const task = { task: 'place_lookup', stage: 'details', evidence: [41, 42] };

test('默认接口遇到明确请求仍调用一次模型，普通与流式请求交付同一套预测', async t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, DEEPSEEK_API_KEY: 'offline-test', DEEPSEEK_API_URL: 'https://api.deepseek.com' };
  const server = createAgent1Server();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const body = structuredClone(input);
  body.installedApps = ['app_map', 'app_music', 'app_chat', 'app_browser', 'app_notes', 'home', 'locked'];
  body.frames.at(-1).context.gold = 'held-out-answer';
  const order = ['app_notes', 'app_browser', 'app_music'];
  const proposal = { ...task, intents: [route], actions: ['r1'], destination: { order } };
  const send = globalThis.fetch;
  const model = t.mock.method(globalThis, 'fetch', async () => Response.json({
    model: 'stub', choices: [{ message: { content: JSON.stringify(proposal) } }]
  }));

  for (const stream of [0, 1]) {
    const res = await send(origin + '/api/predict?include=agent2&stream=' + stream, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal(res.status, 200);
    const rows = (await res.text()).trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => row.stage), stream ? ['forecast', 'result'] : [undefined]);
    if (stream) assert.deepEqual(rows[0].output, forecast(body.frames, body));
    assert.equal(model.mock.callCount(), stream + 1);
    const request = JSON.parse(model.mock.calls.at(-1).arguments[1].body);
    assert.equal(request.response_format.type, 'json_object');
    const example = JSON.parse(request.messages[0].content.split('\n').find(line => line.startsWith('{')));
    assert.equal(example.destination.order.length, 3);
    assert.equal(typeof example.actions[0], 'string');
    const payload = JSON.parse(request.messages.at(-1).content);
    assert.equal(payload.destination_mode, 'direct');
    assert.deepEqual(payload.app_choices.map(c => c.id).sort(), ['app_browser', 'app_chat', 'app_music', 'app_notes']);
    assert.doesNotMatch(JSON.stringify(payload), /app_prior|stats|journey-|example-user|held-out-answer|rank_weight/);
    assert.ok(payload.branches.every(b => !b.goal && !b.type));
    const { output, agent2, error } = rows.at(-1);
    assert.equal(error, null);
    assert.equal(output.next_actions[0].target_id, 'r1');
    assert.equal(output.basis.action, 'model');
    assert.deepEqual(agent2, toAgent2(output));
    assert.equal(agent2.meta.app_rank_source, 'model');
    assert.equal(agent2.meta.app_weight_kind, 'ordinal');
    assert.equal(agent2.semantic.app_forecast.timing, null);
    assert.equal(agent2.semantic.app_forecast.outside, null);
    assert.deepEqual(readAgent2(agent2, last, gate).app_forecast.destinations.map(d => d.app_id), order);
    assert.equal(readAgent2(agent2, { ...last, revision: last.revision + 1 }, gate), null);
  }
});

test('关闭应用排序时不向模型传应用目录，两个版本的预测快照可用同一接口读取', async () => {
  const call = async payload => {
    assert.equal(payload.app_choices, undefined);
    assert.doesNotMatch(JSON.stringify(payload), /app_music|journey-|app_prior/);
    return { model: 'stub', proposal: { ...task, intents: [route], actions: ['r1'] } };
  };
  for (const semanticFusion of ['off', false]) {
    const options = { ...input, semanticFusion };
    const direct = await predict(frames, [], call, options);
    const original = await predictOriginal(frames, [], call, options);
    assert.equal(direct.error, null);
    assert.deepEqual(direct.output, original.output);
    assert.deepEqual(toAgent2(direct.output), toAgent2(original.output));
    assert.deepEqual(direct.output.foreground_forecast, forecast(frames, options).foreground_forecast);
  }
});

test('强意图不重排模型的操作，共享首选操作的后续任务只作条件候选', async () => {
  const run = intents => predict(frames, [], async payload => ({
    model: 'stub',
    proposal: {
      ...task, actions: ['s1', 'r1'], intents,
      branch: payload.branches.find(b => b.via === 's1' && b.transition === 'resume').key
    }
  }));
  const { output } = await run([share, { ...route, support: 'supported' }]);
  assert.deepEqual(output.next_actions.map(a => a.target_id), ['s1', 'r1']);
  assert.equal(output.next_tasks[0].via_action_id, output.next_actions[0].id);
  const semantic = toAgent2(output).semantic;
  assert.equal(semantic.intent.type, 'check_route');
  assert.deepEqual(semantic.intent_candidates.find(i => i.action === 'navigate').action_ranks, [2]);

  const shared = await run([share, { ...share, target: 'contact' }]);
  const projected = toAgent2(shared.output).semantic;
  assert.equal(projected.intent, null);
  assert.deepEqual(projected.next_tasks, []);
  assert.equal(projected.conditional_tasks[0].transition, 'resume');
  assert.equal(projected.conditional_tasks[0].via_action_rank, 1);
});

test('同一模型回复在原版受已核验习惯影响，直接版保留原始操作', async () => {
  const history = [1, 2, 3].map(day => {
    const { frame, actual, meta } = observation(day);
    return learnVerifiedMemory([frame], actual, meta);
  });
  const { frame } = observation(5);
  const call = async payload => {
    assert.doesNotMatch(JSON.stringify(payload), /local_user|verified_habit|receipt/);
    return { model: 'stub', proposal: { task: null, intents: [], actions: ['second'] } };
  };
  const original = await predictOriginal([frame], history, call);
  assert.equal(original.output.next_actions[0].target_id, 'k5');
  const direct = await predict([frame], history, call);
  assert.deepEqual(direct.output.next_actions.map(a => a.target_id), ['second']);
  assert.deepEqual(direct.output.memory_evidence, []);
});

test('非法去向仅回退应用排序，向 Agent 2 标明来源', async () => {
  const proposal = { ...task, intents: [route], actions: ['r1'], destination: { order: ['home', 'app_map', 'x'] } };
  const { output } = await predict(frames, [], async () => ({ model: 'stub', proposal }), input);
  assert.equal(output.next_actions[0].target_id, 'r1');
  assert.equal(toAgent2(output).meta.app_rank_source, 'fallback');
  assert.deepEqual(output.foreground_forecast.destinations, forecast(frames, input).foreground_forecast.destinations);
});

test('直接推理拒绝虚构控件，超时和取消保留本地快照', async () => {
  const invalid = async () => ({ model: 'stub', proposal: { ...task, intents: [], actions: ['missing'] } });
  const pending = () => new Promise(() => {});
  for (const [call, options, expected] of [
    [invalid, {}, 'malformed'],
    [pending, { timeoutMs: 20 }, 'timeout'],
    [pending, { signal: AbortSignal.abort() }, 'cancelled']
  ]) {
    const result = await predict(frames, [], call, options);
    assert.equal(result.error, expected);
    assert.deepEqual(result.output, forecast(frames));
  }
});
