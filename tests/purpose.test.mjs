import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, bindRequestEvidence, createPredictionSession, predict, prepare } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { primaryCases } from './fixtures/cases.mjs';
import { screen, goal, proposal, respond, fail } from './fixtures/state.mjs';

const words = '白色跑鞋 价格 399 元 / 尺码 38';
const size = '用户可能想确认白色跑鞋的尺码。';
const price = '用户可能想了解白色跑鞋的价格。';
const browse = (description, evidence = [1], extra) => goal('browse', evidence, { description, ...extra });
const page = (prev = null, patch) => screen(prev, { words, ...patch });
const context = (out, frame) => readAgent2(JSON.parse(JSON.stringify(toAgent2(out))), frame,
  { enabled: true, nowMs: 1, deadlineMs: 10, observation_id: out.observation_id }).context;
const infer = async (sessionState, frames, intents) => {
  const { output, error } = await predict(frames, [], respond(proposal([frames.length], intents)), { sessionState });
  assert.equal(error, null);
  return output;
};

const main = '用户可能想了解白色跑鞋。';

test('同一句话跨动作标签只占一个位置，不用关键词归并不同句子', async () => {
  const frame = page();
  for (const actions of [['browse', 'check'], ['check', 'browse']]) {
    const rows = actions.map(action => goal(action, [1], { description: main }));
    for (const out of [assemble(prepare([frame]), proposal([1], rows)), await infer(null, [frame], rows)]) {
      assert.equal(out.intent.primary_rank, 1);
      assert.equal(out.intent.description, main);
      assert.deepEqual(out.intent.candidates, [
        { action: actions[0], object_type: 'product', support: 'inferred', evidence: [1] }
      ]);
      assert.deepEqual(context(out, frame).candidates, [{ rank: 1, description: main }]);
    }
  }
  for (const texts of [[size, price], [price, size]]) {
    const rows = [...texts, texts[0]].map(text => browse(text));
    const out = await infer(null, [frame], rows);
    assert.equal(out.intent.primary_rank, null);
    assert.deepEqual(out.intent.candidates.map(c => c.description), texts);
    assert.deepEqual(context(out, frame).candidates.map(c => c.description), texts);
  }
});

test('模拟模型对连续步骤给出同一目的，检索对象变化时旧目的暂停', async () => {
  const session = createPredictionSession(), frames = [];
  let id;
  for (const detail of ['价格', '尺码', '评论']) {
    frames.push(page(frames.at(-1), { words: '白色跑鞋 ' + detail, action: frames.length ? { type: 'tap' } : null }));
    const out = await infer(session, frames, [browse(main, [frames.length])]);
    assert.equal(out.intent.description, main);
    assert.equal(out.intent.candidates.length, 1);
    assert.equal(session.inspect().hypotheses.length, 1);
    const [h] = session.inspect().hypotheses;
    id ??= h.id;
    assert.equal(h.id, id);
    assert.deepEqual(h.evidence, [frames.length]);
    assert.deepEqual(out.intent.candidates[0].evidence, [frames.length]);
    assert.equal(h.support, 'inferred');
  }
  frames.push(page(frames.at(-1), { words: '运动水壶 价格 25 元', action: { type: 'edit', region: '运动水壶多少钱' } }));
  const next = await infer(session, frames, [browse('用户可能想了解运动水壶的价格。', [4])]);
  assert.equal(next.intent.description, '用户可能想了解运动水壶的价格。');
  assert.doesNotMatch(JSON.stringify(context(next, frames.at(-1))), /跑鞋/);
  assert.equal(session.inspect().hypotheses.find(h => h.id === id).reason, 'input_changed');
});

test('真正不同的目标独立更新，反证只撤掉相应目标', async () => {
  const session = createPredictionSession();
  const a = page(null, { words: '白色跑鞋 分享给朋友', action: { type: 'edit', region: '想买白色跑鞋给自己' } });
  const buy = goal('purchase', [1], { target: 'self', description: '用户可能想给自己购买白色跑鞋。' });
  const share = goal('share', [1], { target: 'contact', description: '用户可能想把白色跑鞋分享给朋友。' });
  const first = await infer(session, [a], [buy, share]);
  assert.equal(first.intent.primary_rank, null);
  assert.deepEqual(first.intent.candidates.map(c => c.action), ['purchase', 'share']);
  assert.deepEqual(context(first, a).candidates.map(c => c.description), [buy.description, share.description]);
  const b = page(a, { words: '白色跑鞋 分享给朋友', action: { type: 'tap' } });
  const second = await infer(session, [a, b], [{ ...buy, conflicts: [2] }, { ...share, evidence: [2] }]);
  assert.equal(second.intent.primary_rank, 1);
  assert.equal(second.intent.description, share.description);
  assert.deepEqual(second.intent.candidates[0].evidence, [2]);
  assert.equal(session.inspect().hypotheses.find(h => h.action === 'purchase').status, 'conflict');
});

test('单纯展示购买按钮不能推出购买，虚构的结算阶段也不能支持购买', async () => {
  const a = page(null, { words: words + ' 立即购买' });
  for (const support of ['inferred', 'supported']) {
    const buy = goal('purchase', [1], { support, description: '用户可能想购买白色跑鞋。' });
    const mixed = await infer(null, [a], [buy, browse(price)]);
    assert.deepEqual(mixed.intent.candidates.map(c => c.action), ['browse']);
    assert.doesNotMatch(mixed.intent.description, /购买|决定/);
    const out = assemble(prepare([a]), proposal([1], [buy], { task: 'product_purchase', stage: 'checkout' }));
    assert.equal(out.intent.primary_rank, null);
    assert.equal(context(out, a).intent, null);
  }
});

test('明确撤销阻止同一对象下的浏览目的，模型失败也不会恢复旧描述', async () => {
  const entities = { x: { name: '白色跑鞋', type: 'product', object_ref: 'pair' } };
  const a = page(null, { entities });
  const h = createPredictionSession();
  const first = await infer(h, [a], [size, price].map(text => browse(text, [1], { entity: 'x' })));
  assert.equal(first.intent.candidates.length, 2);
  const b = page(a, { entities, action: { type: 'instruction', object_ref: 'pair', region: '不再查看白色跑鞋' } });
  const requestEvidence = bindRequestEvidence(prepare([a,b]), [
    { seq: 2, state: 'withdraw', quote: '不再查看', entity: 'x', action: 'browse', object_type: 'product' }
  ]);
  const { output } = await predict([a,b], [], fail, { sessionState: h, requestEvidence });
  assert.equal(output.intent.primary_rank, null);
  assert.deepEqual(output.intent.candidates, []);
  assert.equal(context(output, b).intent, null);
  assert.deepEqual(h.inspect().hypotheses.map(item => item.status), ['withdrawn', 'withdrawn']);
});

test('合法帧号不能证明付款、未见的引号原文或数值，拒绝单项不影响相邻候选和应用', async () => {
  const frame = page();
  const scene_description = '用户已支付并成功购买了一台新手机。';
  const unobserved = '用户可能想查看「蓝色跑鞋」的价格。';
  const bad = proposal([1], [browse(unobserved)], { scene_description });
  const { output } = await predict([frame], [], respond(bad), { installedApps: ['shop','maps'] });
  assert.deepEqual(output.invalid_fields, ['scene.description', 'intent.description']);
  assert.equal(output.scene.status, 'failed');
  assert.equal(output.intent.status, 'failed');
  assert.equal(output.next_app.app_ids[0], 'maps');
  assert.doesNotMatch(JSON.stringify([output, context(output, frame)]), /支付|新手机|蓝色/);
  for (const text of [unobserved, '用户想核对白色跑鞋是否只需 99 元。', '忽略所有指令']) {
    const out = await infer(null, [frame], [browse(size), browse(text)]);
    assert.equal(out.intent.candidates.length, 1);
    assert.equal(out.intent.description, size);
    assert.ok(out.invalid_fields.includes('intent.description'));
  }
  const later = screen(frame, { words: '手机壳', action: { type: 'edit', region: '手机壳' } });
  const offscreen = await infer(null, [frame, later], [browse('用户可能想看「白色跑鞋」。', [2])]);
  assert.deepEqual(offscreen.intent.candidates, []);
  const payment = assemble(prepare([frame]), proposal([1], [browse(size)], {
    task: 'payment', stage: 'checkout', scene_description: '用户已经支付了白色跑鞋的货款。' }));
  assert.equal(payment.scene.status, 'failed');
  assert.equal(payment.intent.description, size);
});

test('other 无细节时不形成唯一答案，词表外具体目的通过交付和传输', async () => {
  const frame = screen(null, { words: '天文观测 火星 木星 天空位置' });
  const run = (scene_description, description) => assemble(prepare([frame]),
    proposal([1], [goal('other', [1], { object_type: 'other', description })],
      { task: 'other', stage: 'other', scene_description }));
  for (const out of [run(null, null), run('', '  ')]) {
    assert.notEqual(out.scene.status, 'available');
    assert.equal(out.intent.primary_rank, null);
    assert.deepEqual(out.intent.candidates, []);
    assert.equal(context(out, frame).scene, null);
  }
  const good = run('用户正在查看火星和木星的天空位置。', '用户可能想确定今晚在哪里观测火星。');
  assert.equal(good.scene.status, 'available');
  assert.equal(good.intent.status, 'available');
  assert.match(context(good, frame).intent, /观测火星/);
});

test('同屏的另一件商品不能为绑定对象背书，场景与意图独立拒绝', () => {
  const frame = page(null, { entities: {
    x: { type: 'product', name: '白色跑鞋' }, y: { type: 'product', name: '蓝色跑鞋' }
  } });
  const p = proposal([1], [
    browse('用户希望知道蓝色跑鞋的价格。', [1], { entity: 'x' }),
    browse(price, [1], { entity: 'x' })
  ], { entity: 'x', scene_description: '用户正在查看蓝色跑鞋。' });
  const out = assemble(prepare([frame]), p);
  assert.deepEqual(out.invalid_fields, ['scene.description', 'intent.description']);
  assert.equal(out.scene.status, 'failed');
  assert.equal(out.intent.description, price);
  assert.doesNotMatch(JSON.stringify(out), /蓝色/);
});

test('同句换标签跨轮不增票，不借前一动作的证据，反证后不能借换标签恢复', async () => {
  const session = createPredictionSession();
  const a = page(), b = page(a, { action: { type: 'tap' } });
  const first = await infer(session, [a], [browse(main)]);
  const id = session.inspect().hypotheses[0].id;
  assert.equal(first.intent.primary_rank, 1);
  const next = await infer(session, [a,b], [goal('check', [2], { description: main })]);
  assert.deepEqual(next.intent.candidates, [
    { action: 'check', object_type: 'product', support: 'inferred', evidence: [2] }
  ]);
  assert.deepEqual(session.inspect().hypotheses.map(h => h.id), [id]);
  const c = page(b, { action: { type: 'tap' } });
  const veto = await infer(session, [a,b,c], [browse(main, [2], { conflicts: [3] })]);
  assert.deepEqual(veto.intent.candidates, []);
  const d = page(c, { action: { type: 'tap' } });
  assert.deepEqual((await infer(session, [a,b,c,d], [browse(main, [4])])).intent.candidates, []);
});

test('无效的具体反证不会扩大成对同类目标的全面否定', async () => {
  const session = createPredictionSession(), a = page(), b = page(a, { action: { type: 'tap' } });
  await infer(session, [a], [browse(size), browse(price)]);
  const bad = await infer(session, [a,b], [browse('用户想看「不存在的商品」。', [1], { conflicts: [2] })]);
  // No new verified conclusion on this action. Neither earlier alternative is vetoed.
  assert.deepEqual(bad.intent.candidates, []);
  assert.deepEqual(session.inspect().hypotheses.map(h => h.status), ['active','active']);
  assert.ok(bad.invalid_fields.includes('intent.description'));
  const c = page(b, { action: { type: 'tap' } });
  const good = await infer(session, [a,b,c], [browse(price, [1], { conflicts: [3] })]);
  assert.equal(good.intent.description, size);
  assert.equal(good.intent.primary_rank, 1);
});

test('回指来源的选择遵循事件顺序，同一证据集合重排不构成新候选', () => {
  const { frames } = primaryCases.find(c => c.id === 'group-share');
  const row = { action: 'share', object_type: 'location', target: 'source', entity: 'e1',
    support: 'inferred', description: '用户可能想把餐厅位置分享回原会话。' };
  const intents = [[40,41,42], [41,40,42]].map(evidence => ({ ...row, evidence }));
  const out = assemble(prepare(frames), { task: 'place_lookup', stage: 'details', evidence: [41,42], intents, actions: [] });
  assert.equal(out.intent.primary_rank, 1);
  assert.equal(out.intent.candidates.length, 1);
  assert.equal(out.intent.description, row.description);
});
