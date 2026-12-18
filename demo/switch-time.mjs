import {openingClock} from './app-stream.mjs';
import {isApp} from './app-visits.mjs';

// Only completed intervals between different apps in the same session.
// Desktop time counts towards the gap. Polls and returns over the desktop
// do not reset the clock. Session ends have no label.
export function* switchGaps(events) {
  const opening = openingClock();
  for (const event of events) {
    const visit = opening(event);
    if (!visit || visit.from === null) continue;
    if (!Number.isSafeInteger(visit.gap)) throw Error('Invalid switch interval');
    yield {app:visit.from, gapMs:visit.gap};
  }
}

function upperBound(values, limit) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (values[mid] <= limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function horizons(values) {
  if (!Array.isArray(values) || !values.length) throw Error('Missing horizons in seconds');
  let previous = 0;
  for (const seconds of values) {
    if (!Number.isFinite(seconds) || seconds <= previous || !Number.isSafeInteger(seconds * 1000)) {
      throw Error('Expected increasing positive horizons in seconds');
    }
    previous = seconds;
  }
  return values.slice();
}

export function fitSwitchTime(trainUsers, {horizonsSec = [5,15,30,60], priorStrength = 20} = {}) {
  const defaults = horizons(horizonsSec);
  if (!Number.isFinite(priorStrength) || priorStrength <= 0 || priorStrength > Number.MAX_SAFE_INTEGER) {
    throw Error('Invalid prior strength');
  }
  const all = [], byApp = new Map();
  for (const {events} of trainUsers) {
    for (const {app, gapMs} of switchGaps(events)) {
      all.push(gapMs);
      if (!byApp.has(app)) byApp.set(app, []);
      byApp.get(app).push(gapMs);
    }
  }
  const numeric = (a,b) => a-b;
  all.sort(numeric);
  for (const times of byApp.values()) times.sort(numeric);

  function estimate(times, {ageMs = 0, horizonsSec} = {}) {
    if (!Number.isSafeInteger(ageMs) || ageMs < 0) throw Error('Invalid ageMs');
    const thresholds = horizonsSec === undefined ? defaults : horizons(horizonsSec);
    const appStart = upperBound(times, ageMs), globalStart = upperBound(all, ageMs);
    const appSupport = times.length - appStart, globalSupport = all.length - globalStart;
    if (!globalSupport) return null;

    // Smooth the distribution of complete intervals first, then condition on
    // T > age. The same prior thus applies at every age, including unseen apps.
    const mass = (local, global) => appSupport ? local * all.length + priorStrength * global : global;
    const total = mass(appSupport, globalSupport);
    const cdfAt = t => mass(upperBound(times,t)-appStart, upperBound(all,t)-globalStart) / total;
    let lo = globalStart, hi = all.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (cdfAt(all[mid]) >= .5) hi = mid;
      else lo = mid + 1;
    }
    return {
      given_next_in_session:true, age_ms:ageMs, app_support:appSupport, global_support:globalSupport,
      cdf:thresholds.map(seconds => ({seconds, probability:cdfAt(ageMs + seconds * 1000)})),
      median_remaining_ms:all[lo] - ageMs
    };
  }

  return {
    predict(options) {
      const app = options?.app;
      if (typeof app !== 'string' || !app.trim()) throw Error('Invalid app ID');
      if (!isApp(app)) return null;
      return estimate(byApp.get(app.trim()) ?? [], options);
    },
    predictGlobal:options => estimate([], options)
  };
}
