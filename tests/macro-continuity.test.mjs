import test from 'node:test';
import assert from 'node:assert/strict';
import { createPredictionSession, forecast, predict } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { respond, fail } from './fixtures/state.mjs';
import { macroExamples, reading, reader, report, travel, turn } from './fixtures/macro.mjs';

async function checkTurn(sessionState, { frames, reply }, failed = false) {
  const latest = frames.at(-1);
  const expected = failed ? [] : reply.intents;
  const { output, error } = await predict(frames, [], failed ? fail : respond(structuredClone(reply)), { sessionState });
  assert.equal(error, failed ? 'unavailable' : null);
  const wire = JSON.parse(JSON.stringify(toAgent2(output)));
  const received = readAgent2(wire, latest, { enabled: true, nowMs: 1, deadlineMs: 2,
    observation_id: output.observation_id });
  assert.ok(received);
  assert.equal(output.scene.description, failed ? null : reply.scene_description);
  assert.equal(received.context.scene, output.scene.description);
  assert.equal(output.intent.description, expected.map(r => r.description).join('\n') || null);
  assert.equal(received.context.intent, output.intent.description);
  assert.deepEqual(received.context.candidates, expected.map(({ description }, i) => ({ rank: i + 1, description })));
  assert.deepEqual(output.next_app, forecast(frames).next_app);
  const { intent } = output;
  if (failed) {
    assert.equal(intent.status, 'failed');
    assert.equal(output.scene.status, 'failed');
    assert.ok(!JSON.stringify([output, received]).includes(reply.scene_description));
    return;
  }
  assert.deepEqual(intent.candidates.map((row, i) =>
    i + 1 === intent.primary_rank ? intent.description : row.description), expected.map(r => r.description));
  assert.equal(intent.primary_rank, expected.length === 1 ? 1 : null);
  assert.deepEqual(received.intent, {
    status: ['insufficient','available','candidates'][expected.length], primary_rank: intent.primary_rank,
    candidates: expected.map(({ action, object_type }) => ({ action, object_type, support: 'inferred' }))
  });
  assert.deepEqual(intent.candidates.map(row => row.evidence), expected.map(row => row.evidence));
}

for (const { topic, turns } of macroExamples) {
  test(topic + '逐轮改述只交付当前目的，模型失败后两项均为空', async () => {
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

test('新一轮仅提供场景时不回填旧意图，同一观测的后续模型原句仍可交付', async () => {
  const sessionState = createPredictionSession();
  const { turns: [first, next] } = macroExamples[0];
  await checkTurn(sessionState, first);
  const sceneOnly = { scene_description: next.reply.scene_description };
  const partial = await predict(next.frames, [], respond(sceneOnly), { sessionState });
  assert.equal(partial.error, null);
  assert.equal(partial.output.scene.description, sceneOnly.scene_description);
  assert.equal(partial.output.intent.description, null);
  assert.equal(toAgent2(partial.output).context.intent, null);
  const { output } = await predict(next.frames, [], respond(next.reply), { sessionState });
  assert.equal(output.intent.description, next.reply.intents[0].description);
  assert.equal(toAgent2(output).context.intent, output.intent.description);
  await checkTurn(sessionState, next, true);
});
