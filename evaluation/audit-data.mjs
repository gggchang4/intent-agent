import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { amexSource, digest } from './prefixes.mjs';
import { actions, cut } from './screens.mjs';

const load = path => JSON.parse(readFileSync(new URL('./cache/' + path + 'android.json', import.meta.url)));
const domain = r => r.splits.includes('category_unseen');

export function holdout(extra = true) {
  const old = load('trajectory-v10/'), source = load('trajectory-fix/');
  assert.equal(digest(old), '435ecb7ab00ac50202a793cb9073a1d994cbb9d400910c1f56d845404f8d85da');
  const known = new Set(old.flatMap(r => r.views.map(v => v.app)));
  const { all, seen } = amexSource();
  for (const ep of all) for (const s of ep) seen.add(s.app);
  const rows = [];
  collect(source, 1, new Set());
  if (extra && rows.length < 48)
    collect(load('trajectory-fix/extra-'), 2, new Set(rows.map(r => r.group)));
  assert.equal(new Set(rows.map(c => c.id)).size, rows.length);
  return rows;

  function collect(episodes, batch, prior) {
    assert.equal(digest(episodes), batch === 1 ? '0182af8b864c2878e6fadbe8c1fdee9bc36a4e3a8750a3b3079bc2ace4ff618d'
      : '194f570b7f7ea09d80224148b46e5a71acfabd188df637798a9ccdf8cc423633');
    const counts = new Map();
    const pool = episodes.filter(r => domain(r) || r.splits.includes('task_unseen'))
      .sort((a, b) => Number(domain(b)) - Number(domain(a)) || a.id - b.id);
    for (const r of pool) {
      const indices = r.actions.slice(0, 31).flatMap((a, i) => {
        const { app, controls } = r.views[i];
        return i >= 2 && actions[a.type] && app && controls.length && controls.length <= 40 ? [i] : [];
      });
      if (indices.length < 2) continue;
      const ends = [indices[0], indices.at(-1)];
      const apps = ends.map(i => r.views[i].app);
      const group = apps[1];
      if (prior.has(group) || apps.some(app => known.has(app)) || counts.get(group) >= 4) continue;
      counts.set(group, (counts.get(group) ?? 0) + 1);
      for (const [index, i] of ends.entries()) {
        const { frames, gold } = cut(r, i);
        for (const f of frames) f.system_actions = ['back', 'home'];
        const phase = index ? 'late' : 'early';
        rows.push({ id: r.id + '-' + phase, episode: r.id, phase, batch, group, split: domain(r) ? 'domain' : 'task',
          novel: !apps.some(app => seen.has(app)), frames, gold: { ...gold, motor: actions[r.actions[i].type] } });
      }
      if (rows.length === 96) break;
    }
  }
}
