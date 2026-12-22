// Local replay only. No semantic labels or app directory enter the forecast.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { appVisits } from './cache/trajectory-v10/7a08db6/demo/app-visits.mjs';
import { forecast as old } from './cache/trajectory-v10/7a08db6/demo/engine.mjs';
import { forecast } from '../demo/engine.mjs';

const logs = readFileSync(new URL('cache/lsapp.jsonl', import.meta.url), 'utf8').trim().split('\n').map(JSON.parse);
const summary = {}, users = new Set();
let different = 0, timed = 0, error = 0;

function count(name, id, known, prior, current, cold) {
  const row = summary[name] ??= { n: 0, in_pool: 0, v9: 0, v10: 0, top3: 0, no_memory: 0 };
  row.n++;
  row.in_pool += Number(known);
  row.v9 += Number(prior.destinations[0]?.app_id === id);
  row.v10 += Number(current.destinations[0]?.app_id === id);
  row.top3 += Number(current.destinations.some(d => d.app_id === id));
  row.no_memory += Number(cold.destinations[0]?.app_id === id);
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
    const a = old(frames, { foregroundHistory }).foreground_forecast;
    const b = forecast(frames, { foregroundHistory }).foreground_forecast;
    const cold = forecast(frames).foreground_forecast;
    if (!isDeepStrictEqual(a, b)) different++;
    const next = visits[i + 1].app;
    users.add(user);
    const known = foregroundHistory.some(v => v.app === next) ||
      frames.some(f => f.context.foreground_app_id === next);
    const flags = ['all', i === start ? 'no_source' : visits[i - 1].app === next ? 'return' : 'third',
      known ? 'seen' : 'missing', foregroundHistory.length === 0 ? 'cold' :
        foregroundHistory.length < 20 ? 'sparse' : 'history'];
    if (!visits.slice(0, i + 1).some(v => v.app === next)) flags.push('first_use');
    for (const name of flags) count(name, next, known, a, b, cold);
    if (b.timing) {
      timed++;
      error += Math.abs(b.timing.median_remaining_ms - (visits[i + 1].t - t));
    }
  }
}
console.log(JSON.stringify({ users: users.size, different, timed, mean_abs_error_ms: Math.round(error / timed), summary }, null, 2));
