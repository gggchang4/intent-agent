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
 const field=o.elements.find(e=>e.role==='TextInput'&&e.text===query);
 const frame=makeFrame('usb-map',1,view,{app_id:apps.map,window:'map_main',view:'search',type:'edit',target_id:'input',
   label:'查找地点',region:query,match:'hdc_input'},ts());
 const plan={id:'01-map-select',title:'高德 · 搜索后选择景点',task:'place_lookup',intent:'check_route',
   label:query,entity:query,delay:2000,verification:'详情页显示故宫博物院及详情操作，输入框已退场'};
 const {after}=await probe(d,view,[frame],plan,o=>o.app===apps.map &&
  o.elements.some(e=>e.text===query && e.role==='Text') && !o.elements.some(e=>e.role==='TextInput' && e.text===query) &&
  o.elements.some(e=>/路线|到这去|门票|分享|立即导航/.test(e.text)),1250);
 console.log(after.app,after.elements.filter(e=>/^(故宫博物院|门票|评价|路线|导航|分享|电话|搜周边|到这去|收藏|打车|去这里|收藏夹|详情|去这里|全景|立即导航|景点|购票|购票须知|更多|介绍|图片|攻略|导览|订门票|周边|看全景)$/.test(e.text?.trim())).slice(0,24).map(e=>[e.text,e.bounds.join(',')]));
}finally{d.close()}
