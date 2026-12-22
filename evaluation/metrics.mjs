export const count = (rows, fn) => rows.filter(fn).length;
export const sum = (rows, fn) => rows.reduce((n, r) => n + fn(r), 0);
export const pct = (rows, p) => rows.slice().sort((a, b) => a - b)[Math.ceil(rows.length * p) - 1];
export const round = x => Math.round(x * 100) / 100;

// Paired bootstrap by application (public) or world (scripted), in percentage points.
export function delta(rows, before, measure, test = 'v10') {
  const old = new Map(rows.filter(r => r.version === before).map(r => [r.id, r]));
  const pairs = rows.filter(r => r.version === test && old.has(r.id))
    .map(r => ({ group: r.group, d: Number(!!measure(r)) - Number(!!measure(old.get(r.id))) }));
  if (!pairs.length) return;
  const blocks = Object.values(Object.groupBy(pairs, p => p.group)).map(group => [sum(group, p => p.d), group.length]);
  let seed = 81237;
  const boot = Array.from({ length: 5000 }, () => {
    let score = 0, n = 0;
    for (let i = 0; i < blocks.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const [diff, length] = blocks[Math.floor(seed / 2 ** 32 * blocks.length)];
      score += diff;
      n += length;
    }
    return round(100 * score / n);
  });
  return { n: pairs.length, wins: count(pairs, r => r.d > 0), losses: count(pairs, r => r.d < 0),
    points: round(100 * sum(pairs, r => r.d) / pairs.length), interval: [pct(boot, .025), pct(boot, .975)] };
}


export function goals(rows) {
  const groups = Object.values(Object.groupBy(rows, r => r.goals.slice().sort().join('/')));
  const hit = r => !r.error && r.goals.includes(r.verb);
  const emitted = r => !r.error && !!r.verb;
  const answers = count(rows, emitted), correct = count(rows, hit), errors = count(rows, r => r.error);
  const classes = new Set(rows.flatMap(r => emitted(r) ? [...r.goals, r.verb] : r.goals));
  const perVerb = [...classes].sort().map(verb => {
    const supported = rows.filter(r => r.goals.includes(verb));
    const weight = sample => sum(sample, r => 1 / r.goals.length);
    const predicted = rows.filter(r => emitted(r) && r.verb === verb);
    return { verb, n: supported.length, accepted: count(supported, hit), weight: weight(supported),
      weighted_hits: weight(supported.filter(hit)), predicted: predicted.length, exact: count(predicted, hit),
      answered: count(supported, emitted), errors: count(supported, r => r.error) };
  });
  const mean = (items, fn) => items.length ? round(100 * sum(items, fn) / items.length) : null;
  return { n: rows.length, answers, correct, wrong: answers - correct, abstain: rows.length - errors - answers, errors,
    precision: answers ? round(100 * correct / answers) : null, coverage: mean(rows, r => Number(emitted(r))),
    macro: mean(perVerb.filter(t => t.weight > 0), t => t.weighted_hits / t.weight), macro_set: mean(groups, g => count(g, hit) / g.length),
    perVerb };
}
