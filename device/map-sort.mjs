import {readFile} from 'node:fs/promises';
import {connect,apps} from './bridge.mjs';
import {screen,makeFrame,probe} from './probe.mjs';
const d=connect();
const modes=['火车','客车','飞机','骑行','步行','代驾','公共交通','驾车'];
const filters=['高级筛选','出发最早','耗时最短','价格最低'];
const durations=o=>o.elements.map(e=>/^(\d{1,2})(?:小时|时)(\d{0,2})分?$/.exec(e.text)).filter(Boolean).map(m=>Number(m[1])*60+Number(m[2]));
const rail=o=>o.app===apps.map && o.elements.some(e=>e.text==='故宫博物院') &&
 o.elements.some(e=>e.text==='火车') && o.elements.some(e=>e.text==='耗时最短');
const sorted=a=>a.length>1 && a.every((x,i)=>!i||a[i-1]<=x);
try{
 const prev=JSON.parse(await readFile(new URL('results/11-rail.json',import.meta.url)));
 const o=await d.observe(),before=durations(o);
 if(!prev.audit.verified||!rail(o)||sorted(before)||before.length<2)throw Error('列表未核实或已按耗时排序');
 const entries=o.elements.filter(e=>e.role==='Text'&& (modes.includes(e.text)&&e.bounds[1]>375&&e.bounds[1]<520 ||
  filters.includes(e.text)&&e.bounds[1]>o.viewport[1]*0.88)).map(node=>({node,label:node.text,
  op:modes.includes(node.text)?'route_option':'filter',object:'故宫博物院',objectType:'路线目的地'}));
 const view=screen(o,'map','路线规划 · 火车',entries);
 const frames=[...prev.frames,makeFrame('usb-direct',3,view,prev.gold.action,prev.audit.tap_at)];
 const plan={id:'12-sort',title:'高德 · 按行程耗时排序',task:'route_planning',intent:'check_route',
   label:'耗时最短',delay:1500,verification:'列车列表由耗时无序变为由短到长'};
 const res=await probe(d,view,frames,plan,a=>rail(a)&&sorted(durations(a)),950);
 console.log('耗时排序',sorted(before),sorted(durations(res.after)));
 if(res.after.app===apps.map) {await d.act('home');console.log('桌面已恢复',(await d.observe(650)).app===apps.home);}
}finally{d.close()}
