import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {videoLayout} from './video-cards.mjs';

const root=new URL('results/',import.meta.url);
const views=new Map();
for (const file of readdirSync(root).filter(f=>f.endsWith('.json'))) {
  const {frames}=JSON.parse(readFileSync(new URL(file,root),'utf8'));
  for (const {current_view:v} of frames) {
    if (v?.app_id!=='yylx.danmaku.bili') continue;
    const keys=Object.keys(v.targets).filter(k=>v.targets[k].operation==='open_video');
    if (keys.length) views.set(v.id,keys);
  }
}

const table={};
const base=join(process.env.TEMP,'a1-usb-test-1216','runs');
for (const dir of readdirSync(base).sort()) {
  const log=readFileSync(join(base,dir,'events.jsonl'),'utf8');
  for (const line of log.split(/\r?\n/).filter(Boolean)) {
    const event=JSON.parse(line);
    if (event.kind!=='observation') continue;
    const o=event.data.observation, id=o.id.slice(0,10);
    if (!views.has(id) || !o.focused_bundles.includes('yylx.danmaku.bili')) continue;
    const texts={};
    for (const n of o.elements.filter(n=>n.role==='Text')) {
      const key='k'+n.ref.split(':').at(-1);
      if (views.get(id).includes(key)) texts[key]=n.bounds;
    }
    if (Object.hasOwn(table,id) || views.get(id).length!==Object.keys(texts).length)
      throw Error('控件几何未能唯一匹配');
    table[id]={...videoLayout(o),texts};
  }
}
if (!views.size || views.size!==Object.keys(table).length) throw Error('缺少原始观测');
writeFileSync(new URL('video-geometry.json',import.meta.url),JSON.stringify(table)+'\n');
