import {readFileSync} from 'node:fs';

const inside = ([l,t,r,b], [x,y,w,h]) => x>=l-1 && y>=t-1 && w<=r+1 && h<=b+1;
const width = b => b[2]-b[0];
const visualOrder = (a,b) => a.bounds[1]-b.bounds[1] || a.bounds[0]-b.bounds[0];

// 同一张卡片的标题、作者和播放量共用一个点击区域。只认封面右上方的标题。
function titles({rows,covers}, texts) {
  const found = new Set();
  for (const row of rows) {
    const cover = covers.find(b=>inside(row,b) && b[2]<=row[0]+width(row)*.65);
    if (!cover) continue;
    const match = texts.filter(({bounds:b})=>inside(row,b) && b[0]>=cover[2]-1 &&
      b[0]-cover[2]<=width(cover)*.12 && Math.abs(b[1]-cover[1])<=width(cover)*.12)
      .sort(visualOrder)[0];
    if (match) found.add(match);
  }
  return [...found].sort(visualOrder);
}

export function videoLayout(o) {
  const span = o.viewport[0];
  const rows = o.elements.filter(n=>n.role==='Row' && n.clickable && width(n.bounds)>=span*.65);
  const covers = o.elements.filter(n=>n.role==='Image' && width(n.bounds)>=span*.2);
  return {rows:rows.map(n=>n.bounds), covers:covers.map(n=>n.bounds)};
}

export function videoCards(o) {
  const app = 'yylx.danmaku.bili';
  if ((o.app && o.app!==app) || (o.focused_bundles && !o.focused_bundles.includes(app))) return [];
  const [w,h]=o.viewport;
  const texts=o.elements.filter(n=>n.role==='Text' && n.text?.trim() && n.ref &&
    inside([0,0,w,h],n.bounds) && n.bounds[3]>n.bounds[1] && width(n.bounds)>0);
  return titles(videoLayout(o),texts).filter(n=>!/(?:\d[ -]?){11}|[\w.+-]+@[\w.-]+\.[a-z]+/i.test(n.text));
}

let archive;
// 原始语义帧未保存坐标。按当时的观测 ID 复原卡片几何，绝不跨页借用控件 ID。
export function cleanVideoFrames(frames) {
  const result=structuredClone(frames);
  for (const frame of result) {
    const view=frame.current_view;
    if (view?.app_id!=='yylx.danmaku.bili') continue;
    archive ??= JSON.parse(readFileSync(new URL('video-geometry.json',import.meta.url),'utf8'));
    if (!Object.hasOwn(archive,view.id)) continue;
    const layout=archive[view.id];
    const cards=titles(layout,Object.entries(layout.texts).map(([ref,bounds])=>({ref,bounds})));
    const kept=new Set(cards.map(n=>n.ref));
    view.visible_order=cards.map(n=>n.ref).filter(k=>view.targets[k]?.operation==='open_video');
    const removed=new Set();
    for (const [key,t] of Object.entries(view.targets)) {
      if (t.operation==='open_video' && Object.hasOwn(layout.texts,key) && !kept.has(key)) {
        removed.add(t.entity_ref);
        delete view.targets[key];
      }
    }
    for (const t of Object.values(view.targets)) removed.delete(t.entity_ref);
    for (const ref of removed) delete view.entities[ref];
  }
  return result;
}
