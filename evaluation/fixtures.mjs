// Online regression of the original scripts, including their optional short memories.
// These scripts are known to the project and do not measure generalization.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { primaryCases } from '../tests/fixtures/cases.mjs';
import { extraCases } from '../tests/fixtures/cases-extra.mjs';
import { holdoutCases } from '../tests/fixtures/holdout.mjs';

const scripts = [...primaryCases, ...extraCases, ...holdoutCases];
const path = new URL('cache/trajectory-v10/fixtures.jsonl', import.meta.url);
const rows = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const versions = { v9: './cache/trajectory-v10/7a08db6', final: './cache/trajectory-v10/89fc257', release: './cache/trajectory-v10/b1fa15b' };
for (const [i, { id, frames, memory, gold }] of scripts.entries()) {
  const trials = Object.entries(versions);
  for (const [version, base] of i % 2 ? trials.reverse() : trials) {
    if (rows.some(row => row.id === id && row.version === version)) continue;
    assert.ok(process.argv.includes('--live'), 'Missing results. Use --live for online regression.');
    const { predict } = await import(base + '/demo/engine.mjs');
    const { toAgent2, readAgent2 } = await import(base + '/demo/agent2.mjs');
    const { output, error, latency_ms } = await predict(frames, memory, undefined, { timeoutMs: 15000 });
    const packet = readAgent2(toAgent2(output), frames.at(-1), { enabled: true, nowMs: 1, deadlineMs: 2 });
    assert.ok(packet);
    const task = packet.current_task, next = packet.next_tasks[0];
    const hit = a => !!gold.action && a?.type === gold.action.type && a.target_id === gold.action.target_id;
    const row = { version, id, error: !!error, latency_ms,
      task: (task?.type ?? null) === gold.task_type, stage: (task?.stage ?? null) === gold.stage,
      primary: (packet.intent?.type ?? null) === gold.intent, needed: !!gold.action,
      top1: hit(output.next_actions[0]), top3: output.next_actions.some(hit),
      timely: hit(output.next_actions[0]) && latency_ms < gold.observed_delay_ms,
      no_action: !gold.action && !output.next_actions.length,
      later: !!gold.next_task_type, resume: gold.transition === 'resume',
      transition: !!next && next.type === gold.next_task_type && next.transition === gold.transition,
      no_task: !gold.next_task_type && !next };
    appendFileSync(path, JSON.stringify(row) + '\n');
    rows.push(row);
  }
}
assert.equal(rows.length, scripts.length * Object.keys(versions).length);
for (const version of Object.keys(versions)) {
  const subset = rows.filter(row => row.version === version);
  const count = fn => subset.filter(r => !r.error && fn(r)).length;
  const counts = Object.fromEntries(Object.keys(subset[0]).filter(k => typeof subset[0][k] === 'boolean')
    .map(k => [k, ['error','needed','later','resume'].includes(k) ? subset.filter(r => r[k]).length : count(r => r[k])]));
  console.log(JSON.stringify({ version, n: subset.length, ...counts, resumed: count(r => r.resume && r.transition) }));
}
