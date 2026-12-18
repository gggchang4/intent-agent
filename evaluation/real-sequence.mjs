import fs from 'node:fs';
import {join} from 'node:path';
import {openingClock} from '../demo/app-visits.mjs';

const hour = 3_600_000;
const stride = 25 * hour;
const epoch = Date.UTC(2026,0,1);
const order = new Intl.Collator('en',{numeric:true});
const children = dir => fs.readdirSync(dir,{withFileTypes:true})
  .filter(e => e.isDirectory()).map(e => e.name).sort(order.compare);

// Partition the original sessions, including desktop-only ones. Filtering
// before this split changes the test boundary for single-recording users.
export function partition(blocks){
  const total=blocks.flatMap(b=>b.sessions).length;
  const cut=blocks.length===1?Math.floor(.6*total):
    blocks.slice(0,Math.max(1,Math.floor(.6*blocks.length))).flatMap(b=>b.sessions).length;
  return {cut,total};
}

// Input is one session after the overlay bridge. Keep original indices
// so A → home → A cannot borrow a screen from the second A.
export function applicationIndices(visits){
  const indices=[],opening=openingClock();
  for(const [i,{app,t}] of visits.entries())if(opening({app,t,s:0}))indices.push(i);
  return indices;
}

// Some recordings are wrapped in an extra directory. Never follow directory
// links, and stop descending as soon as the two metadata logs are found.
function recordings(dir) {
  const names = new Set(fs.readdirSync(dir,{withFileTypes:true}).filter(e => e.isFile()).map(e => e.name));
  if (names.has('foreground_samples.jsonl') && names.has('page_observations.jsonl')) return [dir];
  return children(dir).flatMap(name => recordings(join(dir,name)));
}

function log(dir,name) {
  return fs.readFileSync(join(dir,name+'.jsonl'),'utf8').replace(/^\uFEFF/,'')
    .split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
}

// Resolve only existing regular files inside a recording. The layout itself
// is never opened. Neither its path nor the bundle belongs in reports.
function pages(dir) {
  const folders = new Set(children(dir)), files = new Map(), result = [];
  for (const p of log(dir,'page_observations')) {
    const {start_elapsed_ms:start,end_elapsed_ms:end,layout} = p;
    if (p.exit_code !== 0 || p.error || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end < start || end >= stride || typeof layout !== 'string') continue;
    const parts = layout.split(/[\\/]/);
    if (!parts.length || parts.length > 2 || !parts.every(k => /^[\w.-]+$/.test(k) && k!=='.' && k!=='..')) continue;
    const name = parts.pop(), folder = parts[0];
    if (!name.endsWith('.json') || (folder && !folders.has(folder))) continue;
    const base = folder ? join(dir,folder) : dir;
    if (!files.has(base)) files.set(base,new Set(fs.readdirSync(base,{withFileTypes:true})
      .filter(e => e.isFile()).map(e => e.name)));
    if (files.get(base).has(name)) result.push({start,end,file:join(base,name)});
  }
  return result.sort((a,b) => a.start-b.start);
}

function intervals(dir) {
  const spans = [];
  for (const {elapsed_ms:t,state,bundle} of log(dir,'foreground_samples')) {
    const prev = spans.at(-1);
    if (!Number.isSafeInteger(t) || t < 0 || t >= stride || (prev && t <= prev.last))
      throw Error('Invalid monotonic sampling time');
    const kind = state === 'app' && typeof bundle === 'string' && bundle.trim() ? 'app' :
      state === 'home' ? 'home' : ['system','system_overlay'].includes(state) ? 'overlay' : 'break';
    const app = kind === 'app' ? bundle : null;
    if (prev && prev.kind === kind && prev.app === app) prev.last = t;
    else spans.push({kind,app,t,last:t});
  }
  return spans;
}

function timeline(dir,anchor,alias,{bridgeMs,appsOnly}) {
  const spans = intervals(dir), captures = pages(dir), sessions = [];
  let session, cursor = 0;
  for (const [i,span] of spans.entries()) {
    const {kind,app:bundle,t,last} = span;
    const end = spans[i+1]?.t ?? last+1;
    if (kind === 'overlay' && end-t <= bridgeMs) continue;
    if (kind === 'break' || kind === 'overlay') {
      session = null;
      continue;
    }
    if (kind === 'home' && appsOnly) continue;
    if (!session) {
      session = [];
      sessions.push(session);
    }
    const app = kind === 'home' ? 'home' : alias(bundle);
    let visit = session.at(-1);
    if (visit?.app !== app) {
      visit = {app,t:anchor+t,last:anchor+last,views:[]};
      session.push(visit);
    } else visit.last = anchor+last;
    if (kind === 'home') continue;
    // Bind on each original visible span, even when visits merge over an
    // overlay. Captures crossing a boundary cannot be used on either side.
    while (cursor < captures.length && captures[cursor].start < end) {
      const page = captures[cursor++];
      if (page.start < t || page.end >= end) continue;
      // Internal lookup keys stay out of object spreads, logs and JSON.
      visit.views.push(Object.defineProperties({at:anchor+page.end},{
        file:{value:page.file},bundle:{value:bundle}
      }));
    }
  }
  for (const visit of sessions.flat()) visit.views.sort((a,b) => a.at-b.at);
  return {sessions};
}

export function streams(root,{bridgeMs=5000,appsOnly=false,onRecording}={}) {
  if (!Number.isSafeInteger(bridgeMs) || bridgeMs < 0) throw Error('Invalid overlay threshold');
  const names = new Map();
  function alias(bundle) {
    if (!names.has(bundle)) names.set(bundle,'app'+(names.size+1));
    return names.get(bundle);
  }
  try {
    const base = fs.realpathSync(root);
    return children(base).map((name,i) => ({
      user:'u'+(i+1),
      blocks:recordings(join(base,name)).map((dir,j) => {
        const anchor=epoch+j*stride;
        const block=timeline(dir,anchor,alias,{bridgeMs,appsOnly});
        onRecording?.(block,dir,anchor);
        return block;
      })
    })).filter(u => u.blocks.length);
  } catch {
    // Filesystem and JSON parse errors may contain private paths or text.
    throw Error('无法读取采集记录，请检查目录、日志格式和单调时间');
  }
}
