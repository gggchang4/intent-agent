// Explicit-language regression. Requires the saved V9 request audit cache, not the natural test set.
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as v9 from './cache/trajectory-v10/7a08db6/demo/engine.mjs';
import * as v10 from './cache/trajectory-v10/d5d197d/demo/engine.mjs';
import * as prior from './cache/trajectory-v10/89fc257/demo/engine.mjs';
// Only the offline injection test inspects current *internal* action choices.
// Those choices are not part of V11's public prediction or Agent 2 message.
import { predict } from '../demo/runtime/predict.mjs';
import { prepare } from '../demo/runtime/prepare.mjs';
const current = { predict, prepare };
const read = name => JSON.parse(readFileSync(new URL('cache/request-evidence-20261222/' + name + '.json', import.meta.url)));
const cases = read('audit-cases');
for (const sample of [...read('additional'), ...read('last-cases')])
  cases.push({ frames: sample.frames, proposal: sample.proposal, wrong: sample.bad });
const data = read('audit-outcome');
const cached = process.argv.includes('--cached');
const live = cached || process.argv.includes('--live'), recheck = process.argv.includes('--recheck');
const release = process.argv.includes('--release'), baseline = process.argv.includes('--baseline');
const tag = baseline ? 'baseline' : release ? 'release' : recheck ? 'current' : 'live';
const file = 'evaluation/cache/trajectory-v10/requests-' + tag + '.jsonl';
const previous = new Map();
const logs = baseline ? [file.replace('requests-baseline','requests-live'), file] : [file];
for (const log of logs) {
  if (!live || !existsSync(log)) continue;
  for (const line of readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)) {
    const { key, id, bucket, ...row } = JSON.parse(line);
    const token = key + '/' + id;
    assert.equal(previous.has(token), false);
    previous.set(token, row);
  }
}
if (!live || cached) globalThis.fetch = () => assert.fail('Unexpected network access');
assert.equal(cases.length, data.length);

function metrics(r, { output, error }) {
  const steps = output.next_actions.map(s => s.target_id);
  const goals = output.user_intents ?? [];
  const blocked = r.deniedLabel ?? (!r.yes && r.label);
  const forbidden = r.denied ?? (!r.yes && r.match);
  return {
    errors: !!error,
    positive: r.yes,
    hit: !error && r.yes && steps[0] === r.match,
    includes: !error && r.yes && steps.includes(r.match),
    goal: !error && r.yes && goals.some(i => i.action === r.label),
    denied: !!blocked,
    rejected: !!blocked && !error && !steps.includes(forbidden) && !goals.some(i => i.action === blocked),
    falseStrong: !!blocked && goals.some(i => i.action === blocked && i.support === 'supported'),
    resume: output.next_tasks[0]?.transition === 'resume'
  };
}

if (baseline && live) assert.ok(data.slice(130).every(r => previous.has('v9/' + r.k)), 'Run --live before --live --baseline');
const archived = live && release ? await import('./cache/trajectory-v10/b1fa15b/demo/engine.mjs') : null;
const modes = { baseline: { v9 }, release: { release: archived }, current: { current: prior }, live: { v9, v10 } };
const counts = {};
for (const r of live && tag === 'live' ? data.slice(130) : data) {
  const { frames, proposal, wrong } = cases[r.k];
  assert.equal(r.text, frames[0].action.region);
  const bad = structuredClone(proposal);
  if (wrong) {
    bad.intents.unshift(...wrong.intents);
    bad.actions.unshift(...wrong.actions);
  }
  const versions = Object.entries(live ? modes[tag] : { v9, v10, v11_internal: current });
  for (const [key, engine] of r.k % 2 ? versions.reverse() : versions) {
    const replay = (p, reader) => engine.predict(frames, [], async () => ({ model: 'replay', proposal: p }),
      reader ? { interpret: async () => ({ model: 'replay', proposal: r.raw.reading }) } : {});
    const saved = previous.get(key + '/' + r.k);
    if (cached) assert.ok(saved, 'Incomplete request log at ' + key + '/' + r.k);
    const variants = live ? { live: saved || await engine.predict(frames, [], undefined, { timeoutMs: 15000 }) } :
      { original: await replay(r.raw.proposal, true), injected: await replay(bad, true), withoutReader: await replay(bad, false) };
    for (const [name, result] of Object.entries(variants)) {
      const row = saved ?? metrics(r, result);
      row.local = !!engine.prepare(frames).request;
      const entry = counts[key + '-' + name] ??= {};
      for (const [metric, value] of Object.entries(row)) entry[metric] = (entry[metric] ?? 0) + Number(value);
      if (live && !saved) appendFileSync(file,
        JSON.stringify({ id: r.k, bucket: r.bucket, key, ...row }) + '\n');
    }
  }
}
console.log(JSON.stringify(counts));
