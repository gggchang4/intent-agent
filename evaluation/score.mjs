// Aggregate only completed trials. Do not count a late or unavailable response as a hit.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { directoryControls, withheldUsers, unseenApps, publicPrefixes, scripted, identityPairs, digest } from './prefixes.mjs';
import { screens } from './screens.mjs';
import { objectives, treeObjectives } from './objectives.mjs';

const read = file => readFileSync(new URL('cache/trajectory-v10/' + file, import.meta.url), 'utf8')
  .trim().split('\n').map(JSON.parse);
const versions = ['v9', 'direct', 'v10'];
const release = process.argv.includes('--release'), blind = process.argv.includes('--blind');
const actual = blind ? [] : publicPrefixes();
if (!blind) assert.equal(actual.length, objectives.length);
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
      const tree = Object.hasOwn(c.gold, 'control');
      assert.equal(c.group, row.group);
      if (c.split) assert.equal(c.split, row.split);
      out.push({ ...row, published, tree, target: tree ? c.gold.control ?? 'unmatched' : c.gold.motor ?? c.gold.choice,
        actions: tree ? row.selected : published ? row.motor : row.choices,
        goals: tree ? treeObjectives[i] : cases === actual ? objectives[i] : c.gold.verb ? [c.gold.verb] : null });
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
    ...(rows[0].tree ? { matched: count(rows, r => !!r.gold.control) } : rows[0].published ? { by_motor: Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.target))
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
    comparisons[prior] = { top1: delta(rows, prior, action, candidate), timely: delta(rows, prior, timely(1500), candidate),
      intent: delta(rows.filter(r => r.goals), prior, intention, candidate),
      destination: delta(rows.filter(r => r.gold.destination), prior, app, candidate) };
  }
  return { stats, comparisons };
}

function comparePrior() {
  const samples = [...scripted(), ...identityPairs()];
  const suites = { synthetic: samples, public: actual, amex: unseenApps() };
  const result = {};
  if (!process.argv.includes('--initial')) suites.users = withheldUsers();
  for (const [set, cases] of Object.entries(suites)) {
    const users = set === 'users';
    const trial = users ? checked('validation-users', cases, ['v9','v10','final']) : checked('formal-' + set, cases);
    // In the validation trial 'final' referred to the rejected prefix-only fallback.
    if (users) for (const row of trial) if (row.version === 'final') row.version = 'candidate';
    const main = trial.filter(r => r.version !== 'no_identity');
    const first = result[set] = report(main, users ? 'candidate' : 'v10');
    if (users) first.overrides = count(main, r => r.version === 'candidate' && r.basis === 'gesture_history');
    if (set !== 'synthetic') {
      first.fixed_tap = count(cases, c => c.gold.motor === 'tap');
      first.repeat = count(cases, c => c.gold.motor === c.frames.at(-1).action.type);
    } else {
      for (const [k, group] of Object.entries(Object.groupBy(trial, r => r.split))) result[k] = report(group);
      const extra = checked('formal-diagnostics', cases, ['last', 'v9_keys']);
      result.diagnostics = {};
      for (const name of ['last', 'v9_keys']) {
        const all = [...main, ...extra.filter(r => r.version === name)];
        result.diagnostics[name] = { hits: count(extra, r => r.version === name && action(r)),
          top1: delta(all, name, action), first_listed: delta(all, name, r => r.verbs?.[0] === r.gold.verb) };
      }
    }
    if (process.argv.includes('--initial') || process.argv.includes('--users')) continue;
    for (const [label, version] of [['recheck','final'], ...(release ? [['release','release']] : [])]) {
      const rows = checked(label + '-' + set, cases, [version]);
      main.push(...rows);
      result[label + '_' + set] = report(main, version);
      if (set === 'synthetic')
        for (const [split, group] of Object.entries(Object.groupBy(rows, r => r.split)))
          result[split].stats[version] = summary(group);
    }
  }
  return result;
}

const result = blind ? {} : comparePrior();
if (release) {
  const rows = checked('directory-release', directoryControls(), ['release']);
  result.directory = { n: rows.length, errors: count(rows, r => !ok(r)),
    changed: count(rows, r => r.apps?.[0] !== r.prior?.[0]) };
}
if (blind || release) {
  for (const kind of ['tree','primitive']) {
    const cases = screens(kind);
    if (kind === 'tree') {
      assert.equal(cases.length, treeObjectives.length);
      assert.equal(digest(cases), '8296d3bc500be2a5167c70b7f3b6c89c2a34468e9f22446ad2c94425b374d18f');
    }
    const rows = checked('blind-' + kind, cases, ['v9','final','release']);
    const trial = result[kind] = report(rows, 'release');
    const novel = rows.filter(r => r.split === 'unseen');
    if (novel.length) trial.unseen = report(novel, 'release');
    trial.apps = new Set(cases.map(c => c.group)).size;
    trial.unseen_apps = new Set(novel.map(r => r.group)).size;
    if (kind === 'tree') {
      const options = c => Object.keys(c.frames.at(-1).current_view.targets);
      trial.random = round(sum(cases, c => c.gold.control ? 1 / options(c).length : 0));
      trial.first = count(cases, c => c.gold.control === options(c)[0]);
      trial.median_choices = pct(cases.map(c => options(c).length), .5);
      trial.matched = report(rows.filter(r => r.gold.control), 'release');
      const baseline = rows.filter(r => r.version === 'v9');
      const answered = new Set(baseline.filter(r => ok(r) && r.actions.length).map(r => r.id));
      const full = rows.filter(r => r.version === 'release');
      trial.previous_answers = count(full, r => answered.has(r.id) && action(r));
      trial.previous_abstentions = count(full, r => !answered.has(r.id) && action(r));
      if (release) result.view_only = report([...full, ...checked('ablation-tree', cases, ['view_only'])], 'release');
    } else {
      trial.fixed_tap = count(cases, c => c.gold.motor === 'tap');
      trial.repeat = count(cases, c => c.gold.motor === c.frames.at(-1).action.type);
    }
  }
}
// Compact, aggregate-only results can be reviewed without installing public datasets.
if (process.argv.includes('--csv')) {
  assert.ok(release && !blind, 'Use --release --csv');
  const refs = { v9: '7a08db6', direct: '8988430', v10: 'd5d197d', candidate: '6600f35',
    final: '89fc257', release: 'b1fa15b', view_only: 'b1fa15b', no_identity: 'd5d197d' };
  const sets = { android_tree: result.tree, android_tree_unseen: result.tree.unseen, android_located: result.tree.matched,
    android_primitive: result.primitive, android_primitive_unseen: result.primitive.unseen,
    android_ablation: result.view_only, synthetic: result.release_synthetic, novel: result.novel, cross: result.cross,
    noise: result.noise, reference: result.reference, act2: result.release_public, amex: result.release_amex,
    personalalign: result.release_users };
  console.log('cohort,variant,commit,n,errors,answered,top1,top3,under_1000_ms,under_1500_ms,under_3000_ms,intent_n,primary_answers,primary_hits,any_intent_hits,strong,wrong_strong,behavior_hits,app_n,app_hits,p50_ms,p95_ms,input_tokens,output_tokens');
  for (const [name, {stats}] of Object.entries(sets)) {
    for (const [variant, r] of Object.entries(stats)) console.log([name, variant === 'final' ? 'intermediate' : variant, refs[variant], r.n, r.errors,
      r.answered, r.top1, r.top3, ...r.timely, r.intent_n, r.intent_answered, r.intent, r.intent_any, r.supported,
      r.incorrect_supported, r.behavior, r.destination_n, r.destination, r.p50, r.p95, r.input, r.output].join(','));
  }
} else console.log(JSON.stringify(result, null, 2));
