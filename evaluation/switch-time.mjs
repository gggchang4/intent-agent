import {readFileSync} from 'node:fs';
import {fitSwitchTime, switchGaps} from '../demo/switch-time.mjs';
import {openingClock} from '../demo/app-visits.mjs';
import {divide, hash} from './benchmark.mjs';

function loadLSApp() {
  const bytes = readFileSync(new URL('./cache/lsapp.jsonl', import.meta.url));
  const manifest = JSON.parse(readFileSync(new URL('./cache/manifest.json', import.meta.url), 'utf8'));
  if (hash(bytes) !== manifest.datasets.lsapp.sha256) throw Error('LSApp cache checksum mismatch');
  return divide('lsapp', bytes.toString('utf8').trim().split('\n').map(JSON.parse));
}

function losses() {
  let covered = 0, appSupported = 0, globalError = 0, appError = 0;
  const brier = [];
  function add(remaining, baseline, prediction) {
    covered++;
    if (prediction.app_support) appSupported++;
    globalError += Math.abs(baseline.median_remaining_ms - remaining);
    appError += Math.abs(prediction.median_remaining_ms - remaining);
    for (const [i,{seconds, probability}] of baseline.cdf.entries()) {
      const row = brier[i] ??= {seconds, hits:0, global:0, app:0};
      const hit = Number(remaining <= seconds * 1000);
      row.hits += hit;
      row.global += (probability - hit) ** 2;
      row.app += (prediction.cdf[i].probability - hit) ** 2;
    }
  }
  // Both losses use exactly the same supported events. Negative deltas improve.
  const paired = (global, app) => covered ? {
    global:global/covered, by_app:app/covered, delta:(app-global)/covered
  } : null;
  function summarize(n) {
    return {
      n, covered, coverage:n ? covered/n : null, app_supported:appSupported,
      mae_ms:paired(globalError, appError),
      brier:brier.map(({seconds,hits,global,app}) => ({
        seconds, observed:hits/covered, ...paired(global,app)
      }))
    };
  }
  return {add,summarize};
}

function evaluateAt(model, users, ageMs) {
  const baseline = model.predictGlobal({ageMs}), forecasts = new Map();
  let eligible = 0, n = 0;
  const score = losses();

  for (const {events} of users) {
    const start = n;
    for (const {app, gapMs} of switchGaps(events)) {
      if (gapMs <= ageMs) continue;
      n++;
      if (!baseline) continue;
      if (!forecasts.has(app)) forecasts.set(app, model.predict({app, ageMs}));
      const prediction = forecasts.get(app);
      if (prediction) score.add(gapMs - ageMs, baseline, prediction);
    }
    if (n > start) eligible++;
  }
  return {age_ms:ageMs, users:eligible, ...score.summarize(n)};
}

const historyLimit = 4096, minGlobalSupport = 20;

// Replay foregroundForecast at the instant of a known app change. The first
// visit in each session has unknown age. Both baselines use only this user's
// earlier sessions, so the whole current session shares one frozen model.
function evaluatePersonal(users, options) {
  let n = 0, knownAge = 0, eligible = 0, coveredUsers = 0;
  const score = losses();
  for (const {events} of users) {
    const before = n;
    let covered = false;
    for (let start = 0, end; start < events.length; start = end) {
      const session = events[start];
      end = start + 1;
      while (end < events.length && events[end].s === session.s) end++;
      let model, baseline, known = false;
      const opening = openingClock();
      for (let i = start; i < end; i++) {
        const visit = opening(events[i]);
        if (!visit) continue;
        const {from:app,gap:gapMs} = visit;
        if (app === null) {
          known = false;
          continue;
        }
        n++;
        if (!known) {
          known = true;
          continue;
        }
        knownAge++;
        if (!model) {
          const earlier = events.slice(Math.max(0,start-historyLimit),start)
            .filter(e => e.s !== session.s && e.t < session.t);
          model = fitSwitchTime([{events:earlier}], options);
          baseline = model.predictGlobal();
        }
        if (!baseline || baseline.global_support < minGlobalSupport) continue;
        score.add(gapMs, baseline, model.predict({app}));
        covered = true;
      }
    }
    if (n > before) eligible++;
    if (covered) coveredUsers++;
  }
  const results = score.summarize(n);
  return {
    age_ms:0, users:eligible, covered_users:coveredUsers, known_age:knownAge,
    coverage_known_age:knownAge ? results.covered/knownAge : null, ...results
  };
}

export function evaluateSwitchTime({train,dev,test} = loadLSApp(),
  {agesMs = [0,15000,30000], priorStrength = 20, horizonsSec} = {}) {
  const ids = new Set();
  for (const split of [train,dev,test]) {
    for (const {user} of split) {
      if (user == null || ids.has(user)) throw Error('Missing or duplicate user');
      ids.add(user);
    }
  }
  const options = {priorStrength, horizonsSec};
  const model = fitSwitchTime(train, options);
  const evaluate = users => agesMs.map(ageMs => evaluateAt(model, users, ageMs));
  return {
    given_next_in_session:true, prior_strength:priorStrength,
    train:{users:train.length, n:model.predictGlobal()?.global_support ?? 0},
    dev:evaluate(dev), test:evaluate(test),
    personal:{history_limit:historyLimit, min_global_support:minGlobalSupport,
      dev:evaluatePersonal(dev, options), test:evaluatePersonal(test, options)}
  };
}

if (import.meta.main) console.log(JSON.stringify(evaluateSwitchTime(), null, 2));
