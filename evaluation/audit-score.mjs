// Count failures and abstentions against the full denominator. No model calls.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { holdout } from './audit-data.mjs';
import { traces } from './audit-traces.mjs';
import { screens, actions } from './screens.mjs';
import { digest } from './prefixes.mjs';
import { count, sum, round, pct, goals, delta } from './metrics.mjs';
import { auditObjectives, treeObjectives } from './objectives.mjs';
// Repeat the historical control-projection probe with R's original action
// contract. V11 has no downstream action list to compare or score.
import { prepare, assemble } from './cache/trajectory-fix/b34d84e/demo/engine.mjs';
import { toAgent2 } from './cache/trajectory-fix/b34d84e/demo/agent2.mjs';

const versions = ['v9', 'pre', 'R', 'D', 'S', 'I'];
const read = (name, old) => readFileSync(new URL('cache/trajectory-' + (old ? 'v10/' : 'fix/') + name + '.jsonl',
  import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
const by = (rows, fn) => Object.fromEntries(Object.entries(Object.groupBy(rows, r => r.version)).map(([v, list]) => [v, fn(list, v)]));
const hit = r => !r.error && r.goals?.includes(r.verb);
const motor = r => !r.error && r.motor[0] === r.gold.motor;
const click = r => motor(r) && !!r.gold.control && r.selected[0] === r.gold.control;
const taps = r => r.gold.motor === 'tap';
const gestures = new Set(Object.values(actions));
const old = screens('tree'), fresh = holdout(), simulated = traces();
assert.equal(treeObjectives.length, old.length);
assert.deepEqual([...new Set(fresh.map(c => String(c.episode)))].sort(), Object.keys(auditObjectives).sort());

function join(cases, rows, expected) {
  const fingerprint = digest(cases);
  const data = new Map(rows.map(row => [row.key, row]));
  assert.equal(data.size, rows.length);
  return cases.flatMap(({ frames, ...c }, i) => {
    const labels = auditObjectives[c.episode] ?? c.gold.verbs ?? (cases === old ? treeObjectives[i] : null);
    const gold = cases === old ? { ...c.gold, motor: 'tap' } : c.gold;
    return expected.map(version => {
      const r = data.get([fingerprint, version, c.id].join('/'));
      assert.ok(r && r.version === version && r.id === c.id);
      return { ms: r.latency_ms, timely: r.latency_ms < 1500, ...r, ...c, gold, goals: labels };
    });
  });
}

function baselines(cases) {
  const clicks = cases.filter(taps);
  const buttons = c => Object.entries(c.frames.at(-1).current_view.targets)
    .filter(([, t]) => t.actions.includes('tap')).map(([key]) => key);
  const last = c => c.frames.findLast(f => gestures.has(f.action?.type))?.action.type;
  const available = c => prepare(c.frames).options.some(o => o.type === c.gold.motor);
  return { n: cases.length, available: count(cases, available), always_tap: clicks.length, repeat: count(cases, c => last(c) === c.gold.motor),
    repeat_answers: count(cases, last), matched: count(clicks, c => c.gold.control),
    first: count(clicks, c => c.gold.control && buttons(c)[0] === c.gold.control),
    random: round(sum(clicks, c => c.gold.control ? 1 / buttons(c).length : 0)) };
}

function mechanisms(cases) {
  const samples = cases.map(c => {
    const ctx = prepare(c.frames);
    const buttons = ctx.options.filter(o => o.type === 'tap' && o.target_id);
    const project = o => toAgent2(assemble(ctx, { task: null, intents: [], actions: [o.key] })).semantic;
    const pair = buttons.length >= 2;
    const events = ctx.events;
    return { cross: new Set(ctx.prefix.map(f => f.context.foreground_app_id)).size > 1,
      ref: events.some(f => f.acted || f.shown), old_hit: [...ctx.state.facts.values()].some(f => f.hit),
      suspended: ctx.state.progress.suspended.length > 0, resume: events.some(f => f.change === 'resume'),
      pair, collapsed: pair && digest(project(buttons[0])) === digest(project(buttons[1])) };
  });
  return Object.fromEntries(Object.keys(samples[0]).map(k => [k, count(samples, s => s[k])]));
}

function summary(rows, v) {
  const clicks = rows.filter(taps), times = rows.filter(r => r.ms != null).map(r => r.ms);
  const answered = r => !r.error && r.motor.length;
  const full = rows.filter(r => r.goals);
  const answers = count(rows, answered), errors = count(rows, r => r.error);
  const knownTimes = times.length === rows.length;
  const observed = rows.some(r => r.projected != null);
  return { n: rows.length, errors, answers, wrong: answers - count(rows, motor), abstain: rows.length - answers - errors,
    motor: count(rows, motor), ...(observed && { projected_motor: count(rows, r => !r.error && r.top === r.gold.motor),
      collapsed_lists: count(rows, r => r.projected < r.motor.length), proposed_multi: count(rows, r => r.proposed > 1),
      shared: count(rows, r => r.shared), calls: sum(rows, r => r.calls ?? 0) }),
    tap_n: clicks.length, top1: count(clicks, click), click_answers: count(clicks, answered),
    top3: count(clicks, r => !r.error && r.gold.control && r.selected.some((key, i) => key === r.gold.control && r.motor[i] === 'tap')),
    multi: count(rows, r => r.verbs?.length > 1),
    ...(knownTimes && { p50: pct(times, .5), p95: pct(times, .95), late: count(rows, r => !r.timely),
      timely_motor: count(rows, r => r.timely && motor(r)), timely_click: count(clicks, r => r.timely && click(r)) }),
    ...(!['D','S'].includes(v) && { goal_n: full.length, goals: count(full, hit), emitted: count(full, r => !r.error && r.verb) }) };
}

function contrasts(rows, pairs) {
  return Object.fromEntries(pairs.map(([a, b]) => [a + '_' + b, {
    motor: delta(rows, a, motor, b), click: delta(rows.filter(taps), a, click, b),
    goal: !['D','S'].includes(a) && !['D','S'].includes(b) ? delta(rows.filter(r => r.goals), a, hit, b) : undefined
  }]));
}
const csv = [['sample','version','verb','eligible','accepted_hits','weight','weighted_hits','emitted','exact_hits','eligible_answered','eligible_errors']];
function intent(rows, name) {
  const scored = rows.filter(r => r.goals && !['D','S','view_only'].includes(r.version));
  const search = scored.filter(r => r.version === 'v9').map(r => ({ ...r, version: 'search', error: null, verb: 'search' }));
  return by([...scored, ...search], (items, v) => {
    const { perVerb, ...stats } = goals(items);
    if (!name.startsWith('batch') && v !== 'pre') for (const t of perVerb) csv.push([name, v, ...Object.values(t)]);
    const other = items.filter(r => !r.goals.includes('search'));
    const only = items.filter(r => r.split === 'unseen' || r.novel);
    const subset = list => [count(list, hit), list.length];
    return { ...stats, search: subset(items.filter(r => r.goals.includes('search'))),
      nonsearch: subset(other), unseen_nonsearch: subset(only.filter(r => !r.goals.includes('search'))) };
  });
}

function study(cases, rows) {
  const previous = rows.filter(r => r.version === 'pre');
  const native = rows.filter(r => r.version === 'R');
  const changed = count(previous, r => r.snapshot !== native.find(n => n.id === r.id).snapshot);
  const controls = cases.map(c => ({ ...c, gold: { motor: 'tap', ...c.gold } }));
  const paired = previous.length ? [['v9','R'], ['pre','R'], ['D','S'], ['S','I'], ['D','I'], ['D','R']] :
    [['v9','release'], ['view_only','release']];
  return { samples: cases.length, groups: new Set(cases.map(c => c.group)).size, changed,
    mechanisms: mechanisms(cases), baseline: baselines(controls), results: by(rows, summary), paired: contrasts(rows, paired) };
}

const past = join(old, [...read('blind-tree', true), ...read('ablation-tree', true)], ['v9','release','view_only']);
const publicRows = join(fresh, read('public'), versions);
const synth = join(simulated, read('traces'), versions);
const halves = phase => publicRows.filter(r => r.phase === phase);
const previous = new Set(past.filter(r => r.version === 'v9' && !r.error && r.motor.length).map(r => r.id));
const primitive = screens('primitive');
const report = {
  primitive: { baseline: baselines(primitive), results: by(join(primitive, read('blind-primitive', true), ['v9','release']), summary) },
  old: study(old, past), old_goals: intent(past, 'old'),
  answered: by(past.filter(r => previous.has(r.id)), summary),
  abstained: by(past.filter(r => !previous.has(r.id)), summary),
  public: study(fresh, publicRows), synthetic: study(simulated, synth),
  early: by(halves('early'), summary), late: by(halves('late'), summary),
  early_goals: intent(halves('early'), 'early'), late_goals: intent(halves('late'), 'late'),
  goal_change: delta(publicRows.map(r => ({ ...r, id: r.episode, version: r.version + r.phase }))
    .filter(r => r.goals), 'Rearly', hit, 'Rlate'),
  batches: [1, 2].map(n => ({ scores: by(publicRows.filter(r => r.batch === n), summary),
    labels: intent(halves('late').filter(r => r.batch === n), 'batch' + n) })),
  novel: by(publicRows.filter(r => r.novel), summary)
};
if (process.argv.includes('--csv')) console.log(csv.map(line => line.join(',')).join('\n'));
else if (process.argv.includes('--cases')) {
  const groups = [...new Set(fresh.map(c => c.group))];
  console.log(['episode','batch','phase','group','novel','verbs','actual','target',...versions].join(','));
  for (const rows of Object.values(Object.groupBy(publicRows, r => r.id))) {
    const { episode, group, batch, phase, novel, goals, gold } = rows[0];
    const entry = r => r.error ?? [r.motor[0], r.selected[0], r.verb].map(x => x ?? '-').join('/');
    console.log([episode,batch,phase,groups.indexOf(group) + 1,Number(novel),goals?.join('/'),gold.motor,
      gold.control,...rows.map(entry)].join(','));
  }
} else console.log(JSON.stringify(report, null, 2));
