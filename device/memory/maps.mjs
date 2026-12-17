import {connect,apps} from '../bridge.mjs';
import {screen,makeFrame,planTarget,tapFact,ts,visible} from '../probe.mjs';
import {plan as initialPlan} from './plan.mjs';
const feedback=process.argv[2]==='--feedback';
const {measure,load}=feedback?await import('../feedback/experiment.mjs'):await import('./experiment.mjs');
const plan=feedback?(await import('../feedback/plan.mjs')).plan:initialPlan;
const d=connect(),map=o=>o.app===apps.map,has=(o,...ls)=>ls.every(label=>o.elements.some(e=>e.text===label));
const field=(o,q)=>map(o)&&o.elements.some(e=>e.role==='TextInput'&&e.text===q);
const home='查找地点、公交、地铁';
const known=['颐和园','北京植物园','圆明园',...[...initialPlan,...plan].filter(p=>p.group==='map').map(p=>p.query)];
const panel=o=>map(o)&&has(o,'筛选','出发车站','到达车站');
const rail=(o,q)=>map(o)&&has(o,q,'火车','耗时最短','高级筛选','出发最早')&&!panel(o);
const times=o=>o.elements.map(e=>/^(\d{1,2})(?:小时|时)(\d{0,2})分?$/.exec(e.text))
 .filter(Boolean).map(m=>Number(m[1])*60+Number(m[2]));
const ordered=a=>a.length>=2&&a.every((n,i)=>!i||a[i-1]<=n);
const tabs=['火车','飞机','客车','骑行','步行','代驾','公共交通','驾车'];
const filters=['高级筛选','出发最早','耗时最短','价格最低'];
async function tap(node,wait){
 if(!node?.ref)throw Error('无目标');
 await d.act('tap',{target:node.ref});return d.observe(wait)
}
async function getSearch(o,q) {
 if(o.app===apps.home)o=await d.launch('map',1100);
 if(field(o,q))return o;
 for(let i=0;i<6&&map(o)&&!has(o,home)&&known.some(k=>has(o,k));i++){
  await d.act('back');o=await d.observe(280);
 }
 if(map(o)&&has(o,home))o=await tap(o.elements.find(e=>e.text===home),360);
 if(!field(o,'')&&!field(o,home))throw Error('未见空白搜索框');
 await d.act('input_text',{text:q});
 o=await d.observe(750);
 if(!field(o,q))throw Error('关键词未确认');
 return o;
}
function trainScreen(o,q){
 if(!rail(o,q))throw Error('未见火车方案或目的地');
 const entries=o.elements.filter(e=>e.role==='Text'&&(tabs.includes(e.text)&&e.bounds[1]>375&&e.bounds[1]<520||
  filters.includes(e.text)&&e.bounds[1]>o.viewport[1]*.88)).map(node=>({node,label:node.text,op:tabs.includes(node.text)?'route_option':'filter',object:q,objectType:'路线目的地'}));
 return screen(o,'map','路线规划 · 火车',entries);
}
async function one(o,p){
 const q=p.query,session='habits-'+p.id;
 const page=await getSearch(o,q);
 const labels=[q,'搜索','深度搜索','路线','搜周边'];
 const nodes=visible(page,labels).filter(n=>n.role==='Text'&&n.bounds[1]<page.viewport[1]*.6);
 const title=nodes.find(n=>n.text===q);
 if(!title)throw Error('未出现精确匹配的地点');
 const matched=nodes.filter(n=>['搜索','深度搜索'].includes(n.text)||Math.abs(title.bounds[1]-n.bounds[1])<110);
 const view=screen(page,'map','搜索建议',matched.map(node=>({node,label:node.text,object:q,objectType:'地点',
   op:node.text==='路线'?'view_routes':node.text==='搜周边'?'nearby_search':node.text===q?'open_place':'search'})));
 const first=makeFrame(session,1,view,{app_id:apps.map,window:'map_main',view:'search',type:'edit',target_id:'input',label:'查找地点',region:q,match:'hdc_input'},ts());
 const key=planTarget(view,'路线',q),at=ts();
 let next=await tap(view.nodes[key],1100);
 if(!rail(next,q))next=await d.observe(1000);
 const current=trainScreen(next,q);
 const frames=[first,makeFrame(session,2,current,tapFact(view,key),at)];
 const before=times(next);
 return measure(d,p,frames,current,a=>{
   if(p.label==='高级筛选')return panel(a)&&has(a,q)&&'同一目的地下展开筛选面板，含出发和到达车站';
   return rail(a,q)&&!ordered(before)&&before.length>=2&&ordered(times(a))&&'车次由耗时无序变为升序';
 });
}
try{
 let o=await d.observe();
 const ids=process.argv.slice(feedback?3:2);
 for(const id of ids){
  const p=plan.find(x=>x.id===id&&x.group==='map');
  if(!p||load().some(r=>r.id===id))throw Error('未知或已执行');
  console.log('进行',id,p.query);
  o=await one(o,p);
 }
 if(panel(o)){await d.act('back');o=await d.observe(360)}
 if(map(o))await d.act('home');
}finally{d.close()}
