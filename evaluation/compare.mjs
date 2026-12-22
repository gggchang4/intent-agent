// Run from repo root. Only public/synthetic input frames and an optional directory go to predict().
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { development, publicPrefixes, scripted, identityPairs, digest } from './prefixes.mjs';

const [suite, trial, ...versions] = process.argv.slice(2);
const cases = { dev: development, public: publicPrefixes, synthetic: () => [...scripted(), ...identityPairs()] }[suite]();
const cache = 'evaluation/cache/trajectory-v10/';
const path = cache + trial + '.jsonl';
const engines = {};
for (const name of versions) {
  const base = { v9: './cache/trajectory-v10/7a08db6', direct: './cache/trajectory-v10/8988430', v10: '..' }[name];
  if (!base) throw Error('unknown engine');
  const { predict, forecast } = await import(base + '/demo/engine.mjs');
  const { primaryIntent } = await import(base + '/demo/intents.mjs');
  const { toAgent2, readAgent2 } = await import(base + '/demo/agent2.mjs');
  engines[name] = async ({ frames, options }) => {
    const early = forecast(frames, options);
    const result = await predict(frames, [], undefined, { ...options, timeoutMs: 15000 });
    const { output, latency_ms, model, error, tokens, transfer } = result;
    const semantic = readAgent2(toAgent2(output), frames.at(-1), { enabled: true, nowMs: 1, deadlineMs: 2 });
    if (!semantic) throw Error('Invalid Agent2 snapshot');
    const first = primaryIntent(output);
    const controls = frames.at(-1).current_view.targets;
    return { latency_ms, model, error, tokens, prior: early.foreground_forecast?.destinations.map(d => d.app_id),
      apps: semantic.app_forecast?.destinations.map(d => d.app_id), transfer: transfer?.target,
      verb: first?.action, supported: first?.support === 'supported', verbs: output.user_intents?.map(v => v.action),
      motor: output.next_actions.map(a => a.type), choices: output.next_actions.map(a => controls[a.target_id]?.label ?? null),
      behavior: semantic.next_behavior, task: semantic.current_task?.type, next: semantic.next_tasks[0]?.type };
  };
}
const completed = new Set(existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n')
  .filter(Boolean).map(JSON.parse).map(r => r.key) : []);
const fingerprint = digest(cases);
console.log(suite, cases.length, fingerprint);
for (const [i, c] of cases.entries()) {
  const order = versions.slice(i % versions.length).concat(versions.slice(0, i % versions.length));
  for (const version of order) {
    const key = [fingerprint, version, c.id].join('/');
    if (completed.has(key)) continue;
    const result = await engines[version](c);
    if (result.error && Number(i) === 0 && !completed.size && result.error !== 'malformed')
      throw Error('First call failed: ' + result.error);
    const { split = suite, id, group, gold } = c;
    appendFileSync(path, JSON.stringify({ key, split, id, group, gold, version, ...result }) + '\n');
  }
  if ((i + 1) % 10 === 0) console.log(i + 1);
}
