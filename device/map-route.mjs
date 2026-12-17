import {readFile} from 'node:fs/promises';
import {connect,apps} from './bridge.mjs';
import {screen,makeFrame,probe} from './probe.mjs';
const d=connect();
export const details={搜周边:'nearby_search',收藏:'favorite',分享:'open_share_panel',导航:'start_navigation',路线:'view_routes',电话:'call_store',门票:'tickets',酒店:'hotel_search',美食:'food_search',地铁站:'metro_search',停车场:'parking_search',景点:'attraction_search'};
try{
 const prev=JSON.parse(await readFile(new URL('results/01-map-select.json',import.meta.url)));
 if(!prev.audit.verified) throw Error('未见前序操作的完成证据');
 const o=await d.observe();
 if(!o.elements.some(e=>e.text==='故宫博物院')) throw Error('地点未核实');
 const entries=o.elements.filter(n=>Object.hasOwn(details,n.text) && n.role==='Text' && n.bounds[1]>=1200 &&
   n.bounds[3]<o.viewport[1]).map(node=>({node,label:node.text,op:details[node.text],object:'故宫博物院',objectType:'景点'}));
 const view=screen(o,'map','景点详情',entries);
 const route=entries.find(e=>e.label==='路线');
 if(!route || route.node.bounds[1]<o.viewport[1]*.84) throw Error('非详情页底部的路线控件');
 const frames=[...prev.frames,makeFrame('usb-map',2,view,prev.gold.action,prev.audit.tap_at)];
 const plan={id:'02-map-route',title:'高德 · 从景点详情查看路线',task:'place_lookup',intent:'check_route',
   label:'路线',delay:1800,verification:'路线页出现至少两种出行方式'};
 const {after}=await probe(d,view,frames,plan,o=>o.app===apps.map &&
    new Set(o.elements.filter(e=>['驾车','公交','步行','骑行','公交地铁','公共交通','打车'].includes(e.text)).map(e=>e.text)).size>=2,1100);
 console.log(after.app,after.elements.filter(e=>/^(故宫博物院|驾车|公交|打车|步行|骑行|摩托|骑行导航|开始导航|导航|公交地铁|更多|全部|火车|骑车|换乘少|地铁优先|时间短|出行偏好|路线偏好|其他|推荐|详情|地图|收藏|分享|叫车|我的位置|去这里|起点|输入起点|确定)$/.test(e.text)).slice(0,32).map(e=>[e.text,e.bounds.join(',')]));
}finally{d.close()}
