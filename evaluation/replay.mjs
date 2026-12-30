// Only archived observations reach the predictor. Each pair owns its session.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { isDeepStrictEqual as equal } from 'node:util';
import assert from 'node:assert/strict';

Socket.prototype.connect = globalThis.fetch = () => { throw Error('Offline replay'); };
process.env.DEEPSEEK_API_KEY = 'offline';
process.env.DEEPSEEK_API_URL = '';
const index = process.argv.indexOf('--demo');
const source = index < 0 ? new URL('../demo/', import.meta.url) : pathToFileURL(resolve(process.argv[index + 1]) + '/');
const { predict, createPredictionSession } = await import(new URL('engine.mjs', source));
const { readAgent2, toAgent2 } = await import(new URL('agent2.mjs', source));
const samples = JSON.parse(readFileSync(0, 'utf8'));
assert.equal(samples.length, 112);

// Independent copies used to break geometry associations at 100 cut points.
// Compare the full projection with priors excluded on both sides.
async function checkCopies() {
  const { preparePrediction } = await import('../demo/runtime/prepare.mjs');
  const { predictionRequest } = await import('../demo/context/build.mjs');
  for (const { id, point, request } of samples) {
    const ctx = preparePrediction(request.frames, [], request, false);
    const expected = predictionRequest(ctx.payload, null, ctx);
    const state = { ...ctx.state, trajectory: structuredClone(ctx.state.trajectory) };
    const copy = predictionRequest(structuredClone(ctx.payload), null, { ...ctx, state });
    assert(equal(copy.messages, expected.messages), id + '/' + point + ': detached trajectory');
  }
}

async function replay() {
  const sessions = new Map(), completed = new Set();
  const digest = createHash('sha256');
  let calls = 0, priors = 0, bytes = 0;
  for (const item of samples) {
    const { id, point, request } = item;
    const check = (ok, label) => assert(ok, id + '/' + point + ': ' + label);
    if (point === 'before') {
      check(!sessions.has(id), 'duplicate');
      sessions.set(id, createPredictionSession());
    } else {
      check(point === 'after' && sessions.has(id) && !completed.has(id), 'unpaired');
      completed.add(id);
    }
    const sessionState = sessions.get(id);
    let sends = 0, body, early;
    globalThis.fetch = async (_, init) => {
      sends++;
      body = JSON.parse(init.body);
      return Response.json({ model: 'archive', choices: [{ message: { content: item.raw } }] });
    };
    const { frames, asOf, timeoutMs } = request;
    const { output, error } = await predict(frames, [], undefined, {
      asOf, timeoutMs, sessionState, onForecast: snapshot => { early = snapshot; }
    });
    check(sends === 1 && early, 'execution');
    calls += sends;
    check(equal(body.messages, item.messages), 'messages');
    const user = body.messages[1].content;
    bytes += Buffer.byteLength(user);
    if (user.includes('【上轮假设，未经核实，不可作证】')) priors++;
    const json = value => JSON.parse(JSON.stringify(value));
    check(error === item.error && equal(json(output), item.output), 'v3');
    const envelope = json(toAgent2(output));
    const gate = { enabled: true, nowMs: 1, deadlineMs: 2, observation_id: output.observation_id };
    const delivered = readAgent2(envelope, frames.at(-1), gate);
    check(equal(delivered?.context, item.context), 'Agent2');
    check(!readAgent2(envelope, frames.at(-1), { ...gate, nowMs: 2 }), 'deadline');
    digest.update(JSON.stringify([id, point, body.messages, early, output, error, sessionState.inspect(), envelope, delivered]));
  }
  assert.equal(completed.size, 56);
  assert.equal(priors, 20);
  const fingerprint = digest.digest('hex');
  assert.equal(fingerprint, '477cfdcb8f30afe782c1cda9f049b36054b43f587d1955f98aa6a6719abb8f75');
  return { pairs: completed.size, calls, priors, bytes, fingerprint };
}

const copyCheck = process.argv.includes('--copies');
if (copyCheck) {
  assert(index < 0, 'Run --copies with the local implementation');
  await checkCopies();
}
const rounds = process.argv.includes('--bench') ? 6 : 1;
const times = [];
let result;
for (let i = 0; i < rounds; i++) {
  const start = performance.now();
  result = await replay();
  if (i > 0) times.push(Math.round(performance.now() - start));
}
console.log(JSON.stringify({ ...result, copies: copyCheck ? samples.length : 0, warmMs: times, peakRssKiB: process.resourceUsage().maxRSS }));
