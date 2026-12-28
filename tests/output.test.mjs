import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, coreText, forecast, predict, prepare } from '../demo/engine.mjs';
import { toAgent2 } from '../demo/agent2.mjs';
import { screen, proposal, goal, respond, fail } from './fixtures/state.mjs';
import { primaryCases } from './fixtures/cases.mjs';

const frames = primaryCases.find(c => c.id === 'group-share').frames;
const search = {
  task: 'place_lookup', stage: 'details', entity: 'e1', task_support: 'supported', evidence: [41, 42],
  scene_description: '用户正在查看高德地图中 A 餐厅东门店的详情。', actions: [],
  intents: [{ action: 'share', object_type: 'location', entity: 'e1', target: 'source',
    support: 'inferred', evidence: [40, 41, 42], description: '用户可能想把门店位置发回刚才的讨论群。' }]
};

function check(packet) {
  assert.equal(packet.schema_version, 3);
  assert.equal(packet.engine_version, 11);
  for (const head of [packet.scene, packet.intent]) {
    if (['available','candidates'].includes(head.status)) assert.ok(head.description.trim());
    else assert.equal(head.description, null);
  }
  assert.ok(packet.next_app.description.trim());
  assert.doesNotMatch(JSON.stringify(packet),
    /"(core|current_task|user_intents|next_actions|next_tasks|foreground_forecast|summary|events|memory_evidence|progress|success_event|next_behavior|task_context|basis|semantic_state|conditional_tasks|user_ref)":/);
  assert.deepEqual(JSON.parse(JSON.stringify(packet)), packet);
  toAgent2(packet);
}

test('预判、流式初答、同步组装和最终交付共用同一协议，意图与已执行结果分开', async () => {
  const early = forecast(frames);
  const final = assemble(prepare(frames), search);
  let seen = false;
  const result = await predict(frames, [], respond(search), { onForecast(value) {
    seen = true;
    assert.deepEqual(value, early);
    value.next_app.app_ids[0] = 'altered';
  }});
  assert.ok(seen);
  assert.deepEqual(result.output, final);
  for (const packet of [early, final]) check(packet);
  assert.equal(early.scene.status, 'pending');
  assert.equal(early.intent.status, 'pending');
  assert.equal(final.scene.description, search.scene_description);
  assert.equal(final.intent.description, search.intents[0].description);
  assert.equal(final.next_app.app_ids[0], 'app_chat');
  assert.match(final.next_app.description, /如果.*切换.*微信/);
  assert.deepEqual(final.next_app, early.next_app);
});

test('模型错误仍提供应用候选，应用名称与最后交付名次一致且不受提案伪造影响', async () => {
  const f = screen();
  const appProfiles = { x: { name: '文件管理' }, y: { name: '系统日历' }, z: { name: '地图' } };
  const options = { appProfiles, installedApps: ['x', 'shop', 'z', 'y'] };
  const error = await predict([f], [], fail, options);
  assert.equal(error.error, 'unavailable');
  const local = error.output;
  check(local);
  assert.equal(local.intent.status, 'failed');
  assert.equal(local.scene.status, 'failed');
  const p = proposal([1], [goal('browse', [1])], {
    next_app: { description: '伪造结果' }, destination: { order: ['shop', 'forged'] }
  });
  const { output } = await predict([f], [], respond(p), options);
  check(output);
  assert.deepEqual(output.next_app, local.next_app);
  const { app_ids, description } = output.next_app;
  assert.equal(app_ids.length, 3);
  assert.deepEqual(Array.from(description.matchAll(/「([^」]+)」/gu), m => m[1]),
    app_ids.map(id => appProfiles[id].name));
  assert.doesNotMatch(description, /伪造|forged|shop/);
});

test('仅有旧编码时不从实体或类别编写目的，未知前台不假定应用', () => {
  const plain = structuredClone(search);
  delete plain.scene_description;
  delete plain.intents[0].description;
  const packet = assemble(prepare(frames), plain);
  check(packet);
  assert.equal(coreText(packet).scene, null);
  assert.equal(coreText(packet).intent, null);
  assert.equal(packet.intent.candidates[0].target, 'source');
  assert.equal(toAgent2(packet).context.intent, null);
  const noApp = assemble(prepare([screen(null, { app: null })]), proposal([1], []));
  check(noApp);
  assert.equal(noApp.intent.primary_rank, null);
  assert.equal(noApp.next_app.status, 'unknown_foreground');
  assert.match(noApp.next_app.description, /无法预测/);
});

test('并列意图按接收方分别保留，不能伪造主答，也不能将已交付的 v3 结果回送为提案', async () => {
  const other = { ...search.intents[0], target: 'contact', description: '用户可能想把门店位置单独发给联系人。' };
  const out = assemble(prepare(frames), { ...search, intents: [...search.intents, other] });
  check(out);
  assert.equal(out.intent.primary_rank, null);
  assert.equal(out.intent.status, 'candidates');
  assert.equal(out.intent.description, [search.intents[0].description,other.description].join('\n'));
  const replay = await predict(frames, [], async () => ({ model: 'replay', output: out }));
  assert.equal(replay.error, 'malformed');
  assert.equal(replay.output.intent.status, 'failed');
  assert.deepEqual(replay.output.next_app, out.next_app);
});

test('v3 对外仅传需要的身份、候选依据与应用顺序，主答文字只出现一次', async () => {
  const { output, ...response } = await predict(frames, [], respond(search));
  assert.equal(Object.hasOwn(response, 'engine_version'), false);
  assert.deepEqual(Object.keys(output.observed).sort(), ['foreground_app_id', 'view']);
  assert.equal(output.intent.primary_rank, 1);
  assert.deepEqual(output.intent.candidates, [{
    action: 'share', object_type: 'location', target: 'source', support: 'inferred', evidence: [40, 41, 42]
  }]);
  assert.equal(JSON.stringify(output).split(output.intent.description).length, 2);
  assert.deepEqual(Object.keys(output.next_app).sort(), ['app_ids', 'candidate_count', 'description', 'status']);
  const single = assemble(prepare([screen()]), proposal([1], [goal('browse', [1])]));
  assert.deepEqual(single.intent.candidates, [
    { action: 'browse', object_type: 'product', support: 'inferred', evidence: [1] }
  ]);
  assert.deepEqual(toAgent2(single).context.candidates, []);
});
