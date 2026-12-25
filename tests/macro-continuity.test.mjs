import test from 'node:test';
import assert from 'node:assert/strict';
import { createPredictionSession, forecast, predict } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { respond, fail } from './fixtures/state.mjs';
import { macroExamples, reading, reader, report, travel, turn } from './fixtures/macro.mjs';

async function checkTurn(sessionState, { frames, reply }, failed = false) {
  const latest = frames.at(-1);
  const expected = reply.intents;
  const { output, error } = await predict(frames, [], failed ? fail : respond(structuredClone(reply)), { sessionState });
  assert.equal(error, failed ? 'unavailable' : null);
  const wire = JSON.parse(JSON.stringify(toAgent2(output)));
  const received = readAgent2(wire, latest, { enabled: true, nowMs: 1, deadlineMs: 2,
    observation_id: output.observation_id });
  assert.ok(received);
  assert.equal(output.scene.description, reply.scene_description);
  assert.equal(received.context.scene, reply.scene_description);
  assert.deepEqual(output.next_app, forecast(frames).next_app);
  const { intent } = output;
  assert.deepEqual(intent.candidates.map((row, i) =>
    i + 1 === intent.primary_rank ? intent.description : row.description), expected.map(r => r.description));
  assert.equal(intent.primary_rank, expected.length === 1 ? 1 : null);
  assert.deepEqual(received.intent, {
    status: ['insufficient','available','candidates'][expected.length], primary_rank: intent.primary_rank,
    candidates: expected.map(({ action, object_type }) => ({ action, object_type, support: 'inferred' }))
  });
  assert.equal(received.context.intent, expected.length ? intent.description : null);
  assert.deepEqual(received.context.candidates, expected.map(({ description }, i) => ({ rank: i + 1, description })));
  for (const [i, row] of intent.candidates.entries()) {
    assert.deepEqual(row.evidence, expected[i].evidence);
    assert.equal(row.origin, failed ? 'retained' : undefined);
  }
}

for (const { topic, turns } of macroExamples) {
  test(topic + '逐轮改述只交付当前目的，模型失败只沿用最近的有效判断', async () => {
    const session = createPredictionSession();
    for (const entry of turns) {
      await checkTurn(session, entry);
      assert.equal(session.inspect().hypotheses.filter(h => h.status === 'active').length, 1);
    }
    await checkTurn(session, turns.at(-1), true);
  });
}

test('同一轮有两个同类目的时保留歧义，下轮只给一项后失败也不恢复另一项', async () => {
  const session = createPredictionSession();
  const a = reading(null, '阅读列表 云南自驾攻略 项目汇报模板');
  const b = reading(a, '项目汇报模板 正文');
  const one = turn([a,b], reader, '用户正在阅读项目汇报模板。', [1,2], report);
  await checkTurn(session, turn([a], reader, '用户正在浏览阅读列表。', [1], travel, report));
  await checkTurn(session, one);
  await checkTurn(session, one, true);
});

test('同一应用和动作下改换阅读目标，无需重新输入即可结束上一轮判断', async () => {
  const session = createPredictionSession();
  const a = reading(null, '云南自驾攻略'), b = reading(a, '项目汇报材料');
  const next = turn([a,b], reader, '用户正在阅读项目汇报材料。', [2], report);
  await checkTurn(session, turn([a], reader, '用户正在阅读云南自驾攻略。', [1], travel));
  await checkTurn(session, next);
  await checkTurn(session, next, true);
});

test('新画面上明确交付空集时停止沿用，后续失败不能复活旧目标', async () => {
  const sessionState = createPredictionSession();
  const a = reading(null, '项目汇报提纲'), b = reading(a, '目录');
  await checkTurn(sessionState, turn([a], reader, '用户正在阅读项目汇报提纲。', [1], report));
  await checkTurn(sessionState, turn([a,b], reader, '用户正在查看目录。', [2]));
  const { output } = await predict([a,b], [], fail, { sessionState });
  assert.deepEqual(output.intent.candidates, []);
  assert.equal(toAgent2(output).context.intent, null);
});

test('当前轮描述核验失败后，同一观测的有效重试仍可更新完整判断', async () => {
  const sessionState = createPredictionSession();
  const { turns: [first, next] } = macroExamples[0];
  await checkTurn(sessionState, first);
  const failed = structuredClone(next.reply);
  failed.intents[0].description = '用户可能想前往「不存在的地点」。';
  const { output } = await predict(next.frames, [], respond(failed), { sessionState });
  assert.deepEqual(output.invalid_fields, ['intent.description']);
  assert.equal(output.intent.description, first.reply.intents[0].description);
  assert.equal(output.intent.candidates[0].origin, 'retained');
  await checkTurn(sessionState, next);
  await checkTurn(sessionState, next, true);
});
