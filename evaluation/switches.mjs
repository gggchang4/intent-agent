// Local replay only. No semantic labels or app directory enter the forecast.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { appVisits } from './cache/trajectory-v10/7a08db6/demo/app-visits.mjs';
import { forecast as old } from './cache/trajectory-v10/7a08db6/demo/engine.mjs';
import { forecast } from './cache/trajectory-v10/b1fa15b/demo/engine.mjs';
import * as before from './cache/trajectory-v10/7a08db6/demo/agent2.mjs';
import * as after from './cache/trajectory-v10/b1fa15b/demo/agent2.mjs';
import { pct } from './metrics.mjs';

// The old V9/V10 report includes a switch-time distribution that V11 does
// not deliver. --v11 adds only its actual app picks and projection timings.
const v11 = process.argv.includes('--v11') && {
  forecast: (await import('../demo/engine.mjs')).forecast,
  agent: await import('../demo/agent2.mjs')
};
const timingRuns = {};
// Time local inference + projection against observed visit gaps. This is offline replay.
function measure(key, run, agent, frames, foregroundHistory, next, gap) {
  const row = timingRuns[key] ??= { elapsed: [], answered: 0, timely: 0, hit: 0, wrong: 0, late: 0 };
  const start = performance.now();
  const packet = run(frames, { foregroundHistory });
  const message = agent.toAgent2(packet);
  const read = agent.readAgent2(message, frames.at(-1), {
    enabled: true, nowMs: performance.now(), deadlineMs: start + gap
  });
  row.elapsed.push(performance.now() - start);
  const current = key === 'v11';
  const top = current ? packet.next_app.app_ids[0] : packet.foreground_forecast.destinations[0]?.app_id;
  if (top) {
    row.answered++;
    const accepted = current ? read?.next_app.app_ids[0] : read?.app_forecast?.destinations[0]?.app_id;
    if (!accepted) row.late++;
    else {
      row.timely++;
      if (accepted === next) row.hit++;
      else row.wrong++;
    }
  }
  return current ? packet.next_app : packet.foreground_forecast;
}

const logs = readFileSync(new URL('cache/lsapp.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
const summary = {}, users = new Set();
let different = 0, by30 = 0, probability = 0, brier = 0;
const errors = [];

function count(name, id, known, prior, current, cold, latest) {
  const row = summary[name] ??= { n: 0, in_pool: 0, v9: 0, v10: 0, top3: 0, no_memory: 0,
    ...(v11 && { v11: 0, v11_top3: 0 }) };
  row.n++;
  row.in_pool += Number(known);
  row.v9 += Number(prior.destinations[0]?.app_id === id);
  row.v10 += Number(current.destinations[0]?.app_id === id);
  row.top3 += Number(current.destinations.some(d => d.app_id === id));
  row.no_memory += Number(cold.destinations[0]?.app_id === id);
  if (v11) {
    row.v11 += Number(latest.app_ids[0] === id);
    row.v11_top3 += Number(latest.app_ids.includes(id));
  }
}

for (const { user, events } of logs) {
  const visits = [...appVisits(events)];
  const indices = visits.map((v, i) => i).filter(i => visits[i + 1]?.s === visits[i].s).slice(-10);
  for (const i of indices) {
    const { s, t } = visits[i];
    const start = visits.findIndex(v => v.s === s);
    const foregroundHistory = visits.slice(Math.max(0, start - 256), start)
      .map(v => ({ ...v, s: String(v.s), user_ref: user }));
    const frames = visits.slice(Math.max(start, i - 31), i + 1).map((v, seq) => ({
      schema_version: 1, session: String(s), seq: seq + 1, revision: 1, kind: 'state_change',
      event_at: new Date(v.t).toISOString(), available_at: new Date(v.t).toISOString(),
      action: null, current_view: null, system_actions: [], context: { user_ref: user, foreground_app_id: v.app }
    }));
    const next = visits[i + 1].app, gap = visits[i + 1].t - t;
    const a = measure('v9', old, before, frames, foregroundHistory, next, gap);
    const b = measure('v10', forecast, after, frames, foregroundHistory, next, gap);
    const cold = forecast(frames).foreground_forecast;
    const latest = v11 && measure('v11', v11.forecast, v11.agent, frames, foregroundHistory, next, gap);
    if (!isDeepStrictEqual(a, b)) different++;
    users.add(user);
    const known = foregroundHistory.some(v => v.app === next) ||
      frames.some(f => f.context.foreground_app_id === next);
    const flags = ['all', i === start ? 'no_source' : visits[i - 1].app === next ? 'return' : 'third',
      known ? 'seen' : 'missing', foregroundHistory.length === 0 ? 'cold' :
        foregroundHistory.length < 20 ? 'sparse' : 'history'];
    if (!visits.slice(0, i + 1).some(v => v.app === next)) flags.push('first_use');
    for (const name of flags) count(name, next, known, a, b, cold, latest);
    if (b.timing) {
      errors.push(Math.abs(b.timing.median_remaining_ms - gap));
      const actual = Number(gap <= 30000);
      const p = b.timing.cdf.find(row => row.seconds === 30).probability;
      by30 += actual;
      probability += p;
      brier += (p - actual) ** 2;
    }
  }
}
const timed = errors.length;
const timing = { timed, by30, expected_by30: Math.round(probability), brier: +(brier / timed).toFixed(4),
  median_abs_error_ms: errors.sort((a, b) => a - b)[Math.floor(timed / 2)],
  mean_abs_error_ms: Math.round(errors.reduce((a, b) => a + b, 0) / timed) };
for (const row of Object.values(timingRuns)) {
  row.p50_ms = +pct(row.elapsed, .5).toFixed(3);
  row.p95_ms = +pct(row.elapsed, .95).toFixed(3);
  delete row.elapsed;
}
console.log(JSON.stringify({ users: users.size, different, timing, timingRuns, summary }, null, 2));
