// Aggregate only completed trials. Do not count a late or unavailable response as a hit.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withheldUsers, unseenApps, publicPrefixes, scripted, identityPairs, digest } from './prefixes.mjs';
import { objectives } from './objectives.mjs';

const read = file => readFileSync(new URL('cache/trajectory-v10/' + file, import.meta.url), 'utf8')
  .trim().split('\n').map(JSON.parse);
const versions = ['v9', 'direct', 'v10'];
const samples = [...scripted(), ...identityPairs()], actual = publicPrefixes();
assert.equal(actual.length, objectives.length);
const count = (rows, fn) => rows.filter(fn).length;
const sum = (rows, fn) => rows.reduce((n, r) => n + fn(r), 0);
const pct = (rows, p) => rows.slice().sort((a, b) => a - b)[Math.ceil(rows.length * p) - 1];
const round = x => Math.round(x * 100) / 100;
const ok = r => !r.error;
const action = r => ok(r) && r.actions[0] === r.target;
const intention = r => ok(r) && r.goals?.includes(r.verb);
const app = r => ok(r) && r.gold.destination && r.apps?.[0] === r.gold.destination;
const timely = budget => r => action(r) && r.latency_ms < budget;
const paired = (rows, metric) => Object.values(Object.groupBy(rows, r => r.group))
  .filter(group => group.length === 2 && group.every(metric)).length;

function checked(trial, cases, namesBySplit = null) {
  const rows = read(trial + '.jsonl'), fingerprint = digest(cases);
  const indexed = new Map(rows.map(r => [r.key, r]));
  assert.equal(indexed.size, rows.length);
  const out = [];
  for (const [i, c] of cases.entries()) {
    const names = namesBySplit ?? (c.split === 'reference' ? [...versions, 'no_identity'] : versions);
    for (const name of names) {
      const row = indexed.get([fingerprint, name, c.id].join('/'));
      assert.ok(row, trial + ' incomplete at ' + c.id + '/' + name);
      assert.deepEqual(row.gold, c.gold);
      const published = !!c.gold.motor;
      out.push({ ...row, published, target: c.gold.motor ?? c.gold.choice,
        actions: published ? row.motor : row.choices, goals: published ? (cases === actual ? objectives[i] : null) : [c.gold.verb] });
    }
  }
  assert.equal(out.length, rows.length);
  return out;
}

function summary(rows) {
  const goals = rows.filter(r => r.goals);
  const destinations = rows.filter(r => r.gold.destination);
  const latencies = rows.map(r => r.latency_ms);
  const n = rows.length, answered = count(rows, r => ok(r) && r.actions.length > 0);
  return {
    n, errors: count(rows, r => !ok(r)), answered, top1: count(rows, action),
    top3: count(rows, r => ok(r) && r.actions.includes(r.target)),
    precision: answered ? round(100 * count(rows, action) / answered) : null,
    timely: [1000, 1500, 3000].map(b => count(rows, timely(b))),
    intent_n: goals.length, intent_answered: count(goals, r => ok(r) && r.verb),
    intent: count(goals, intention),
    first_listed: count(goals, r => ok(r) && r.goals.includes(r.verbs?.[0])),
    total_intents: sum(goals, r => r.verbs?.length ?? 0),
    all_three: count(rows, r => r.actions.length === 3), intent_any: count(goals, r => ok(r) && r.verbs?.some(v => r.goals.includes(v))),
    supported: count(goals, r => r.supported), incorrect_supported: count(goals, r => r.supported && !intention(r)),
    ...(rows[0].published ? { by_motor: Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.target))
      .map(([type, list]) => [type, [count(list, action), list.length]])) } : {
      behavior: count(rows, r => ok(r) && r.behavior === r.gold.behavior),
      behavior_coverage: count(rows, r => ok(r) && r.behavior),
      destination_n: destinations.length, destination: count(destinations, app),
      destination_prior: count(destinations, r => r.prior?.[0] === r.gold.destination),
      destination_top3: count(destinations, r => ok(r) && r.apps?.includes(r.gold.destination)),
      local_redirects: count(rows, r => r.gold.local && r.gate === 'applied'),
      ...(new Set(rows.map(r => r.split)).size === 1 &&
        { both_actions: paired(rows, action), both_intents: paired(rows, intention) })
    }),
    calls: count(rows, r => r.model !== 'local'), models: [...new Set(rows.map(r => r.model))],
    p50: pct(latencies, .5), p95: pct(latencies, .95),
    input: sum(rows, r => r.tokens?.input ?? 0), output: sum(rows, r => r.tokens?.output ?? 0)
  };
}

// Paired bootstrap by application (public) or world (scripted), in percentage points.
function delta(rows, before, measure, test = 'v10') {
  const old = new Map(rows.filter(r => r.version === before).map(r => [r.id, r]));
  const pairs = rows.filter(r => r.version === test && old.has(r.id))
    .map(r => ({ group: r.group, d: Number(!!measure(r)) - Number(!!measure(old.get(r.id))) }));
  if (!pairs.length) return;
  const blocks = Object.values(Object.groupBy(pairs, p => p.group)).map(group => [sum(group, p => p.d), group.length]);
  let seed = 81237;
  const boot = Array.from({ length: 5000 }, () => {
    let score = 0, n = 0;
    for (let i = 0; i < blocks.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const [diff, length] = blocks[Math.floor(seed / 2 ** 32 * blocks.length)];
      score += diff;
      n += length;
    }
    return round(100 * score / n);
  });
  return { n: pairs.length, wins: count(pairs, r => r.d > 0), losses: count(pairs, r => r.d < 0),
    points: round(100 * sum(pairs, r => r.d) / pairs.length), interval: [pct(boot, .025), pct(boot, .975)] };
}

function report(rows, candidate = 'v10') {
  const stats = Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.version)).map(([k, list]) => [k, summary(list)]));
  const comparisons = {};
  for (const prior of Object.keys(stats).filter(k => k !== candidate)) {
    if (!stats[prior]) continue;
    comparisons[prior] = { top1: delta(rows, prior, action, candidate), timely: delta(rows, prior, timely(1500), candidate),
      intent: delta(rows.filter(r => r.goals), prior, intention, candidate),
      destination: delta(rows.filter(r => r.gold.destination), prior, app, candidate) };
  }
  return { stats, comparisons };
}

const synthetic = checked('formal-synthetic', samples);
const result = { synthetic: report(synthetic.filter(r => r.version !== 'no_identity')) };
for (const [k, group] of Object.entries(Object.groupBy(synthetic, r => r.split))) result[k] = report(group);
result.public = report(checked('formal-public', actual));
result.amex = report(checked('formal-amex', unseenApps()));
const extra = checked('formal-diagnostics', samples, ['last', 'v9_keys']);
result.diagnostics = {};
for (const name of ['last', 'v9_keys']) {
  const all = [...synthetic, ...extra.filter(r => r.version === name)];
  result.diagnostics[name] = { hits: count(extra, r => r.version === name && action(r)),
    top1: delta(all, name, action), first_listed: delta(all, name, r => r.verbs?.[0] === r.gold.verb) };
}
if (!process.argv.includes('--initial')) {
  const cases = withheldUsers();
  const rows = checked('validation-users', cases, ['v9', 'v10', 'final']);
  // The pre-registered validation trial called the subsequently rejected candidate 'final'.
  for (const row of rows) if (row.version === 'final') row.version = 'candidate';
  result.users = report(rows, 'candidate');
  result.users.fixed_tap = count(cases, c => c.gold.motor === 'tap');
  result.users.repeat = count(cases, c => c.gold.motor === c.frames.at(-1).action.type);
  result.users.overrides = count(rows, r => r.version === 'candidate' && r.basis === 'gesture_history');
  if (!process.argv.includes('--users')) {
    result.recheck_users = report([...rows, ...checked('recheck-users', cases, ['final'])], 'final');
    for (const [set, data] of [['public', actual], ['amex', unseenApps()], ['synthetic', samples]]) {
      const extra = checked('recheck-' + set, data, ['final']);
      const prior = checked('formal-' + set, data).filter(r => r.version !== 'no_identity');
      result['recheck_' + set] = report([...prior, ...extra], 'final');
      if (set === 'synthetic')
        for (const [split, group] of Object.entries(Object.groupBy(extra, r => r.split)))
          result[split].stats.final = summary(group);
    }
  }
}
console.log(JSON.stringify(result, null, 2));
