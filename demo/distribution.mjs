// Distributions use Map<label, number>. Only the destination is mutated.
export function increment(counts, label, amount = 1) {
  counts.set(label, (counts.get(label) ?? 0) + amount);
}

export function total(counts) {
  let sum = 0;
  for (const value of counts.values()) sum += value;
  return sum;
}

export function combine(destination, source, weight) {
  if (weight > 0) {
    for (const [label, value] of source) increment(destination, label, value * weight);
  }
  return destination;
}

export function normalize(counts) {
  const sum = total(counts);
  if (!Number.isFinite(sum) || sum <= 0) throw Error('empty distribution or invalid mass');
  for (const [label, value] of counts) counts.set(label, value / sum);
  return counts;
}

// Treat the prior as a fixed number of pseudo-observations.
export function shrink(counts, prior, strength) {
  if (!counts?.size) return prior;
  return normalize(combine(new Map(counts), prior, strength));
}

// Only keep the best few entries. The label resolves exact score ties.
export function ranked(distribution, limit = 3) {
  const top = [];
  for (const entry of distribution) {
    const [label, score] = entry;
    let i = top.length;
    if (i === limit && score < top[i - 1][1]) continue;
    while (i > 0) {
      const [other, otherScore] = top[i - 1];
      if (otherScore > score || (otherScore === score && other.localeCompare(label) <= 0)) break;
      i--;
    }
    if (i < limit) top.splice(i, 0, entry);
    if (top.length > limit) top.pop();
  }
  return top;
}

export const candidates = entries => entries.map(([label, score]) => ({label, score}));
