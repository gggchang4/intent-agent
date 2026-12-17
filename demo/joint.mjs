import {candidates, combine, normalize, ranked, shrink, total} from './distribution.mjs';
import {observe, recognize, validObservation} from './recognizer.mjs';

// Preserve the public entry points used by the demo and offline evaluators.
export {classify, fitRecognizer, observe} from './recognizer.mjs';

// Snapshot once per stream. Forks reuse the checked policy, never the caller's object.
function snapshotPolicy(config) {
  const policy = {...config};
  const check = (key, value, max = Infinity) => {
    if (!Number.isFinite(value) || value < 0 || value > max) throw Error('invalid intent policy: ' + key);
  };
  if (!Number.isSafeInteger(policy.width) || policy.width < 1) throw Error('invalid intent policy: width');
  for (const key of ['appStrength', 'local', 'power', 'strength', 'confidence']) check(key, policy[key]);
  check('coverage', policy.coverage ?? 0, 1);
  check('anchor', policy.anchor, 1);
  check('decay', policy.decay, 1);

  if (policy.next) {
    const next = {...policy.next};
    check('next.recent', next.recent);
    check('next.app', next.app);
    if (next.app) check('next.appStrength', next.appStrength);
    if (next.recent) {
      if (!Number.isFinite(next.halfLife) || next.halfLife <= 0) throw Error('invalid intent policy: next.halfLife');
      if (next.hourRadius !== null) check('next.hourRadius', next.hourRadius, 12);
    }
    policy.next = next;
  }
  return policy;
}

// Replace rows instead of mutating them. Forks can then share all unmodified rows.
function update(table, key, posterior, weight, clock, decay) {
  if (!weight) return;
  const before = table.get(key);
  const counts = new Map();
  if (before) combine(counts, before.counts, decay ** (clock - before.at));
  combine(counts, posterior, weight);
  table.set(key, {counts, at: clock});
}

function retrieve(table, key, prior, clock, decay, strength) {
  const row = table.get(key);
  if (!row) return prior;
  const remaining = Math.max(1e-9, decay ** (clock - row.at));
  return shrink(row.counts, prior, strength / remaining);
}

function hourKey(o, policy) {
  if (policy.hourRadius === null) return 0;
  const hour = Math.floor(o.t / 3_600_000);
  return ((hour % 24) + 24) % 24;
}

// The current event closes the previous transition in the same session.
// The recent profile includes the current event, even at a session boundary.
function remember(memory, previous, current, clock, policy) {
  const {o, mass, weight} = current;
  if (!weight) return;
  if (previous?.weight) {
    const confidence = previous.weight * weight;
    for (const [label, probability] of previous.mass) {
      update(memory.edges, label, mass, probability * confidence, clock, policy.decay);
    }
    if (policy.anchor || policy.next?.app) {
      update(memory.apps, previous.o.app, mass, confidence, clock, policy.decay);
    }
  }
  const next = policy.next;
  if (next?.recent) {
    update(memory.hours, hourKey(o, next), mass, weight, clock, 2 ** (-1 / next.halfLife));
  }
}

// Only this transition forecast feeds the following recognition.
function predictTransition(model, memory, current, clock, policy) {
  const forecast = new Map();
  const {decay, strength, anchor} = policy;
  for (const [label, probability] of current.mass) {
    const row = retrieve(memory.edges, label, model.transition(label), clock, decay, strength);
    combine(forecast, row, probability * (1 - anchor));
  }
  if (anchor) {
    const app = current.o.app;
    const row = retrieve(memory.apps, app, model.appTransition(app), clock, decay, strength);
    combine(forecast, row, anchor);
  }
  return forecast;
}

function rankNext(base, model, memory, o, clock, policy) {
  if (!policy.next || policy.personal === false) return base;
  const {recent, app, halfLife, hourRadius, appStrength} = policy.next;
  const scores = new Map(base);
  if (recent) {
    const profile = new Map();
    const now = hourKey(o, policy.next);
    for (const [hour, row] of memory.hours) {
      const distance = Math.abs(hour - now);
      if (hourRadius !== null && Math.min(distance, 24 - distance) > hourRadius) continue;
      combine(profile, row.counts, 2 ** ((row.at - clock) / halfLife));
    }
    if (total(profile) > 0) combine(scores, normalize(profile), recent);
  }
  if (app) {
    const prior = model.appTransition(o.app);
    const conditional = retrieve(memory.apps, o.app, prior, clock, policy.decay, appStrength);
    combine(scores, conditional, app);
  }
  return normalize(scores);
}

// A flat distribution must not turn its alphabetical tie-break into a habit.
function writeWeight(best, size, policy) {
  let weight = best[0][1] ** policy.confidence;
  if (size <= 1) return weight;
  const k = best.length < size ? best.length : 1;
  let mass = 0;
  for (let i = 0; i < k; i++) mass += best[i][1];
  const floor = k / size;
  const evidence = (mass - floor) / (1 - floor);
  if (evidence <= 1e-12) return 0;
  if (policy.coverage > 0) weight *= Math.min(1, evidence / policy.coverage);
  return weight;
}

function fixedDistribution(model, scores) {
  if (!Array.isArray(scores) || !scores.length) throw Error('invalid estimate');
  const fixed = new Map();
  for (const entry of scores) {
    const {label, score} = entry ?? {};
    if (!model.prior.has(label) || !Number.isFinite(score) || score <= 0 || score > 1) {
      throw Error('invalid estimate');
    }
    if (fixed.has(label)) throw Error('invalid mass');
    fixed.set(label, score);
  }
  if (total(fixed) > 1 + 1e-9) throw Error('invalid mass');
  return fixed;
}

function createStream(model, policy, state) {
  let {last, clock = 0} = state;
  const source = policy.personal === false ? {} : state;
  const memory = {
    edges: new Map(source.edges),
    apps: new Map(source.apps),
    hours: new Map(source.hours)
  };

  function step(input, {fixed, confirmed = false, emit = true} = {}) {
    const o = observe(input ?? {});
    if (!validObservation(o)) throw Error('Expected an app, timestamp and session');
    if (last && o.t <= last.o.t) throw Error('expected a new ordered observation');
    const previous = last?.o.s === o.s ? last : null;
    const live = fixed ?? recognize(model, o, previous, policy);
    const sorted = ranked(live, Math.max(3, policy.width));
    const best = sorted.slice(0, policy.width);
    const mass = normalize(new Map(best));
    const weight = policy.personal === false ? 0 : confirmed ? 1 : writeWeight(best, model.prior.size, policy);
    const current = {o, mass, weight};

    clock++;
    remember(memory, previous, current, clock, policy);
    const forecast = predictTransition(model, memory, current, clock, policy);
    last = {o, mass, weight, forecast};
    if (!emit) return;
    const output = rankNext(forecast, model, memory, o, clock, policy);
    return {current: candidates(sorted), next: candidates(ranked(output)), memory_weight: weight};
  }

  return {
    advance: o => step(o),
    roll: o => step(o, {emit: false}),
    // These supervised and counterfactual paths are only exposed to offline replay.
    holdCurrent: (o, scores) => step(o, {fixed: fixedDistribution(model, scores)}),
    confirm(o, label) {
      if (typeof label !== 'string' || !label) throw Error('verified label required');
      return step(o, {fixed: new Map([[label, 1]]), confirmed: true});
    },
    fork: () => createStream(model, policy, {last, clock, ...memory})
  };
}

export function jointStream(model, config, state = {}) {
  return createStream(model, snapshotPolicy(config), state);
}
