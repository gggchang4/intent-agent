import {randomUUID} from 'node:crypto';
import {connect,apps} from '../bridge.mjs';
import {screen,makeFrame,planTarget,tapFact,ts,visible} from '../probe.mjs';
import {plan as initial} from '../memory/plan.mjs';
import {plan as feedback} from '../feedback/plan.mjs';
import {withDevice} from './capture.mjs';
import {measure,done,targets,finish} from './runner.mjs';

// 两条“建议 → 详情 → 路线”，三条“建议 → 路线 → 筛选”。仅驱动程序读取操作计划。
const stops=[
  ['奥林匹克森林公园','路线'],
  ['陶然亭公园','路线'],
  ['北京师范大学','耗时最短','北京师范大学(海淀校区)','北京师范大学(海淀校园)'],
  ['中国人民大学','高级筛选','中国人民大学中关村校区','中国人民大学(中关村校区)','中国人民大学(中关村校园)'],
  ['北京航空航天大学','耗时最短','北京航空航天大学(学院路校区)','北京航空航天大学(学院路校园)','北京航空航天大学学院路校区'],
  ['北京朝阳站','耗时最短'],['北京海洋馆','路线'],['北京丰台站','高级筛选'],['北京大兴国际机场','耗时最短']
];
const known=['北京植物园','颐和园','故宫博物院','圆明园',
  ...[...initial,...feedback].filter(p=>p.group==='map').map(p=>p.query),
  ...stops.flatMap(([q,,...alternates])=>[q,...alternates])];
const map=o=>o.app===apps.map;
const has=(o,...names)=>names.every(x=>o.elements.some(e=>e.text===x));
const field=(o,q)=>map(o)&&o.elements.some(e=>e.role==='TextInput'&&e.text===q);
const home='查找地点、公交、地铁';
const panel=o=>map(o)&&has(o,'筛选','出发车站','到达车站');
const rail=(o,q)=>map(o)&&has(o,q,'火车','耗时最短','高级筛选','出发最早')&&!panel(o);
const detail=(o,q)=>map(o)&&has(o,q,'分享','路线')&&!field(o,q);
const tabs=['火车','飞机','客车','骑行','步行','代驾','公共交通','驾车','打车','顺风车'];
const filters=['高级筛选','出发最早','耗时最短','价格最低'];
const routes=(o,q)=>map(o)&&has(o,q,'我的位置')&&tabs.filter(t=>has(o,t)).length>=2;
const times=o=>o.elements.map(e=>/^(\d{1,2})(?:小时|时)(\d{0,2})分?$/.exec(e.text))
  .filter(Boolean).map(m=>Number(m[1])*60+Number(m[2]));
const sorted=a=>a.length>=2&&a.every((n,i)=>!i||a[i-1]<=n);
const details={搜周边:'nearby_search',收藏:'favorite',分享:'open_share_panel',导航:'start_navigation',路线:'view_routes',
  电话:'call_store',门票:'tickets',酒店:'hotel_search',美食:'food_search',地铁站:'metro_search',停车场:'parking_search',景点:'attraction_search'};

async function search(d,o,q){
  if(o.app===apps.home)o=await d.launch('map',1200);
  if(field(o,q))return o;
  for(let i=0;i<8 && map(o) && !has(o,home) && (panel(o)||known.some(k=>has(o,k)));i++){
    await d.act('back');
    o=await d.observe(340);
  }
  if(map(o)&&has(o,home)){
    const matches=o.elements.filter(e=>e.text===home);
    if(matches.length!==1)throw Error('搜索入口不唯一');
    await d.act('tap',{target:matches[0].ref});
    o=await d.observe(390);
  }
  if(!field(o,'')&&!field(o,home))throw Error('未确认空白搜索框');
  await d.act('input_text',{text:q});
  o=await d.observe(900);
  if(!field(o,q))throw Error('搜索词未确认');
  return o;
}
function suggestions(o,q){
  const nodes=visible(o,[q,'搜索','深度搜索','路线','搜周边'])
    .filter(n=>n.role==='Text' && n.bounds[1]<o.viewport[1]*.6);
  const exact=nodes.filter(n=>n.text===q);
  if(exact.length!==1)throw Error('目标地点未唯一精确匹配');
  const row=nodes.filter(n=>['搜索','深度搜索'].includes(n.text)||Math.abs(n.bounds[1]-exact[0].bounds[1])<110);
  const view=screen(o,'map','搜索建议',row.map(node=>({node,label:node.text,object:q,objectType:'地点',
    op:node.text==='路线'?'view_routes':node.text==='搜周边'?'nearby_search':node.text===q?'open_place':'search'})));
  planTarget(view,'路线',q);
  return view;
}
function place(o,q){
  if(!detail(o,q))throw Error('未确认地点详情');
  const nodes=o.elements.filter(n=>n.role==='Text'&&Object.hasOwn(details,n.text)&&
    n.bounds[1]>o.viewport[1]*.42&&n.bounds[3]<o.viewport[1]);
  if(!nodes.some(n=>n.text==='路线'&&n.bounds[1]>o.viewport[1]*.84))throw Error('未确认底部路线入口');
  return screen(o,'map','景点详情',nodes.map(node=>({node,label:node.text,op:details[node.text],object:q,objectType:'景点'})));
}
function train(o,q){
  if(!rail(o,q))throw Error('未确认火车方案与目的地');
  const nodes=o.elements.filter(n=>n.role==='Text'&&(
    tabs.includes(n.text)&&n.bounds[1]>375&&n.bounds[1]<520 ||
    filters.includes(n.text)&&n.bounds[1]>o.viewport[1]*.88));
  return screen(o,'map','路线规划 · 火车',nodes.map(node=>({node,label:node.text,
    op:tabs.includes(node.text)?'route_option':'filter',object:q,objectType:'路线目的地'})));
}
async function step(d,view,frames,plan,verify,wait){
  const key=planTarget(view,plan.label,plan.entity);
  if(!['open_place','view_routes','filter'].includes(view.input.targets[key].operation))
    throw Error('超出地图实验范围');
  if(!done(plan.id)){
    const result=await measure(d,view,frames,plan,verify,wait);
    if(!result.verified)throw Error(plan.id+' 后继页面未核验');
    return result;
  }
  // 中途恢复仅重新建立真实前缀，不给已归档的判断点再次计分。
  const actual=tapFact(view,key),eventAt=ts();
  await d.act('tap',{target:view.nodes[key].ref});
  let after=await d.observe(wait);
  if(!verify(after))after=await d.observe(1100);
  if(!verify(after))throw Error(plan.id+' 恢复前置页面失败');
  return {after,actual,eventAt};
}
async function one(d,o,n){
  const [base,label,...alternates]=stops[n-1];
  const viaPlace=label==='路线',prefix='hm-'+n+'-',session=randomUUID();
  let q=base;
  o=await search(d,o,q);
  if(!o.elements.some(e=>e.role==='Text'&&e.text===q&&e.bounds[1]<o.viewport[1]*.6)){
    const canonical=alternates.find(k=>o.elements.some(e=>e.role==='Text'&&e.text===k));
    if(canonical){
      q=canonical;
      console.log('使用标准地名重新检索',q);
      o=await search(d,o,q);
    }
  }
  console.log('高德',n,q);
  const view=suggestions(o,q);
  const edit={app_id:apps.map,window:'map_main',view:'search',type:'edit',target_id:'input',label:'查找地点',region:q,match:'hdc_input'};
  const first=makeFrame(session,1,view,edit,ts());
  const prev=await step(d,view,[first],{id:prefix+'1',scene:'地点搜索建议',label:viaPlace?q:'路线',entity:q,
    proof:viaPlace?'搜索框退出，地点详情出现路线和分享':'同一目的地进入路线规划，出现至少两种出行方式'},
    a=>viaPlace?detail(a,q):routes(a,q)||rail(a,q),1250);
  let page=prev.after;
  if(!viaPlace&&!rail(page,q))page=await d.observe(1050);
  const next=viaPlace?place(page,q):train(page,q);
  const frames=[first,makeFrame(session,2,next,prev.actual,prev.eventAt)];
  const before=times(page);
  if(label==='耗时最短'&&(before.length<2||sorted(before)))throw Error('当前列表无法验证耗时排序');
  const expanded=label==='高级筛选';
  const result=await step(d,next,frames,{id:prefix+'2',scene:viaPlace?'地点详情':'火车方案',label,entity:q,
    proof:viaPlace?'同一目的地进入路线规划，出现至少两种出行方式':expanded?'同一目的地出现车站筛选面板':'同一目的地的车次由耗时无序变为升序'},
    a=>viaPlace?routes(a,q)||rail(a,q):expanded?panel(a)&&has(a,q):rail(a,q)&&sorted(times(a)),1150);
  return result.after;
}

const validation=process.argv.includes('--validation');
const ids=process.argv.length>2?targets:['1','2','3','4','5'];
if(ids.some(id=>!/^\d+$/.test(id)||!stops[Number(id)-1]||String(Number(id))!==id||validation!==(Number(id)>5)))throw Error('主测 1 至 5，复测 6 至 9');
const remaining=ids.filter(id=>!done('hm-'+id+'-2'));
if(remaining.length){
  await withDevice(connect(),async d=>{
    let o=await d.observe();
    for(const id of new Set(remaining))o=await one(d,o,Number(id));
    if(panel(o)){await d.act('back');o=await d.observe(350)}
    if(map(o))await d.act('home');
  },finish);
}
