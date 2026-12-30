import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble, bindRequestEvidence, createPredictionSession, predict, prepare } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { assemble as inspectPlan } from '../demo/runtime/finalize.mjs';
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

test('两个不同目的维持原序，模型反证只改变对应假设的内部状态', async () => {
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
  assert.equal(second.intent.primary_rank, null);
  assert.equal(second.intent.description, [buy.description, share.description].join('\n'));
  assert.deepEqual(context(second, b).candidates.map(c => c.description), [buy.description, share.description]);
  assert.deepEqual(second.intent.candidates[1].evidence, [2]);
  assert.equal(session.inspect().hypotheses.find(h => h.action === 'purchase').status, 'conflict');
});

test('模型声明支持度不会决定主答，未核实的目的仍是只读推测', async () => {
  const session = createPredictionSession();
  const frame = page(null, { words: '收藏清单 白色跑鞋 399 元', action: { type: 'edit', region: '跑鞋' } });
  const save = goal('save', [1], { support: 'supported', description: '用户可能想收藏这款跑鞋。' });
  const out = await infer(session, [frame], [save, browse(price)]);
  assert.equal(out.intent.primary_rank, null);
  assert.equal(session.inspect().hypotheses.find(h => h.action === 'save').support, 'inferred');
  const received = context(out, frame);
  assert.equal(received.intent, save.description + '\n' + price);
  assert.equal(received.trust, 'untrusted');
  assert.ok(Object.isFrozen(received.candidates[0]));
});

function withdrawn() {
  const entities = { x: { name: '白色跑鞋', type: 'product', object_ref: 'pair' } };
  const a = page(null, { entities });
  const b = page(a, { entities, action: { type: 'instruction', object_ref: 'pair', region: '不再查看白色跑鞋' } });
  const requestEvidence = bindRequestEvidence(prepare([a, b]), [
    { seq: 2, state: 'withdraw', quote: '不再查看', entity: 'x', action: 'browse', object_type: 'product' }
  ]);
  return { a, b, requestEvidence };
}

test('明确撤销阻止同一对象下的浏览目的，模型失败也不会恢复旧描述', async () => {
  const { a, b, requestEvidence } = withdrawn();
  const h = createPredictionSession();
  const first = await infer(h, [a], [size, price].map(text => browse(text, [1], { entity: 'x' })));
  assert.equal(first.intent.candidates.length, 2);
  const { output } = await predict([a, b], [], fail, { sessionState: h, requestEvidence });
  assert.equal(output.intent.primary_rank, null);
  assert.deepEqual(output.intent.candidates, []);
  assert.equal(context(output, b).intent, null);
  assert.deepEqual(h.inspect().hypotheses.map(item => item.status), ['withdrawn', 'withdrawn']);
});

test('独立撤销约束本轮输出，模型更换标签或丢掉结构都不能恢复旧目标', async () => {
  const { a, b, requestEvidence } = withdrawn();
  const scene_description = '用户正在查看商品页。';
  for (const row of [browse(main, [2], { entity: 'x' }), goal('check', [2], { description: main }), { description: main }]) {
    const { output } = await predict([a, b], [], respond(proposal([2], [row], { scene_description })), { requestEvidence });
    assert.equal(context(output, b).scene, scene_description);
    assert.equal(output.intent.description, null);
    assert.equal(context(output, b).intent, null);
  }
});

test('畸形候选、隐私字段和空答互不牵连，有效正文按首次出现顺序去重', async () => {
  const frame = page();
  const rows = [null, '  ' + size + '  ', { description: price, rank: -3 }, browse(size),
    { description: [] }, { description: '  ' }, browse('联系方式为 user@example.invalid。')];
  const answer = proposal([1], rows, { scene_description: '  用户正在查看白色跑鞋。  ' });
  const { output, error } = await predict([frame], [], respond(answer), { installedApps: ['shop', 'maps'] });
  assert.equal(error, null);
  assert.equal(output.scene.description, '用户正在查看白色跑鞋。');
  assert.equal(output.intent.status, 'candidates');
  assert.equal(output.intent.description, size + '\n' + price);
  assert.deepEqual(context(output, frame).candidates, [{ rank: 1, description: size }, { rank: 2, description: price }]);
  assert.equal(output.next_app.app_ids[0], 'maps');
  assert.doesNotMatch(JSON.stringify([output, toAgent2(output)]), /example\.invalid/);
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

test('对象错绑只切断操作关联，不能改写正文或经 Agent2 传递动作', () => {
  const frame = page(null, {
    words: '白色跑鞋 399 元 蓝色跑鞋 499 元',
    entities: { x: { type: 'product', name: '白色跑鞋' }, y: { type: 'product', name: '蓝色跑鞋' } },
    targets: { detail: { label: '白色跑鞋详情', actions: ['tap'], entity_ref: 'x', operation: 'browse' } }
  });
  const ctx = prepare([frame]);
  const actions = [ctx.options.find(c => c.target_id === 'detail').key];
  for (const entity of ['x', 'y']) {
    const p = proposal([1], [browse(price, [1], { entity, actions })], { actions });
    const plan = inspectPlan(ctx, p);
    assert.deepEqual(plan.next_actions.map(a => a.target_id), entity === 'x' ? ['detail'] : []);
    const out = assemble(ctx, p);
    assert.equal(out.intent.description, price);
    const envelope = toAgent2(out);
    assert.equal(context(out, frame).intent, price);
    assert.doesNotMatch(JSON.stringify(envelope), /target_id|next_actions|next_tasks/);
  }
});

test('同句换标签跨轮不增票，不借前一动作的证据，模型反证不否决本轮正文', async () => {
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
  assert.equal(veto.intent.description, main);
  assert.equal(context(veto, c).intent, main);
  assert.equal(session.inspect().hypotheses.find(h => h.id === id).status, 'conflict');
});

test('真实取消使旧假设撤回，允许场景独立交付，重试失败不带回旧句', async () => {
  const session = createPredictionSession(), a = page(), b = page(a, { action: { type: 'cancel' } });
  await infer(session, [a], [browse(size), browse(price)]);
  const scene_description = '用户已取消当前操作。';
  const answer = proposal([2], [browse(main, [2])], { scene_description });
  const { output } = await predict([a, b], [], respond(answer), { sessionState: session });
  assert.equal(context(output, b).scene, scene_description);
  assert.equal(context(output, b).intent, null);
  assert.deepEqual(session.inspect().hypotheses.map(h => h.status), ['withdrawn', 'withdrawn']);
  const retry = await predict([a, b], [], fail, { sessionState: session });
  assert.equal(context(retry.output, b).intent, null);
  assert.equal(context(retry.output, b).scene, null);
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
