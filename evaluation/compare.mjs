// Run from repo root. Only public/synthetic input frames and an optional directory go to predict().
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { withheldUsers, unseenApps, directoryControls, development, publicPrefixes, scripted, identityPairs, digest } from './prefixes.mjs';

import { screens } from './screens.mjs';
const [suite, trial, ...versions] = process.argv.slice(2);
const cases = { tree: () => screens('tree'), primitive: () => screens('primitive'), users: withheldUsers, amex: unseenApps, controls: directoryControls, dev: development, public: publicPrefixes, synthetic: () => [...scripted(), ...identityPairs()] }[suite]();
const cache = 'evaluation/cache/trajectory-v10/';
const path = cache + trial + '.jsonl';
const engines = {};
const finalViews = new Map();
function inputFor(version, c) {
  if (version === 'view_only') {
    const f = c.frames.at(-1);
    return { ...c, frames: [{ ...f, kind: 'state_change', action: null }] };
  }
  if (version === 'last') return { ...c, frames: c.frames.slice(-1) };
  if (version !== 'v9_keys') return c;
  const frames = structuredClone(c.frames);
  const view = frames.at(-1).current_view;
  // All scripted controls have one tap. Change IDs only, retaining labels and list order.
  view.targets = Object.fromEntries(Object.values(view.targets).map((target, i) => ['K' + (i + 1), target]));
  return { ...c, frames };
}
async function withoutIdentity(input, features, signal) {
  const { invoke } = await import('./cache/trajectory-v10/d5d197d/demo/model.mjs');
  delete input.progress;
  delete input.branches;
  for (const { event } of input.trajectory) {
    for (const field of ['thread', 'change', 'acted', 'shown', 'conversation_ref']) delete event[field];
  }
  for (const e of Object.values(input.current_view?.entities ?? {})) delete e.ref;
  return invoke(input, features, signal);
}
for (const name of versions) {
  const initial = './cache/trajectory-v10/d5d197d', old = './cache/trajectory-v10/7a08db6';
  const snapshot = trial === 'validation-users' ? '6600f35' : '89fc257';
  const base = { last: initial, v9_keys: old, v9: old, direct: './cache/trajectory-v10/8988430',
    v10: initial, no_identity: initial, final: './cache/trajectory-v10/' + snapshot, view_only: './cache/trajectory-v10/b1fa15b', release: './cache/trajectory-v10/b1fa15b' }[name];
  if (!base) throw Error('unknown engine');
  const { predict, forecast } = await import(base + '/demo/engine.mjs');
  const { primaryIntent } = await import(base + '/demo/intents.mjs');
  const { toAgent2, readAgent2 } = await import(base + '/demo/agent2.mjs');
  engines[name] = async ({ frames, options }) => {
    const early = forecast(frames, options);
    const adapter = name === 'no_identity' ? withoutIdentity : undefined;
    const result = await predict(frames, [], adapter, { ...options, timeoutMs: 15000 });
    const { output, latency_ms, model, error, tokens, transfer } = result;
    const semantic = readAgent2(toAgent2(output), frames.at(-1), { enabled: true, nowMs: 1, deadlineMs: 2 });
    if (!semantic) throw Error('Invalid Agent2 snapshot');
    const first = primaryIntent(output);
    const controls = frames.at(-1).current_view.targets;
    return { latency_ms, model, error, tokens, basis: output.basis?.action, prior: early.foreground_forecast?.destinations.map(d => d.app_id),
      apps: semantic.app_forecast?.destinations.map(d => d.app_id), transfer: transfer?.target, gate: transfer?.reason,
      verb: first?.action, supported: first?.support === 'supported', verbs: output.user_intents?.map(v => v.action),
      ...(suite === 'tree' && { selected: output.next_actions.map(a => a.target_id) }),
      motor: output.next_actions.map(a => a.type), choices: output.next_actions.map(a => controls[a.target_id]?.label ?? null),
      behavior: semantic.next_behavior, task: semantic.current_task?.type, next: semantic.next_tasks[0]?.type };
  };
}
const completed = new Set(existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n')
  .filter(Boolean).map(JSON.parse).map(r => r.key) : []);
const fingerprint = digest(cases);
const frozen = {
  tree: '8296d3bc500be2a5167c70b7f3b6c89c2a34468e9f22446ad2c94425b374d18f',
  primitive: '76ac88c3e17fbde44f00245f9adc7d2e11e65d63620b93144f0dd9a3c795f083',
  users: '14e44c85fc3ed70308fab512c525620fabba0d8b42de3b7a576c6d52fa3f04b5',
  amex: '7e2badb50dc42846fdbe468f88aa4489a8b5c3f367354f43b69069f40b0d7252',
  public: 'ba040849679f6313d2c3e2ccc5916b49c5088a0e30b045585bba4f68aed8b4e7',
  synthetic: '13d9421f6e0fe9f09e66ce65917a5084df071d5c933ec1617493f90bfa306609'
};
if (frozen[suite] && frozen[suite] !== fingerprint) throw Error('Evaluation set changed');
console.log(suite, cases.length, fingerprint);
for (const [i, c] of cases.entries()) {
  const used = versions.filter(v => v !== 'no_identity' || c.split === 'reference');
  const order = used.slice(i % used.length).concat(used.slice(0, i % used.length));
  for (const version of order) {
    const key = [fingerprint, version, c.id].join('/');
    if (completed.has(key)) continue;
    const input = inputFor(version, c);
    const view = version === 'last' && digest([input.frames, input.options]);
    const result = finalViews.get(view) ?? await engines[version](input);
    if (view) finalViews.set(view, result);
    if (result.error && Number(i) === 0 && !completed.size && result.error !== 'malformed')
      throw Error('First call failed: ' + result.error);
    const { split = suite, id, group, gold } = c;
    appendFileSync(path, JSON.stringify({ key, split, id, group, gold, version, ...result }) + '\n');
  }
  if ((i + 1) % 10 === 0) console.log(i + 1);
}
