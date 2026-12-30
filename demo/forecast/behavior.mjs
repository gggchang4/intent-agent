import { category } from '../shared/capabilities.mjs';

// Rows have already passed the same owner, scene and receipt checks as control votes.
export function familyHistory(options, rows) {
  const sessions = new Map();
  for (const { behavior: b, session, at } of rows) {
    if (!b || !Array.isArray(b.offered) || !b.offered.includes(b.selected)) continue;
    const previous = sessions.get(session);
    if (!previous || previous.at < at) sessions.set(session, { ...b, at });
    else if (previous.at === at && previous.selected !== b.selected) previous.selected = null;
  }
  const recent = [...sessions.values()].sort((a, b) => b.at - a.at);
  const offers = new Set(options.filter(o => o.type === 'tap').map(category));
  const leaders = [];
  for (const type of offers) {
    if (type === 'other') continue;
    const votes = recent.filter(v => v.offered.includes(type));
    let weight = 0,
      positive = 0,
      support = 0;
    for (const [i, v] of votes.entries()) {
      const w = 0.8 ** i;
      weight += w;
      if (v.selected === type) {
        support++;
        positive += w;
      }
    }
    if (support >= 4 && support / votes.length >= 0.65 && positive / weight >= 0.65)
      leaders.push({ type, support, total: votes.length, recent_share: Number((positive / weight).toFixed(4)) });
  }
  return leaders.length === 1 ? leaders[0] : null;
}
