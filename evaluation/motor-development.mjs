// Select a gesture baseline without any scored package or episode in the dev data.
import { amexSource, publicPrefixes, unseenApps } from './prefixes.mjs';
const { all, images } = amexSource();
const used = new Set([...publicPrefixes(), ...unseenApps()].flatMap(c => c.frames.map(f => f.context.foreground_app_id)));
const kinds = { TAP: 'tap', SWIPE: 'swipe', TYPE: 'edit', PRESS_ENTER: 'enter', PRESS_BACK: 'back', PRESS_HOME: 'home' };
const rows = [];
for (const steps of all) {
  const app = steps.at(-1).app;
  if (used.has(app) || steps.some(s => images.has(s.image)) || steps.length < 9 ||
      steps.at(-1).action !== 'TASK_COMPLETE') continue;
  const seq = steps.slice(steps.findLastIndex(s => s.app !== app) + 1, -1).map(s => kinds[s.action]);
  if (seq.length >= 4 && seq.every(Boolean)) rows.push({ app, seq });
}
const apps = new Set(rows.map(x => x.app));
const freq = values => Object.entries(Object.groupBy(values, x => x))
  .map(([type, list]) => [type, list.length]).sort((a, b) => b[1] - a[1])[0];
const hits = [0, 0, 0, 0];
let n = 0, accepted = 0, correct = 0;
for (const app of apps) {
  const train = rows.filter(r => r.app !== app).flatMap(r => r.seq.slice(1).map((next, i) => [r.seq[i], next]));
  const majority = freq(train.map(x => x[1]))[0];
  const transitions = new Map(Object.entries(Object.groupBy(train, x => x[0]))
    .map(([type, points]) => [type, freq(points.map(x => x[1]))[0]]));
  for (const row of rows.filter(r => r.app === app)) {
    for (let i = 2; i < row.seq.length; i++) {
      const prefix = row.seq.slice(0, i), last = prefix.at(-1);
      const [mode, count] = freq(prefix);
      const guesses = [majority, last, mode, transitions.get(last) ?? majority];
      n++;
      guesses.forEach((type, j) => { hits[j] += Number(type === row.seq[i]); });
      if (count >= 2 && count * 2 > prefix.length) {
        accepted++;
        correct += Number(mode === row.seq[i]);
      }
    }
  }
}
console.log(JSON.stringify({ episodes: rows.length, apps: apps.size, n, hits, accepted, correct }));
