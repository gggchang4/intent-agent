// Reproducible public contract example. Inference is simulated, app ranking is local.
import assert from 'node:assert/strict';
import { coreText, createPredictionSession, predict } from '../demo/engine.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { screen, proposal, goal } from '../tests/fixtures/state.mjs';
import { macroExamples } from '../tests/fixtures/macro.mjs';
import { primaryCases } from '../tests/fixtures/cases.mjs';

async function run({ frames, reply }, sessionState) {
  let hypothesis;
  const adapter = async input => {
    hypothesis = input.previous_goal ?? null;
    return { model: 'offline-example', proposal: structuredClone(reply) };
  };
  const deadlineMs = performance.now() + 3000;
  const { output, error } = await predict(frames, [], adapter, { sessionState, timeoutMs: 3000 });
  assert.equal(error, null);
  assert.equal(output.intent.candidates[0].support, 'inferred');
  assert.equal(output.intent.candidates.length, 1);
  assert.equal(output.scene.description, reply.scene_description);
  assert.equal(output.intent.description, reply.intents[0].description);
  // JSON does not preserve object immutability. Check the current frame at use.
  const envelope = JSON.parse(JSON.stringify(toAgent2(output)));
  const received = readAgent2(envelope, frames.at(-1), { enabled: true, nowMs: performance.now(), deadlineMs });
  assert.equal(received.intent.primary_rank, 1);
  assert.equal(received.context.trust, 'untrusted');
  assert.equal(received.context.scene, output.scene.description);
  assert.equal(received.context.intent, output.intent.description);
  assert.equal(received.context.next_app, output.next_app.status === 'available' ? output.next_app.description : null);
  assert.ok(Object.isFrozen(received.context));
  const core = coreText(output);
  for (const key of Object.keys(core)) assert.equal(core[key], received.context[key]);
  return { source: 'simulated', hypothesis, raw_proposal: reply, output, core, received };
}

const trace = process.argv.includes('--trace');
if (process.argv.includes('--macro')) {
  const cases = [];
  for (const { topic, turns } of macroExamples) {
    const session = createPredictionSession();
    const results = [];
    for (const entry of turns) {
      const result = await run(entry, session);
      results.push(trace ? result : { seq: result.output.through_seq, ...result.core });
    }
    cases.push({ topic, results });
  }
  console.log(JSON.stringify({ source: 'simulated', cases }, null, 2));
} else {
  const query = process.argv.includes('--query');
  const shoes = query || process.argv.includes('--browse');
  const chat = screen(null, { app: 'chat', words: '跑鞋' });
  const search = screen(chat, { app: 'shop', words: '搜索框', action: { type: 'switch_app', region: 'shop' } });
  const frames = shoes ? [chat, search, screen(search, {
    app: 'shop', words: '白色跑鞋 价格 399 元 / 尺码 38',
    action: query ? { type: 'edit', region: '400 元以内、38 码的跑鞋' } : { type: 'tap' }
  })] : primaryCases.find(c => c.id === 'group-share').frames;

  // The two simulated proposals already contain their complete conclusions.
  const reply = shoes ? proposal([3], [goal('browse', [3], {
      description: query ? '用户可能想找 400 元以内、38 码的跑鞋。' : '用户可能想了解白色跑鞋。'
    })], { scene_description: '用户正在查看白色跑鞋的商品详情。' }) : {
      task: 'place_lookup', stage: 'details', entity: 'e1', task_support: 'supported',
      evidence: [41, 42], actions: ['s1'],
      scene_description: '用户在高德地图搜索了 A 餐厅，正在查看东门店的详情。',
      intents: [{
        action: 'share', object_type: 'location', target: 'source', entity: 'e1',
        support: 'inferred', evidence: [40, 41, 42], actions: ['s1'],
        description: '用户可能想把 A 餐厅东门店的位置发回刚才的微信项目讨论群。'
      }]
    };
  const result = await run({ frames, reply });
  assert.equal(result.output.next_app.app_ids[0], shoes ? 'chat' : 'app_chat');
  if (shoes) {
    assert.equal(result.output.intent.description.includes('400 元以内、38 码'), query);
    assert.doesNotMatch(result.output.scene.description, /399|38/);
  }
  console.log(JSON.stringify(trace ? result : process.argv.includes('--agent2') ? result.received :
    process.argv.includes('--core') ? result.core : result.output, null, 2));
}
