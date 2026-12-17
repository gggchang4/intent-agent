import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cleanVideoFrames,videoCards} from './video-cards.mjs';

const load=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8'));
const app='yylx.danmaku.bili';
const videoKeys=view=>Object.keys(view.targets).filter(k=>view.targets[k].operation==='open_video');
const card=(y,key,title)=>[
  {role:'Row',clickable:true,bounds:[0,y,400,y+130]},
  {role:'Image',bounds:[12,y+12,192,y+115]},
  {role:'Text',ref:key,text:title,bounds:[202,y+12,355,y+40]},
  {role:'Text',ref:key+'-name',text:'创作者',bounds:[224,y+74,365,y+93]},
  {role:'Text',ref:key+'-stats',text:'1 万播放',bounds:[224,y+95,361,y+110]}
];

test('按卡片位置保留同名短标题和真实节点，排除副行、无封面的入口和屏外控件',()=>{
  const first=card(130,'a','短片'),second=card(260,'b','短片');
  const o={app,viewport:[400,600],elements:[
    ...second,...first,first[0],...card(390,'c','无封面').filter(n=>n.role!=='Image'),
    ...card(520,'d','缺标题').filter(n=>n.ref!=='d'),...card(650,'e','屏外')
  ]};
  const nodes=videoCards(o);
  assert.deepEqual(nodes.map(n=>n.ref),['a','b']);
  assert.equal(nodes[0],first[2]);
  assert.equal(nodes[1],second[2]);
  const zoom=1.75;
  const scaled={app,viewport:o.viewport.map(x=>x*zoom),
    elements:o.elements.map(n=>({...n,bounds:n.bounds.map(x=>x*zoom)}))};
  assert.deepEqual(videoCards(scaled).map(n=>n.ref),['a','b']);
});

test('不采信其他应用、联系方式或未提供点击区域的文本',()=>{
  const o={app,viewport:[400,800],elements:[
    ...card(0,'a','短片').filter(n=>n.role!=='Row'),
    ...card(130,'b','联系 test@example.invalid'),...card(260,'c','电话 000-0000-0000')
  ]};
  assert.deepEqual(videoCards(o),[]);
  assert.deepEqual(videoCards({...o,app:'other',elements:card(0,'d','短片')}),[]);
});

test('真机两帧只按各自的预点击几何取标题，保留过滤项与原始控件 ID',()=>{
  const original=load('results/06-bili-play.json').frames;
  const before=structuredClone(original);
  const frames=cleanVideoFrames(original);
  assert.deepEqual(frames[0],original[0]);
  assert.deepEqual(original,before);
  assert.deepEqual(cleanVideoFrames(frames),frames);
  const expected=[['k58','k83','k114','k144','k169'],['k58','k83','k108','k133','k158','k182']];
  const geometry=load('video-geometry.json');
  for (const [i,frame] of frames.slice(1).entries()) {
    const v=frame.current_view, initial=original[i+1].current_view;
    assert.deepEqual(videoKeys(v),expected[i]);
    assert.equal(Object.keys(v.targets).length,11+expected[i].length);
    assert.deepEqual(new Set(Object.keys(v.entities)),new Set(Object.values(v.targets).map(t=>t.entity_ref)));
    for (const [key,target] of Object.entries(v.targets)) assert.deepEqual(target,initial.targets[key]);
    const layout=geometry[v.id];
    const o={app,viewport:[1316,2832],elements:[
      ...layout.rows.map(bounds=>({role:'Row',clickable:true,bounds})),
      ...layout.covers.map(bounds=>({role:'Image',bounds})),
      ...Object.entries(layout.texts).map(([ref,bounds])=>({role:'Text',ref,bounds,text:'同名内容'}))
    ]};
    assert.deepEqual(videoCards(o).map(n=>n.ref),expected[i]);
  }
  assert.deepEqual(cleanVideoFrames(load('results/05-bili-sort.json').frames),frames.slice(0,2));
});

test('没有对应几何或应用变化时不凭名称、序号猜测过滤结果',()=>{
  const frames=load('results/05-bili-sort.json').frames;
  const view=frames.at(-1).current_view;
  view.app_id='other';
  assert.deepEqual(cleanVideoFrames(frames),frames);
  view.app_id=app;
  view.id='unmatched';
  assert.deepEqual(cleanVideoFrames(frames),frames);
});
