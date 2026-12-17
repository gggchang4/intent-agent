import {readFile,writeFile} from 'node:fs/promises';
import {connect,apps} from './bridge.mjs';
import {screen,makeFrame,probe,ts} from './probe.mjs';
const d=connect();
try{
 const file=new URL('results/02-map-route.json',import.meta.url);
 const prev=JSON.parse(await readFile(file));
 const o=await d.observe();
 const proof=['故宫博物院','驾车','公共交通','开始导航'];
 if(o.app!==apps.map || !proof.every(label=>o.elements.some(e=>e.text===label)))throw Error('未确认当前路线页');
 if (!prev.audit.verified){
   prev.audit.recheck={at:ts(),observed:proof,note:'原核验仅匹配公交和公交地铁，真机显示公共交通。重新读取同一页面核验。'};
   prev.audit.verified=true;
   await writeFile(file,JSON.stringify(prev,null,2)+'\n');
 }
 const tags=['驾车','打车','顺风车','公共交通','开始导航','未来用时','更多','详情','景点信息','随时问我','时间短'];
 const entries=o.elements.filter(e=>tags.includes(e.text) && e.role==='Text').map(node=>({
   node,label:node.text,object:'故宫博物院',objectType:'路线目的地',op:node.text==='开始导航'?'start_navigation':'route_option'}));
 const view=screen(o,'map','路线规划 · 驾车方案',entries);
 const frames=[...prev.frames,makeFrame('usb-map',3,view,prev.gold.action,prev.audit.tap_at)];
 const plan={id:'03-map-transit',title:'高德 · 比较公共交通方案',task:'route_planning',intent:'check_route',
    label:'公共交通',delay:1600,verification:'进入公共交通页面，驾车的开始导航按钮消失'};
 const {after}=await probe(d,view,frames,plan,o=>o.app===apps.map && o.elements.some(e=>e.text==='公共交通') &&
    !o.elements.some(e=>e.text==='开始导航'),1000);
 console.log(after.app,after.elements.filter(e=>/^(故宫博物院|驾车|公交|打车|步行|公共交通|推荐|开始导航|火车|飞机|换乘少|地铁优先|时间短|公交地铁|出行偏好|详情|地图|收藏|分享|叫车|我的位置|去这里|起点|输入起点|确定)$/.test(e.text)).map(e=>e.text));
}finally{d.close()}
