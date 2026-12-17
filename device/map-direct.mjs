import {connect,apps} from './bridge.mjs';
import {visible,screen,makeFrame,probe,ts} from './probe.mjs';
const d=connect();
const query='故宫博物院';
const labels=['故宫博物院','故宫博物院-午门','故宫博物院-神武门','故宫博物院附近酒店','路线','搜周边','搜索','深度搜索'];
try{
 const o=await d.observe();
 if(o.app!==apps.map || !o.elements.some(e=>e.role==='TextInput'&&e.text===query))throw Error('当前不在指定查询结果页');
 const all=visible(o,labels).filter(e=>e.bounds[1]<o.viewport[1]*.61 && e.role==='Text');
 const pois=all.filter(e=>e.text.startsWith(query));
 const entries=all.map(node=>{
  const label=node.text, y=node.bounds[1];
  const parent=pois.find(p=>Math.abs(p.bounds[1]-y)<112);
  const op=label==='路线'?'view_routes':label==='搜周边'?'nearby_search':label.startsWith(query)?'open_place':'search';
  return {node,label,object:parent?.text??query,op,objectType:'地点'};
 });
 const view=screen(o,'map','搜索建议',entries);
 const at=process.env.HDC_BACK_TIME;
 if(!at || !Number.isFinite(Date.parse(at)) || Date.now()-Date.parse(at)>6e5)throw Error("需提供本次从详情返回的 HDC 操作时间");
 const frame=makeFrame('usb-direct',1,view,{app_id:apps.map,window:'map_main',view:'detail',type:'back',
  label:'返回',region:query,match:'hdc_action'},at);
 const plan={id:'10-direct',title:'高德 · 从搜索建议直接查路线',task:'place_lookup',intent:'check_route',
   label:'路线',entity:query,delay:950,verification:'进入故宫博物院路线页，可见起点与出行方式'};
 const {after}=await probe(d,view,[frame],plan,o=>o.app===apps.map &&
  o.elements.some(e=>e.text===query)&&o.elements.some(e=>['我的位置','输入起点'].includes(e.text)) &&
  o.elements.some(e=>['公共交通','驾车','步行','打车'].includes(e.text)),1150);
 console.log(after.app,after.elements.filter(e=>/^(故宫博物院|驾车|公交|打车|步行|公共交通|推荐|开始导航|火车|飞机|换乘少|地铁优先|时间短|公交地铁|出行偏好|详情|地图|收藏|分享|叫车|我的位置|去这里|起点|输入起点|确定|出发时间|综合排序|普通列车|动车|高铁|火车票|机票|费用少|耗时短|跨城|时间|最早出发|高铁优先|公交优先|出行方式|综合推荐|少换乘|全部|方案|火车优先|出行建议|地铁|大巴|汽车|长途|汽车票)$/.test(e.text)).slice(0,28).map(e=>[e.text,e.role,e.bounds.join(',')]));
}finally{d.close()}
