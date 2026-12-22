// Read a bounded prefix of Google's public GZIP TFRecord. No screenshots or input text are saved.
// Wire fields: tensorflow/core/example/{example,feature}.proto, android_env/proto/a11y/*.proto.
import { createGunzip, constants } from 'node:zlib';
import { Readable } from 'node:stream';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { digest } from './prefixes.mjs';

const supplement = process.argv.includes('--supplement');
const holdout = supplement || process.argv.includes('--holdout');
const file = name => (supplement ? 'extra-' : '') + name + '.json';
const root = 'https://storage.googleapis.com/gresearch/android_control/';
const url = root + 'android_control-0000' + (supplement ? 2 : Number(holdout)) + '-of-00020';
const bytesTotal = supplement ? 2524501320 : holdout ? 2381590403 : 2492987829;
const cache = new URL(holdout ? 'cache/trajectory-fix/' : 'cache/trajectory-v10/', import.meta.url);
mkdirSync(cache, { recursive: true });
const block = 16 * 1024 ** 2;
async function* compressed() {
  for (let pos = 0; pos < (holdout ? 112 : 40) * block; pos += block) {
    for (let attempt = 1; ; attempt++) {
      try {
        const range = pos + '-' + (pos + block - 1);
        const r = await fetch(url, { headers: { range: 'bytes=' + range }, signal: AbortSignal.timeout(90000) });
        assert.equal(r.headers.get('content-range'), 'bytes ' + range + '/' + bytesTotal);
        const chunk = Buffer.from(await r.arrayBuffer());
        assert.equal(chunk.length, block);
        yield chunk;
        break;
      } catch (e) { if (attempt === 6) throw e; }
    }
  }
}

async function* examples() {
  const stream = Readable.from(compressed(), { highWaterMark: 1 });
  const gzip = createGunzip({ finishFlush: constants.Z_SYNC_FLUSH, chunkSize: 512 * 1024 });
  stream.on('error', err => gzip.destroy(err));
  let bytes = Buffer.alloc(0);
  try {
    for await (const chunk of stream.pipe(gzip)) {
      bytes = Buffer.concat([bytes, chunk]);
      while (bytes.length >= 12) {
        const len = Number(bytes.readBigUInt64LE());
        if (bytes.length < len + 16) break;
        yield bytes.subarray(12, 12 + len);
        bytes = bytes.subarray(16 + len);
      }
    }
  } finally { stream.destroy(); }
}

// Only project the integer and length-delimited fields used below. Skip unrelated buffers.
function fields(bytes, select) {
  let i = 0;
  function integer() {
    let v = 0;
    for (let shift = 0; shift < 70 && i < bytes.length; shift += 7) {
      const b = bytes[i++];
      if (shift < 32) v |= (b & 127) << shift;
      if (b < 128) return v;
    }
    throw Error('Broken varint');
  }
  const out = {};
  while (i < bytes.length) {
    const tag = integer(), key = tag >>> 3, wire = tag & 7;
    let value;
    if (wire === 0) value = integer();
    else if (wire === 2) {
      const size = integer();
      assert.ok(size >= 0 && i + size <= bytes.length);
      value = bytes.subarray(i, i + size);
      i += size;
    } else if (wire === 1 || wire === 5) { i += wire === 1 ? 8 : 4; continue; }
    else throw Error('Bad wire type');
    if (select.includes(key)) (out[key] ??= []).push(value);
  }
  return out;
}
const list = (bytes, key) => bytes ? fields(bytes, [key])[key] ?? [] : [];
const first = (bytes, key) => list(bytes, key)[0];
const name = (v, fallback) => typeof v === 'string' && /^[A-Za-z][\w.]{0,80}$/.test(v) ? v : fallback;

function view(forest) {
  const apps = list(forest, 1).map(w => fields(w, [6,8,11])).filter(w => w[6]?.[0] === 1);
  const active = apps.find(w => w[8]?.[0] === 1) ?? (apps.length === 1 ? apps[0] : null);
  const items = list(active?.[11]?.[0], 1);
  const app = name(first(items[0], 6)?.toString(), null);
  const controls = [];
  for (const node of items) {
    const f = fields(node, [2,3,10,14,15,16,19,20,21,23]);
    if (!f[16]?.[0] || f[20]?.[0] || !f[23]?.[0] || !f[2]) continue;
    const actions = [f[14]?.[0] && 'tap', f[15]?.[0] && 'edit', f[19]?.[0] && 'long_press',
      f[21]?.[0] && 'swipe'].filter(Boolean);
    if (!actions.length || (!holdout && !f[14]?.[0])) continue;
    const rect = fields(f[2][0], [1,2,3,4]);
    const [l,t,r,b] = [1,2,3,4].map(k => rect[k]?.[0] ?? 0);
    if (r <= l || b <= t) continue;
    const tag = name(f[10]?.[0].toString().split('/').at(-1), null);
    const role = name(f[3]?.[0].toString().split('.').at(-1), 'control');
    controls.push({ tag: tag ?? role, l,t,r,b, ...(holdout && { actions }) });
  }
  return { app, controls };
}

const records = [];
const splits = holdout && JSON.parse(readFileSync(new URL('test_subsplits.json', cache)));
const instructions = {};
if (holdout) assert.deepEqual(['category_unseen','task_unseen'].map(k => splits[k].length), [700,803]);
for await (const bytes of examples()) {
  const row = {};
  const entries = list(first(bytes, 1), 1);
  if (holdout) {
    const feature = k => first(entries.find(e => first(e, 1).toString() === k), 2);
    const packed = first(first(feature('episode_id'), 3), 1);
    row.id = first(Buffer.concat([Buffer.of(8), packed]), 1);
    row.splits = Object.keys(splits).filter(k => splits[k].includes(row.id));
    // Kept outside the inference dataset for one-time blinded annotation.
    if (row.splits.some(k => k === 'category_unseen' || k === 'task_unseen')) {
      instructions[row.id] = first(first(feature('goal'), 1), 1).toString()
        .replace(/\S+@\S+|https?:\/\/\S+|[\d\- ]{6,}/g, '[redacted]');
    }
  }
  for (const entry of entries) {
    const key = first(entry, 1).toString();
    if (!['actions','accessibility_trees'].includes(key)) continue;
    const items = list(first(first(entry, 2), 1), 1);
    if (key === 'actions') row.actions = items.map(item => {
      const { action_type: type, x, y } = JSON.parse(item);
      return { type, x, y };
    });
    else row.views = items.map(view);
  }
  assert.equal(row.views.length, row.actions.length + 1);
  records.push(row);
  if (records.length % 50 === 0 || records.length === 1)
    console.log(records.length, 'episodes', Object.keys(instructions).length, 'eligible');
  if (records.length === (holdout ? 512 : 160)) break;
}
assert.ok(records.some(r => r.views.some(v => v.controls.length > 1)), 'No clickable nodes');
if (holdout) {
  assert.equal(new Set(records.map(r => r.id)).size, records.length);
  writeFileSync(new URL(file('instructions'), cache), JSON.stringify(instructions));
}
writeFileSync(new URL(file('android'), cache), JSON.stringify(records));
console.log(records.length, digest(records));
