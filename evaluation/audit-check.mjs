// Diagnostics kept separate from public scores. No online access or private content in output.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { scripts, traces } from './audit-traces.mjs';
import { digest } from './prefixes.mjs';
import { count } from './metrics.mjs';
import * as pre from './cache/trajectory-fix/6b08622/demo/engine.mjs';
// R and the archived device receipts predate V11's three-head contract.
// Keep the old transition/action probes tied to their actual V10 projection.
import * as repaired from './cache/trajectory-fix/b34d84e/demo/engine.mjs';
import { readAgent2, toAgent2 } from './cache/trajectory-fix/b34d84e/demo/agent2.mjs';

globalThis.fetch = () => assert.fail('Offline only');
const log = dir => readFileSync(new URL('cache/trajectory-' + dir + '/fixtures.jsonl', import.meta.url), 'utf8')
  .trim().split('\n').map(JSON.parse);
const result = log('fix'), archive = log('v10');
const trials = {};
for (const version of ['v9', 'pre', 'R']) {
  const rows = scripts.map(({ id, gold }) => {
    const row = result.find(r => r.key === [digest(scripts), version, id].join('/'));
    const action = gold.action;
    const top = !!action && row.motor[0] === action.type && row.selected[0] === action.target_id;
    const next = row.next?.type === gold.next_task_type && row.next?.transition === gold.transition;
    return { ...row, top, nextHit: !!row.next && next, gold };
  });
  trials[version] = { n: rows.length, errors: count(rows, r => r.error), top1: count(rows, r => r.top),
    action_n: count(rows, r => r.gold.action), false_action: count(rows, r => !r.gold.action && r.motor.length),
    task: count(rows, r => (r.task ?? null) === r.gold.task_type), next: count(rows, r => r.nextHit),
    next_n: count(rows, r => r.gold.next_task_type), next_wrong: count(rows, r => r.next && !r.nextHit),
    resume: count(rows, r => r.nextHit && r.gold.transition === 'resume'), shared: count(rows, r => r.shared) };
}

const diagnostic = {};
for (const { id, frames, memory, gold: g } of scripts.filter(s => s.gold.next_task_type)) {
  const ctx = repaired.prepare(frames, memory);
  const via = ctx.options.find(c => c.target_id === g.action.target_id && c.type === g.action.type).key;
  const evidence = [...ctx.liveEvents];
  const next = { via, transition: g.transition, type: g.next_task_type, evidence,
    seq: g.transition === 'resume' ? ctx.state.progress.suspended[0] ?? ctx.prefix[0].seq : null };
  const inject = fields => toAgent2(repaired.assemble(ctx, { task: g.task_type, stage: g.stage, actions: [via],
    intents: [], evidence, next: { ...next, ...fields } })).semantic.next_tasks;
  assert.equal(inject({ via: 'invalid' }).length, 0);
  assert.equal(inject({ evidence: [-1] }).length, 0);
  const row = result.find(r => r.id === id && r.version === 'R'), p = row.proposal;
  const n = p?.next;
  const history = v => archive.find(r => r.id === id && r.version === v).transition;
  const reason = row.next?.type === next.type && row.next.transition === next.transition ? 'hit' :
    !n ? 'omitted' : n.via !== p.action ? 'binding' :
    n.transition === 'resume' && !ctx.state.progress.suspended.includes(n.seq) ? 'no_source' :
    n.transition === 'new' && n.type === p.task ? 'same_task' :
    row.sharedStep ? 'shared' : row.beforeProjection && !row.next ? 'projection' : 'other';
  diagnostic[id] = { v9: history('v9'), v10: history('release'), reason, injected: inject({})[0]?.type === next.type };
}

// Known thread origins and interventions for the scripted timelines only.
const episodes = {};
traces(episodes);
function probe(engine) {
  const state = Object.fromEntries(Object.entries(episodes).map(([k, frames]) => {
    const ctx = engine.prepare(frames);
    return [k, { threads: ctx.events.map(e => e.thread ?? null), live: [...ctx.liveEvents] }];
  }));
  const ctx = engine.prepare(episodes.correction.slice(0, 6));
  const goal = (action, n, via) => ({ action, entity: 'x', object_type: 'other', target: null,
    support: 'supported', evidence: [n], actions: [via] });
  const injections = [3, 4, 6].map(n => {
    const same = n === 6;
    const out = engine.assemble(ctx, { task: 'other', evidence: [6], actions: same ? ['n1'] : ['n2', 'n1'],
      intents: [goal('adjust', n, same ? 'n1' : 'n2'), goal('create', 6, 'n1')],
      next: { via: 'n1', type: 'record_edit', seq: null, transition: 'new', evidence: [6] } });
    const packet = toAgent2(out).semantic;
    return { n, verbs: packet.intent_candidates?.map(t => t.action), controls: out.next_actions.map(t => t.target_id),
      next: packet.next_tasks.length, conditional: packet.conditional_tasks.length };
  });
  return { state, injections };
}

function verifiedRuns() {
  const dir = new URL('../device/hierarchy/shadow-runs/', import.meta.url);
  return readdirSync(dir).filter(d => d.startsWith('run-')).sort().map(d => {
    const { records, delay_ms } = JSON.parse(readFileSync(new URL(d + '/results.json', dir)));
    const verified = records.filter(r => r.audit.verified);
    const outcomes = verified.map(r => {
      const frame = r.frames.at(-1);
      assert.equal(r.packet.schema_version, 1, 'Historical device action checks require a v1 receipt');
      const packet = readAgent2(toAgent2(r.packet), frame, { enabled: true, nowMs: r.arrivalMs, deadlineMs: r.targetMs });
      const top = r.packet.next_actions[0];
      const hit = top?.target_id === r.actual.target_id && top?.type === r.actual.type;
      assert.equal(!!packet && hit, !!r.scores.timely_top1);
      return { receipt: [...repaired.prepare(r.frames).state.facts.values()].some(f => f.hit),
        answered: !!top, hit, ready: !!packet, timely: !!packet && hit };
    });
    return { engines: [...new Set(verified.map(r => r.engine_version))], delay_ms, n: verified.length,
      ...Object.fromEntries(Object.keys(outcomes[0]).map(k => [k, count(outcomes, r => r[k])])) };
  });
}

const after = probe(repaired);
assert.deepEqual(after.state.refresh.live, []);
assert.deepEqual(after.state.interleave.threads, [1,1,1,4,4,1,1,1]);
assert.deepEqual(after.state.correction.threads, [1,1,3,null,3,1,1,1]);
for (const row of after.injections.slice(0, 2)) {
  assert.deepEqual(row.verbs, ['create']);
  assert.deepEqual(row.controls, ['n1']);
}
assert.equal(after.injections[2].verbs.length, 2);
assert.equal(after.injections[2].next, 0);
assert.equal(after.injections[2].conditional, 1);
console.log(JSON.stringify({ trials, diagnostic, before: probe(pre), after,
  ...(process.argv.includes('--device') && { device: verifiedRuns() }) }, null, 2));
