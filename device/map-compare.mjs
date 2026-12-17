import {readFile} from 'node:fs/promises';
import {connect,apps} from './bridge.mjs';
import {screen,makeFrame,probe} from './probe.mjs';
const d=connect();
const modes=['驾车','打车','顺风车','公共交通','火车','飞机'];
const filters=['现在出发','偏好','高德推荐','仅看有票','出发时间','耗时短','高铁/动车','高铁动车','最早出发','最晚出发','最早到达','出发早','耗时最短','筛选','出发最早','价格最低','只看有票','中转','直达','推荐排序','出发早晚','发时早','直达优先','时间短','高铁','高铁/动车组'];
const modeNodes=o=>o.elements.filter(e=>e.role==='Text' && e.bounds[1]>375 && e.bounds[1]<510 && modes.includes(e.text));
const transit=o=>o.app===apps.map && o.elements.some(e=>e.text==='故宫博物院') && modeNodes(o).length>=3 &&
 o.elements.some(e=>e.text==='现在出发')&&o.elements.some(e=>e.text==='高德推荐')&&o.elements.some(e=>e.text==='公交');
const train=o=>o.app===apps.map && o.elements.some(e=>e.text==='故宫博物院') && modeNodes(o).some(e=>e.text==='火车') &&
 !o.elements.some(e=>e.text==='现在出发') && o.elements.some(e=>/^(?:[DGZTKC]\d{1,5}|筛选|中转|直达|出发早|高铁\/动车|高铁动车|发时早|出发最早|直达优先|火车票|车次)$/.test(e.text));
function page(o,caption){
 const choices=modeNodes(o).concat(o.elements.filter(e=>e.role==='Text'&&filters.includes(e.text)&&e.bounds[1]>515&&e.bounds[1]<1100));
 return screen(o,'map',caption,choices.map(node=>({node,label:node.text,op:modes.includes(node.text)?'route_option':'filter',
  object:'故宫博物院',objectType:'路线目的地'})));
}
try{
 const prev=JSON.parse(await readFile(new URL('results/10-direct.json',import.meta.url)));
 const o=await d.observe();
 if(!prev.audit.verified||!transit(o))throw Error('未能核实前序路线');
 const view=page(o,'路线规划 · 公共交通');
 const frames=[...prev.frames,makeFrame('usb-direct',2,view,prev.gold.action,prev.audit.tap_at)];
 const plan={id:'11-rail',title:'高德 · 比较火车方案',task:'route_planning',intent:'check_route',label:'火车',delay:1150,
   verification:'公共交通的出发筛选消失，出现火车班次或列车筛选控件'};
 const res=await probe(d,view,frames,plan,train,1200);
 console.log('火车界面',res.after.app,res.after.elements.filter(e=>filters.includes(e.text)).map(e=>e.text).slice(0,14));
}finally{d.close()}
