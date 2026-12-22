// The target coordinates are used only by locate(), after building the prefix.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { amexSource, digest, extendedMenu, frame } from './prefixes.mjs';

export const actions = { click: 'tap', scroll: 'swipe', input_text: 'edit', long_press: 'long_press',
  navigate_back: 'back', navigate_home: 'home' };

function locate(view, { x, y }) {
  const area = q => (q.r - q.l) * (q.b - q.t);
  const hits = view.controls.filter(q => (!q.actions || q.actions.includes('tap')) && q.l <= x && x < q.r && q.t <= y && y < q.b).sort((a,b) => area(a)-area(b));
  return !hits.length || hits[1] && area(hits[1]) === area(hits[0]) ? null : view.controls.indexOf(hits[0]);
}
const key = i => 'n' + (i + 1);
const label = node => node.tag + ' [' + [node.l,node.t,node.r,node.b].join(',') + ']';
function targets(view) {
  return Object.fromEntries(view.controls.map((c, i) => [key(i), { label: label(c), actions: c.actions ?? ['tap'] }]));
}

function clickPrefix({ actions: events, views }) {
  const i = events.findIndex((event,j) => j >= 2 && event.type === 'click' &&
    views[j].controls.length >= 2 && views[j].controls.length <= 40);
  if (i < 2 || i > 31 || !views[i].app) return;
  return cut({ actions: events, views }, i);
}

export function cut({ actions: events, views }, i) {
  const frames = views.slice(0, i+1).map((v, j) => {
    let action = null;
    if (j) {
      const a = events[j-1], prev = views[j-1];
      const index = a.type === 'click' ? locate(prev, a) : null;
      const type = actions[a.type] ?? a.type;
      action = { type, app_id: prev.app || 'unknown', match: 'hit_test', label: type };
      if (index !== null) Object.assign(action, { target_id: key(index), label: label(prev.controls[index]) });
    }
    return frame(j, v.app || 'unknown', null, action, {}, targets(v));
  });
  const index = events[i].type === 'click' ? locate(views[i], events[i]) : null;
  return { group: views[i].app, frames, gold: { control: index === null ? null : key(index) } };
}

function motorPrefix({ actions: events, views }) {
  const seq = events.map((a,i) => ({ type: actions[a.type], app: views[i].app })).filter(a => a.type);
  const i = Math.floor(seq.length / 2);
  if (i < 3 || i > 32 || !seq[i-1].app) return;
  const frames = seq.slice(0,i).map(({ app, type }, j) =>
    frame(j+1, 'app-' + digest(app).slice(0,12), null, { type, label: type }));
  extendedMenu(frames.at(-1));
  return { group: seq[i-1].app, frames, gold: { motor: seq[i].type } };
}

export function screens(kind) {
  const data = JSON.parse(readFileSync(new URL('./cache/trajectory-v10/android.json', import.meta.url)));
  assert.equal(digest(data),'435ecb7ab00ac50202a793cb9073a1d994cbb9d400910c1f56d845404f8d85da');
  const { all, seen } = amexSource();
  for (const episode of all) for (const step of episode) seen.add(step.app);
  const rows = [], ids = new Set(), counts = new Map();
  for (const row of data) {
    const sample = kind === 'tree' ? clickPrefix(row) : motorPrefix(row);
    if (!sample) continue;
    const { group, frames } = sample;
    const id = digest(frames).slice(0,12);
    if (ids.has(id) || counts.get(group) >= 3) continue;
    ids.add(id);
    counts.set(group, (counts.get(group) ?? 0) + 1);
    rows.push({ id, split: seen.has(group) ? 'overlap' : 'unseen', ...sample });
    if (rows.length === 80) break;
  }
  return rows;
}
