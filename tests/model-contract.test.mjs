import test from 'node:test';
import assert from 'node:assert/strict';
import { createPredictionSession, predict } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { systemPrompt } from '../demo/model.mjs';
import { expanded } from '../demo/vocabulary.mjs';
import { components } from '../demo/intents.mjs';
import { macroExamples } from './fixtures/macro.mjs';
import { screen } from './fixtures/state.mjs';

// Exercise the native adapter, including wire aliases, rather than a custom predictor.
function intercept(t, reply) {
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.pathname, '/chat/completions');
    const body = JSON.parse(init.body);
    assert.equal(body.response_format.type, 'json_object');
    assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);
    const [system, user] = body.messages.map(m => m.content);
    const data = JSON.parse(user);
    calls.push({ system, user, data });
    return Response.json({ model: 'offline', choices: [{ message: { content: JSON.stringify(reply(data)) } }] });
  });
  return calls;
}

function trip(ui, action) {
  const f = screen(null, { app: 'map', words: '西湖公园 票价 29 元', action,
    entities: { internal: { name: '西湖公园', type: 'location', object_ref: 'local-place' } },
    targets: { internalButton: { label: '路线', actions: ['tap'], operation: 'view_routes', entity_ref: 'internal' } } });
  f.current_view.page = '西湖公园路线';
  f.context.apps = { map: '出行地图' };
  if (!ui) delete f.ui;
  return f;
}

const query = '9:30 前到西湖公园，预算 70 元以内';
const route = {
  task: 'route_planning', stage: 'results', entity: 'e1', task_support: 'inferred', evidence: [1],
  scene_description: '用户正在出行地图查看前往西湖公园的路线。', actions: [], next: null,
  intents: [{ action: 'navigate', object_type: 'location', entity: 'e1', target: null, support: 'inferred',
    description: '用户可能想找 9:30 前到西湖公园、预算 70 元以内的路线。', evidence: [1], actions: [] }]
};

test('两条原生调用共用语义约定，原文与当前屏分离，模型的完整目标传到 v3', async t => {
  const calls = intercept(t, () => route);
  for (const ui of [true, false]) {
    const frame = trip(ui, { type: 'edit', region: query, label: '输入「' + query + '」' });
    const { output, error } = await predict([frame]);
    assert.equal(error, null);
    const { system, data, user } = calls.at(-1);
    assert.equal(system, systemPrompt(undefined, undefined, ui));
    assert.equal(data.observation_version === 1, ui);
    assert.equal(data.trajectory[0].event.input, query);
    assert.equal(user.split(query).length, 2);
    assert.equal(data.context.apps.map, '出行地图');
    assert.equal(data.controls.K1.entity_ref, 'e1');
    assert.doesNotMatch(user, /internal|local-place|user_ref|白色跑鞋|聚餐|项目周报/);
    assert.match(system, /Agent 1.*Agent 2/);
    assert.match(system, /event.input.*event.source_text.*各自 evidence/);
    assert.match(system, /task_support 只评价当前活动.*inferred.*other 只表示没有合适的编码/);
    assert.match(system, /缺少参数或结果.*不补未知条件/);
    assert.match(system, /最少充分依据/);
    assert.equal(system.includes('local_activity.intent_sources'), ui);
    if (ui) {
      assert.match(system, /local_activity.evidence.*current_view.seq.*非空 conflicts.*列表之外/);
      assert.match(system, /不能只改帧号沿用原句/);
    }
    assert.match(system, /换一种操作路径.*目标是否仍然成立/);
    assert.match(system, /scene_detail.*detail.*evidence/);
    assert.match(system, /独立成立.*中文/);
    assert.match(system, /能看清活动就保留场景.*目的暂时不明/);
    assert.match(system, /两个字段只放核心.*每句只说一件事/);
    assert.match(system, /数值和默认设置不写进核心.*禁止在核心重复/);
    assert.match(system, /此刻.*跨步骤、跨应用.*整体任务目标/);
    assert.match(system, /每次.*完整候选集.*不同结果.*新证据/);
    assert.equal(output.schema_version, 3);
    assert.equal(output.scene.description, route.scene_description);
    assert.equal(output.intent.description, route.intents[0].description);
    assert.deepEqual(output.intent.candidates[0].evidence, [1]);
  }
  assert.equal(calls.length, 2);
});

test('提示示例按提案协议区分当前场景、跨应用目标及独立的第二个目标', () => {
  const prompt = systemPrompt();
  const proposals = prompt.split('\n').filter(s => s.startsWith('{"task":')).map(s => JSON.parse(s));
  for (const p of proposals) {
    assert.ok(p.task === null || expanded.tasks.has(p.task));
    assert.ok(p.stage === null || expanded.stages.has(p.stage));
    assert.ok(p.intents.every(i => components(i) && i.description && i.evidence.some(seq => p.evidence.includes(seq))));
  }
  const meal = proposals.find(p => p.task === 'place_lookup');
  assert.match(meal.scene_description, /餐厅.*详情/);
  assert.deepEqual(meal.evidence, [3]);
  assert.equal(meal.intents.length, 1);
  assert.match(meal.intents[0].description, /聚餐.*地点/);
  assert.deepEqual(meal.intents[0].evidence, [1, 3]);
  const report = proposals.find(p => p.task === 'record_edit');
  assert.match(report.intents[0].description, /准备项目汇报/);
  assert.equal(report.intents[1].action, 'share');
  assert.match(prompt, /具体问题、对象和比较方向/);
  const material = proposals.find(p => p.task === 'content_browse');
  assert.equal(material.scene_detail, null);
  assert.deepEqual(material.intents[0].detail, { text: '可商用', evidence: [8] });
  assert.ok(material.intents[0].evidence.includes(8));
  assert.doesNotMatch(material.scene_description + material.intents[0].description, /可商用|下载次数|文件大小/);
  assert.match(prompt, /局部读数.*不拼接相邻字段/);
});

test('明确请求的原文和证据号送达独立读取器，读取器不接收意图提案', async t => {
  const calls = intercept(t, data => data.events ? { directives: [{
    seq: 1, entity: 'e1', quote: query, action: 'navigate', object_type: 'location', state: 'affirm'
  }] } : { ...route, intents: [{ ...route.intents[0], support: 'supported' }] });
  for (const ui of [true, false]) {
    const frame = trip(ui, { type: 'instruction', region: query, object_ref: 'local-place' });
    const { output } = await predict([frame]);
    const pair = calls.splice(0);
    assert.equal(pair.length, 2);
    const main = pair.find(c => c.data.trajectory), reader = pair.find(c => c.data.events);
    assert.equal(main.data.trajectory[0].event.source_text, query);
    assert.equal(main.user.split(query).length, 2);
    assert.deepEqual(Object.keys(reader.data).sort(), ['events', 'objects']);
    assert.deepEqual(reader.data.events, [{ seq: 1, text: query, source: false, objects: ['e1'] }]);
    assert.match(reader.system, /directives/);
    assert.doesNotMatch(reader.system + reader.user, /scene_description|local-place|internal/);
    assert.equal(output.intent.candidates[0].support, 'supported');
  }
});

test('路线偏好来自独立核实的原文，错报的路程不会影响目标，明确撤回后不再传递', async t => {
  const region = '途经西湖公园', description = '用户想规划游览路线。';
  const detail = { text: region, evidence: [1] };
  let state = 'affirm';
  const calls = intercept(t, data => data.events ? { directives: [{
    seq: 1, entity: 'e1', quote: region, action: 'navigate', object_type: 'location', state
  }] } : { ...route, scene_detail: { text: '总长25公里', evidence: [1] },
    intents: [{ ...route.intents[0], description, support: 'supported', detail }] });
  const frame = trip(true, { type: 'instruction', region, object_ref: 'local-place' });
  for (state of ['affirm', 'withdraw']) {
    if (state === 'withdraw') frame.action.region = '取消' + region;
    const { output, error } = await predict([frame]);
    assert.equal(error, null);
    const { context } = readAgent2(JSON.parse(JSON.stringify(toAgent2(output))), frame,
      { enabled: true, nowMs: 1, deadlineMs: 2, observation_id: output.observation_id });
    if (state === 'affirm') {
      assert.deepEqual(output.invalid_fields, ['scene.detail']);
      assert.equal(context.scene, route.scene_description);
      assert.equal(context.intent, description + '（' + region + '）');
    } else {
      assert.equal(context.intent, null);
      assert.deepEqual(output.intent.candidates, []);
    }
    assert.doesNotMatch(JSON.stringify(output), /25公里/);
  }
  assert.equal(calls.length, 4);
});

test('两种输入均不从操作摘要、增强观测或独立读取器泄露敏感和后台原文', async t => {
  const calls = intercept(t, () => ({ task: null, intents: [], actions: [] }));
  for (const ui of [false, true]) for (const type of ['edit', 'instruction']) {
    for (const extra of [{ app_id: 'background' }, { label: '验证码' }, { sensitive: true }]) {
      const frame = trip(ui, { type, region: 'DO_NOT_EXPORT', ...extra });
      await predict([frame], [], undefined, { semanticMode: 'enhanced' });
      assert.equal(calls.length, 1);
      const { user, data } = calls.pop();
      assert.doesNotMatch(user, /DO_NOT_EXPORT/);
      assert.equal(data.trajectory[0].event.kind, type);
    }
  }
  const frame = trip(false, { type: 'edit', region: query });
  await predict([frame], [], undefined, { semanticMode: 'enhanced' });
  assert.equal(calls[0].user.split(query).length, 2);
});

test('仅在请求确有应用候选时附加对应路由协议，结构化输入继续使用本地排序', async t => {
  const calls = intercept(t, data => ({
    ...route, ...(data.app_choices && { destination: { order: data.app_choices.map(c => c.id) } })
  }));
  for (const [ui, mode] of [[false, 'dependency'], [false, 'llm_final'], [true, 'llm_final']]) {
    const { output, error } = await predict([trip(ui, { type: 'edit', region: query })], [], undefined, {
      installedApps: ['map', 'bus', 'bike'], semanticFusion: mode
    });
    assert.equal(error, null);
    const { data, system } = calls.pop();
    assert.equal(data.destination_mode, ui ? undefined : mode);
    assert.equal(system.includes('destination'), !ui);
    assert.equal(system.includes('evidence_seq'), mode === 'dependency');
    assert.equal(system.includes('path_departures'), !ui && mode === 'llm_final');
    assert.deepEqual(output.next_app.app_ids.toSorted(), ['bike', 'bus']);
  }
});

test('群聊转到地图后，原生请求携带可用的聚餐来源和当前画面，前轮文案不会充当证据', async t => {
  const { turns } = macroExamples[0];
  const sessionState = createPredictionSession();
  const calls = intercept(t, data => turns.find(t => t.frames.length === data.trajectory.length).reply);
  for (const { frames, reply } of turns) {
    const { output, error } = await predict(frames, [], undefined, { sessionState });
    assert.equal(error, null);
    const { data, user } = calls.at(-1);
    assert.equal(data.trajectory[0].foreground, 'chat');
    assert.equal(data.trajectory.at(-1).foreground, 'map');
    assert.match(user, /大家周末聚餐/);
    assert.deepEqual(data.local_activity.evidence, frames.slice(1).map(f => f.seq));
    assert.deepEqual(data.local_activity.intent_sources, [1]);
    assert.ok(data.progress.suspended.includes(1));
    for (const item of turns) assert.ok(!user.includes(item.reply.intents[0].description));
    assert.equal(output.intent.primary_rank, 1);
    assert.equal(output.intent.description, reply.intents[0].description);
    assert.deepEqual(output.next_app.app_ids, ['chat']);
  }
  assert.equal(calls.length, turns.length);
});


test('原生提案只开放可引证的本地帧和仍有效的意图来源', async t => {
  const calls = intercept(t, () => ({ task: null, stage: null, task_support: 'insufficient',
    evidence: [], intents: [], actions: [] }));
  const source = action => screen(null, { app: 'notes', tag: 'plan', action });
  const passive = source(), active = source({ type: 'tap' });
  const next = (last, options) => screen(last, { app: 'reader', tag: 'plan',
    action: { type: 'switch_app' }, ...options });
  const closed = screen(active, { app: 'notes', tag: 'plan', action: { type: 'cancel' } });
  for (const [frames, local, sources] of [
    [[passive, next(passive)], [2], []],
    [[active, next(active)], [2], [1]], // same task, no suspended task
    [[active, next(active, { seq: 3 })], [3], []],
    [[active, closed, next(closed)], [3], []],
    [[active, next(active, { kind: 'shifted' })], null, []]
  ]) {
    await predict(frames);
    const { data } = calls.shift();
    assert.deepEqual(data.progress.suspended, []);
    if (local) {
      assert.deepEqual(data.local_activity.evidence, local);
      assert.deepEqual(data.local_activity.intent_sources, sources);
    } else assert.equal(data.local_activity, null);
  }
});

test('裁剪重复屏也要同步收窄引证，保留真实操作，不能靠缺失帧支持目标', async t => {
  const a = screen(null, { words: 'x'.repeat(48000) });
  const b = screen(a, { words: 'x'.repeat(48000) });
  const c = screen(b, { action: { type: 'edit', region: '查询' } });
  const d = screen(c);
  const calls = intercept(t, () => ({ task: 'other', stage: 'other', evidence: [4], task_support: 'inferred',
    scene_description: '用户正在浏览商品。', actions: [],
    intents: [{ action: 'browse', object_type: 'product', description: '用户可能想挑选商品。',
      evidence: [2, 4], support: 'inferred' }] }));
  const { output } = await predict([a, b, c, d]);
  const { data } = calls[0];
  assert.deepEqual(data.omitted_history_views, [1, 2]);
  assert.deepEqual(data.local_activity.evidence, [3, 4]);
  assert.equal(output.scene.status, 'available');
  assert.equal(output.intent.status, 'failed');
});


test('历史页省略时只剩可核实的操作，等待帧不能代替隐藏页面', async t => {
  const first = screen(null, { app: 'notes', tag: 'a', action: { type: 'edit', region: '项目' },
    words: 'x'.repeat(48000) });
  const wait = screen(first, { app: 'notes', tag: 'a', words: 'y'.repeat(48000) });
  wait.ui.wait = true;
  const last = screen(wait, { app: 'notes', tag: 'a' });
  const calls = intercept(t, () => ({ task: null, intents: [], actions: [] }));
  await predict([first, wait, last]);
  const { data } = calls[0];
  assert.deepEqual(data.omitted_history_views, [1, 2]);
  assert.deepEqual(data.local_activity.evidence, [1, 3]);
  assert.equal(data.trajectory[0].event.input, '项目');
});
