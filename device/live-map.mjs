import {connect,apps} from './bridge.mjs';
import {screen,makeFrame,probe,ts,visible} from './probe.mjs';
const query='颐和园',d=connect();
const details={搜周边:'nearby_search',收藏:'favorite',分享:'open_share_panel',导航:'start_navigation',路线:'view_routes',电话:'call_store',门票:'tickets',酒店:'hotel_search',美食:'food_search',地铁站:'metro_search',停车场:'parking_search',景点:'attraction_search'};
const map=o=>o.app===apps.map;
const has=(o,label)=>o.elements.some(e=>e.text===label);
const search=o=>map(o)&&o.elements.some(e=>e.role==='TextInput'&&e.text===query);
const detail=o=>map(o)&&has(o,query)&&!search(o)&&has(o,'分享')&&has(o,'路线');
const route=o=>map(o)&&has(o,query)&&has(o,'我的位置')&&['公共交通','驾车','火车','步行','打车'].filter(label=>has(o,label)).length>=2;
function suggestions(o){
 if(!search(o))throw Error('未确认搜索词');
 const labels=[query,query+'-佛香阁',query+'附近酒店',query+'门票购买建议','路线','搜周边','搜索','深度搜索'];
 const nodes=visible(o,labels).filter(e=>e.role==='Text'&&e.bounds[1]<o.viewport[1]*.61);
 const pois=nodes.filter(n=>n.text.startsWith(query));
 const entries=[];
 for(const node of nodes){
   const label=node.text;
   const parent=pois.find(n=>Math.abs(n.bounds[1]-node.bounds[1])<110);
   if(['路线','搜周边'].includes(label)&&!parent)continue;
   entries.push({node,label,object:parent?.text??query,objectType:'地点',
     op:label==='路线'?'view_routes':label==='搜周边'?'nearby_search':label.startsWith(query)?'open_place':'search'});
 }
 return screen(o,'map','搜索建议',entries);
}
const base={iteration:2,task:'place_lookup',intent:'check_route',entity:query};
const itinerary={...base,label:'路线',verification:'同一目的地出现起点和至少两种出行方式'};
try {
 const o=await d.observe(),view=suggestions(o);
 const frames=[makeFrame('fresh-map',1,view,{app_id:apps.map,window:'map_main',view:'search',type:'edit',target_id:'input',
  label:'查找地点',region:query,match:'hdc_input'},ts())];
 const opened=await probe(d,view,frames,{...base,id:'04-place',title:'高德 · 选择颐和园',label:query,
   delay:1450,verification:'景点详情出现同一地点、路线和分享，搜索框退场'},detail,1200);
 if(!opened.verified)throw Error('详情页未确认');
 const page=opened.after;
 const entries=page.elements.filter(n=>Object.hasOwn(details,n.text)&&n.role==='Text' && n.bounds[1]>page.viewport[1]*.42&&
  n.bounds[3]<page.viewport[1]).map(node=>({node,label:node.text,op:details[node.text],object:query,objectType:'景点'}));
 const info=screen(page,'map','景点详情',entries);
 if(!entries.some(e=>e.label==='路线'&&e.node.bounds[1]>page.viewport[1]*.84))throw Error('未定位详情页底部路线');
 frames.push(makeFrame('fresh-map',2,info,opened.actual,opened.eventAt));
 const plan=await probe(d,info,frames,{...itinerary,id:'05-route',title:'高德 · 从详情规划路线',delay:1500},route,1150);
 if(!plan.verified)throw Error('未核验路线页');
 await d.act('back');
 const returned=await d.observe(700);
 if(!detail(returned))throw Error('未能返回详情');
 const at=ts();await d.act('back');
 const list=suggestions(await d.observe(880));
 const start=makeFrame('fresh-return',1,list,{app_id:apps.map,window:'map_main',view:'detail',type:'back',
     label:'返回',region:query,match:'hdc_action'},at);
 await probe(d,list,[start],{...itinerary,id:'06-direct',title:'高德 · 返回后从建议列表查路线',delay:1200},route,1200);
}finally{
 try{const o=await d.observe();if(map(o)){await d.act('home');console.log('已回桌面',(await d.observe(400)).app===apps.home)}}finally{d.close()}
}
