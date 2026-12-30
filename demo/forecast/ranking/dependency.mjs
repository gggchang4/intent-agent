import { normalizeScores } from '../stream.mjs';

// The statistical log-score is the offset. The route conditions the target
// application. A launcher never receives a logit of its own.
// The shipped policy has twelve features in this fixed order.
function features(app, from, decision) {
  const rank = decision?.order.indexOf(app);
  const target = decision?.target === app;
  return [
    app === from, rank === 0, rank === 1, rank === 2, target,
    target && decision.route === 'direct', target && decision.route === 'via_home',
    target && decision.need === 'resume', target && decision.need === 'handoff',
    target && ['object', 'request'].includes(decision.cue),
    target && decision.cue === 'control', target && decision.cue === 'activity'
  ];
}

export function scored(pool, from, decision, weights) {
  const values = pool.map(({ app_id, score }) => {
    const x = features(app_id, from, decision);
    if (weights.length !== x.length) throw Error('Mismatched destination policy');
    const offset = Math.log(Math.max(Number.MIN_VALUE, score));
    const z = x.reduce((s, v, i) => s + Number(v) * weights[i], offset);
    if (!Number.isFinite(z)) throw Error('Non-finite destination policy');
    return { app_id, score: z };
  });
  normalizeScores(values, Math.max(...values.map(row => row.score)));
  return values.sort((a, b) => b.score - a.score);
}

export function gated(pool, from, decision, weights) {
  const fallback = reason => ({ ranking: pool, reason });
  if (pool.length < 2) return fallback('no_alternative');
  if (decision?.reason !== 'valid') return fallback(decision?.reason ?? 'missing');
  if (decision.cue === 'none') return fallback('no_cue');
  const ranking = scored(pool, from, decision, weights);
  const first = ranking[0].app_id;
  const verified = ['direct', 'via_home'].includes(decision.route) &&
    first === decision.target && decision.cue !== 'activity';
  if (first !== pool[0].app_id && !verified) return fallback('unverified_route');
  return { ranking, reason: 'applied' };
}
