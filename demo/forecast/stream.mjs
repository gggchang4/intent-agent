// A non-app cutoff (e.g. the desktop) has no independent forecast.
export function mapStream(stream,project){
  const map=value=>value===null?null:project(value);
  return {
    advance:input=>map(stream.advance(input)),
    prime:events=>map(stream.prime(events))
  };
}

export const compareDestinations=(a,b)=>b.score-a.score||a.app_id.localeCompare(b.app_id);

// In-place softmax on a fresh, private score vector. Ordering is policy-specific.
export function normalizeScores(rows, peak) {
  let total = 0;
  for (const row of rows) {
    row.score = Math.exp(row.score - peak);
    total += row.score;
  }
  for (const row of rows) row.score /= total;
}
