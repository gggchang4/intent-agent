import { compareVersions } from '../demo/session/version.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { predict, prepare, createPredictionSession } from '../demo/engine.mjs';
import { modelAdapter } from '../demo/runtime/adapter.mjs';
import { predictionRequest } from '../demo/context/build.mjs';
import { readAgent2, toAgent2 } from '../demo/agent2.mjs';
import { fail, goal, proposal, screen } from './fixtures/state.mjs';

const anonymous = (previous, words) => screen(previous, {
  app: null, words, ...(previous && { action: { type: 'tap' } })
});

function intercept(t, reply) {
  const messages = [];
  t.mock.property(process, 'env', { ...process.env, DEEPSEEK_API_KEY: 'offline', DEEPSEEK_API_URL: '' });
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    messages.push(JSON.parse(init.body).messages[1].content);
    const content = JSON.stringify(reply());
    return Response.json({ model: 'fixture', choices: [{ message: { content } }] });
  });
  return messages;
}

test('forecast and dispatch are synchronous, tap describes its predecessor', async t => {
  const first = anonymous(null, '前屏按钮');
  const second = anonymous(first, '后屏文字');
  const order = [];
  const messages = intercept(t, () => { order.push('dispatch'); return proposal([2]); });
  const pending = predict([first, second], [], undefined, {
    onForecast: packet => { order.push(packet.scene.status); }
  });
  assert.deepEqual(order, ['pending', 'dispatch']);
  assert.equal((await pending).error, null);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /点击候选「前屏按钮」 → 可见「后屏文字」/);
});

test('equal display text can have different lifetime across turns', async t => {
  const first = anonymous(null, '图册');
  const second = anonymous(first, '详情');
  const description = '查找本周相册照片';
  let evidence;
  const messages = intercept(t, () => proposal([1], [goal('browse', evidence, { description })]));
  for (const valid of [true, false]) {
    evidence = valid ? [1] : [99];
    const sessionState = createPredictionSession();
    const result = await predict([first], [], undefined, { sessionState });
    assert.equal(result.output.intent.description, description);
    assert.equal(sessionState.inspect().hypotheses.length, Number(valid));
    await predict([first, second], [], undefined, { sessionState });
    assert.equal(messages.at(-1).includes(description), valid);
  }
  assert.equal(messages.length, 4);
});

test('an independent request copy cannot detach AIX from its touch target', () => {
  const first = anonymous(null, '前屏按钮');
  const ctx = prepare([first, anonymous(first, '后屏文字')]);
  const payload = structuredClone(ctx.payload);
  delete payload.branches;
  const { messages } = predictionRequest(payload, null, ctx);
  assert.match(messages.user, /点击候选「前屏按钮」 → 可见「后屏文字」/);
});

test('decorating the provider preserves compact messages and does not mutate its reply', async () => {
  const ctx = prepare([anonymous(null, '图册精选')]);
  const payload = structuredClone(ctx.payload);
  delete payload.branches;
  const source = { model: 'fixture', proposal: { ...proposal([1]), prior: 'external' } };
  const adapter = modelAdapter(ctx, async (messages, signal, maxTokens) => {
    assert.match(messages.user, /画面观测 → 可见「图册精选」/);
    assert.equal(maxTokens, 850);
    assert.equal(signal.aborted, false);
    return source;
  });
  const result = await adapter.predict(payload, null, new AbortController().signal);
  assert(!('prior' in result.proposal));
  assert.equal(source.proposal.prior, 'external');
});

test('cloned trajectory keeps the label, a different parent or predecessor cannot claim it', () => {
  const first = anonymous(null, '前屏按钮');
  const ctx = prepare([first, anonymous(first, '后屏文字')]);
  const payload = structuredClone(ctx.payload);
  delete payload.branches;
  const state = structuredClone(ctx.state);
  const render = () => predictionRequest(payload, null, { ...ctx, state }).messages.user;
  assert.equal(render(), predictionRequest(payload, null, ctx).messages.user);
  const step = state.trajectory.at(-1);
  const target = step.event.association.target;
  const parent = target.parent;
  target.parent = 999;
  assert.doesNotMatch(render(), /点击候选「前屏按钮」/);
  target.parent = parent;
  step.before = 999;
  assert.doesNotMatch(render(), /点击候选「前屏按钮」/);
});

test('version decisions use the entire ordered prefix and respect ownership', () => {
  const a = anonymous(null, '图册');
  const b = anonymous(a, '详情');
  const version = (...frames) => prepare(frames).version;
  const prior = version(a);
  const next = version(a, b);
  const changed = anonymous(null, '已更正的图册');
  assert.equal(compareVersions(undefined, prior), 'reset');
  assert.equal(compareVersions(prior, structuredClone(prior)), 'repeat');
  assert.equal(compareVersions(prior, next), 'append');
  assert.equal(compareVersions(next, prior), 'stale');
  assert.equal(compareVersions(next, version(changed, b)), 'rebuild');
  assert.equal(compareVersions(next, { ...prior, scope: 'different' }), 'reset');
});

test('neither client snapshots nor inspect() can mutate the next turn', async t => {
  const first = anonymous(null, '图册');
  const sessionState = createPredictionSession();
  intercept(t, () => proposal([1], [goal('browse', [1], { description: '查找本周相册照片' })]));
  const { output } = await predict([first], [], undefined, { sessionState });
  const report = sessionState.inspect();
  assert.equal(report.hypotheses.length, 1);
  const copy = sessionState.inspect();
  copy.hypotheses[0].evidence.length = 0;
  copy.changes.length = 0;
  output.intent.candidates.length = 0;
  assert.deepEqual(sessionState.inspect(), report);
  sessionState.reset();
  assert.equal(sessionState.inspect(), null);
});

test('identified apps keep the baseline ordering through Agent2 on prediction failure', async () => {
  const first = screen(null, { app: 'photos' });
  const last = screen(first, { app: 'shop' });
  const expected = ['photos', 'mail', 'maps'];
  let early;
  const { output, error } = await predict([first, last], [], fail, {
    installedApps: ['photos', 'shop', 'maps', 'mail', 'notes'],
    onForecast(snapshot) {
      early = snapshot.next_app.app_ids.slice();
      snapshot.next_app.app_ids.reverse();
    }
  });
  assert.equal(error, 'unavailable');
  assert.deepEqual(early, expected);
  assert.equal(output.next_app.candidate_count, 4);
  const gate = { enabled: true, nowMs: 1, deadlineMs: 2, observation_id: output.observation_id };
  const delivered = readAgent2(toAgent2(output), last, gate);
  assert.deepEqual(delivered.next_app, { status: 'available', app_ids: expected });
});
