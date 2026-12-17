import {candidates, combine, increment, normalize, ranked, shrink} from './distribution.mjs';

const HALF_HOUR = 30 * 60_000;
const TIME_SLOT = 4 * 60 * 60_000;

// Keep the online observation independent of labels and post-event annotations.
export const observe = ({app, t, s}) => ({app, t, s});

export function validObservation(o) {
  return typeof o?.app === 'string' && o.app.trim().length > 0 &&
    Number.isSafeInteger(o.t) && (typeof o.s === 'string' || Number.isFinite(o.s));
}

function changeType(o, previous) {
  if (!previous || previous.s !== o.s) return 'start';
  const action = o.app === previous.app ? 'repeat' : 'switch';
  return action + (o.t - previous.t <= HALF_HOUR ? '_short' : '_long');
}

function features(o, previous) {
  const slot = Math.floor(o.t / TIME_SLOT) % 6;
  const change = changeType(o, previous);
  return {slot, change, appSlot: o.app + '@' + slot, appChange: o.app + '@' + change};
}

function row(table, key) {
  if (!table.has(key)) table.set(key, new Map());
  return table.get(key);
}

function smoothRows(table, prior, strength) {
  for (const [key, counts] of table) table.set(key, shrink(counts, prior, strength));
}

// Only population distributions are shared between users. Cache entries are
// bounded by cacheSize, and previously unseen apps use the time prior directly.
function buildEmission({byApp, bySlot, byAppSlot, byAppChange}, prior, cacheSize) {
  const cache = new Map();
  smoothRows(bySlot, prior, 100);
  return (o, previous, {appStrength, local}) => {
    const {slot, appSlot, appChange} = features(o, previous);
    const time = bySlot.get(slot) ?? prior;
    if (!byApp.has(o.app)) return new Map(time);

    const key = JSON.stringify([appSlot, appChange, appStrength, local]);
    let result = cache.get(key);
    if (!result) {
      const app = shrink(byApp.get(o.app), time, appStrength);
      result = app;
      if (local) {
        result = new Map();
        combine(result, shrink(byAppSlot.get(appSlot), app, local), .5);
        combine(result, shrink(byAppChange.get(appChange), app, local), .5);
      }
      if (cacheSize > 0) {
        if (cache.size >= cacheSize) cache.delete(cache.keys().next().value);
        cache.set(key, result);
      }
    }
    return new Map(result);
  };
}

export function fitRecognizer(train, {cacheSize = 2048} = {}) {
  const all = new Map();
  const byApp = new Map(), bySlot = new Map(), byAppSlot = new Map(), byAppChange = new Map();
  const transitions = new Map(), appNext = new Map();
  const contexts = new Map(), incoming = new Map();

  for (const {events} of train) {
    let previous;
    for (const event of events) {
      if (!validObservation(event) || typeof event.y !== 'string' || !event.y ||
          (previous && previous.t >= event.t)) throw Error('invalid training event');
      const {app, y} = event;
      const {slot, change, appSlot, appChange} = features(event, previous);
      increment(all, y);
      increment(row(byApp, app), y);
      increment(row(bySlot, slot), y);
      increment(row(byAppSlot, appSlot), y);
      increment(row(byAppChange, appChange), y);
      if (change !== 'start') {
        increment(row(transitions, previous.y), y);
        increment(row(appNext, previous.app), y);
        increment(row(contexts, change), y);
        increment(row(row(incoming, change), previous.y), y);
      }
      previous = event;
    }
  }

  const prior = normalize(all);
  for (const table of [transitions, appNext, contexts]) smoothRows(table, prior, 5);
  for (const [change, table] of incoming) smoothRows(table, contexts.get(change), 12);
  return {
    prior,
    transition: label => transitions.get(label) ?? prior,
    appTransition: app => appNext.get(app) ?? prior,
    emission: buildEmission({byApp, bySlot, byAppSlot, byAppChange}, prior, cacheSize),
    incoming(o, previous) {
      const change = changeType(o, previous.o);
      const baseline = contexts.get(change) ?? prior;
      const conditional = incoming.get(change);
      const likelihood = new Map();
      for (const [label, p] of previous.mass) combine(likelihood, conditional?.get(label) ?? baseline, p);
      return {baseline, likelihood};
    }
  };
}

// Compare the personal and contextual forecasts against their respective priors.
export function recognize(model, o, previous, config) {
  const emission = model.emission(o, previous?.o, config);
  if (!previous || !config.power) return emission;
  const result = new Map();
  const {baseline, likelihood} = model.incoming(o, previous);
  for (const [label, p] of emission) {
    const personal = (previous.forecast.get(label) ?? 0) / (model.prior.get(label) ?? 1);
    const contextual = (likelihood.get(label) ?? 0) / (baseline.get(label) ?? 1);
    const ratio = .35 * personal + .65 * contextual;
    result.set(label, p * Math.max(.25, Math.min(4, ratio)) ** config.power);
  }
  return normalize(result);
}

export function classify(model, config, o, previous) {
  return candidates(ranked(model.emission(observe(o), previous && observe(previous), config)));
}
