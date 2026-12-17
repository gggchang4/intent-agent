import {readFileSync} from 'node:fs';
import {assign,hash} from './benchmark.mjs';

// Hash the full cache, but decode only user headers until the split is known.
// prepare.py writes one compact object per line with "events" as its last field.
export function forecastData(id,split,read = readFileSync) {
  if (!['lsapp','act2','fingertip'].includes(id) || !['dev','test'].includes(split)) {
    throw Error('Unknown task or split');
  }
  const manifest = JSON.parse(read(new URL('./cache/manifest.json',import.meta.url),'utf8'));
  const bytes = read(new URL('./cache/'+id+'.jsonl',import.meta.url));
  const sourceHash = hash(bytes);
  if (sourceHash !== manifest.datasets?.[id]?.sha256) throw Error('Dataset changed: '+id);
  const headers = [], lines = [];
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(10,start);
    const end = newline < 0 ? bytes.length : newline;
    const line = bytes.subarray(start,end);
    const head = line.indexOf(',"events":');
    if (head < 0) throw Error('Missing event list: '+id);
    headers.push(JSON.parse(line.toString('utf8',0,head)+'}'));
    lines.push(line);
    start = end + 1;
  }
  const plan = assign(id,headers);
  const users = key => lines.filter((_,i) => plan.get(headers[i].user) === key)
    .map(line => JSON.parse(line.toString('utf8')));
  return {sourceHash, train:users('train'), users:users(split)};
}
