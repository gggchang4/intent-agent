// Each predictor is scoped to one user and one task, with confirmed outcomes only.
const HISTORY_LIMIT = 128;
const RECENCY_DECAY = .8;

export function fixedApplicable({support, total, recent}) {
  return support >= 4 && support / total >= .65 && recent >= .65;
}

class Counts {
  constructor(source) {
    this.n = source?.n ?? 0;
    this.freq = new Map(source?.freq);
  }
  add(label) {
    this.n++;
    this.freq.set(label, this.count(label) + 1);
  }
  count(label) {
    return this.freq.get(label) ?? 0;
  }
  rank() {
    return [...this.freq.keys()].sort((a, b) => this.count(b) - this.count(a) || a.localeCompare(b));
  }
}

export function population(examples) {
  const all = new Counts();
  const contexts = new Map();
  for (const {key, y} of examples) {
    all.add(y);
    if (!contexts.has(key)) contexts.set(key, new Counts());
    contexts.get(key).add(y);
  }

  // Four entries allow one exclusion. Unknown queries share the same fallback.
  const fallback = all.rank().slice(0, 4);
  const cache = new Map([[all, fallback]]);
  return ({key, exclude}) => {
    const table = contexts.get(key) ?? all;
    if (!cache.has(table)) {
      const ranked = table.rank().slice(0, 4);
      cache.set(table, [...new Set([...ranked, ...fallback])]);
    }
    return {
      top: cache.get(table).filter(label => label !== exclude).slice(0, 3),
      share: label => table.count(label) / (table.n || 1),
      count: table.n
    };
  };
}

function recentShare(tail) {
  const recent = new Map();
  let weight = 1, total = 0;
  for (const label of tail) {
    recent.set(label, (recent.get(label) ?? 0) + weight);
    total += weight;
    weight *= RECENCY_DECAY;
  }
  return label => (recent.get(label) ?? 0) / total;
}

function mostFrequent(counts, ratio, exclude) {
  let best;
  for (const [label, n] of counts.freq) {
    if (label === exclude) continue;
    if (best === undefined || n > counts.count(best) ||
        (n === counts.count(best) && ratio(label) > ratio(best))) best = label;
  }
  return best;
}

export function userSequence(prior, snapshot) {
  const contexts = new Map(snapshot);
  return {
    fork: () => userSequence(prior, contexts),
    observe({key}, y) {
      // Copy only this context. Sibling forks retain the preceding counts and tail.
      const before = contexts.get(key);
      const counts = new Counts(before?.counts);
      counts.add(y);
      const tail = [y, ...(before?.tail.slice(0, HISTORY_LIMIT - 1) ?? [])];
      contexts.set(key, {counts, tail});
    },
    propose(input) {
      const {top, share, count} = prior(input);
      const state = contexts.get(input.key);
      if (!state) return {base:top, personal:top, evidence:null};
      const {counts, tail} = state;
      const ratio = recentShare(tail);
      const best = mostFrequent(counts, ratio, input.exclude);
      if (best === undefined) return {base:top, personal:top, evidence:null};
      const first = top[0];
      return {
        base: top,
        personal: [best, ...top.filter(y => y !== best)].slice(0, 3),
        evidence: {
          total: counts.n, support: counts.count(best), recent: ratio(best),
          rival: counts.count(first), recentRival: ratio(first),
          priorMargin: share(first) - share(best), priorN: count
        }
      };
    }
  };
}
