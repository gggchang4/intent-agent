import {connect,apps} from '../bridge.mjs';
import {screen,makeFrame,ts,tapFact,planTarget} from '../probe.mjs';
import {videoCards} from '../video-cards.mjs';
import {plan as initialPlan} from './plan.mjs';
const feedback=process.argv[2]==='--feedback';
const {measure,load}=feedback?await import('../feedback/experiment.mjs'):await import('./experiment.mjs');
const study=feedback?await import('../feedback/plan.mjs'):null;
const plan=feedback?[...study.plan,...study.followup]:initialPlan;
const d=connect(),bili=o=>o.app===apps.bili;
const words=['宇宙纪录片',...[...initialPlan,...plan].filter(p=>p.group==='video').map(p=>p.query)];
const filters=['综合','番剧','直播','用户','影视','图文','搜索','默认排序','新发布','播放多','弹幕多'];
const result=(o,q)=>bili(o)&&[q,'综合','播放多','新发布'].every(t=>o.elements.some(e=>e.text===t))&&videoCards(o).length>=2;
const field=o=>o.elements.find(e=>e.role==='TextInput'&&e.bounds[1]<o.viewport[1]*.11);
const keyword=o=>o.elements.find(n=>words.includes(n.text)&&n.bounds[1]<o.viewport[1]*.11&&n.clickable);
async function tap(node,ms){
  if(!node?.ref)throw Error('未确认搜索控件');
  await d.act('tap',{target:node.ref});return d.observe(ms);
}
async function type(o,q){
 if(o.app===apps.home)o=await d.launch('bili',1250);
 if(!bili(o))throw Error('不在视频应用');
 if(!field(o)&&keyword(o))o=await tap(keyword(o),360);
 if(!bili(o)||!field(o))throw Error('未见输入框');
 if(field(o).text===q)return o;
 if(words.includes(field(o).text)){
   const f=field(o);
   const cross=o.elements.filter(e=>e.role==='Image'&&e.clickable&&Math.abs(e.bounds[0]-f.bounds[2])<=3&&e.bounds[1]<o.viewport[1]*.1);
   if(cross.length!==1)throw Error('未见清空入口');
   o=await tap(cross[0],300);
 }
 if(!bili(o)||!field(o)||words.includes(field(o).text))throw Error('未清空');
 await d.act('input_text',{text:q});
 o=await d.observe(610);
 if(!bili(o)||field(o)?.text!==q)throw Error('输入未确认');
 return o;
}
function list(o,q){
 if(!result(o,q))throw Error('未见同词搜索结果');
 const cards=videoCards(o);
 const entries=o.elements.filter(e=>filters.includes(e.text)&&e.bounds[3]<=cards[0].bounds[1])
   .map(node=>({node,label:node.text,op:'filter',object:q,objectType:'搜索词'}));
 for(const [i,node] of cards.entries()){
   const label=(node.text.includes(q.slice(0,2))||node.text.includes('纪录片'))?node.text.slice(0,25):'其他公开视频 '+(i+1);
   entries.push({node,label,op:'open_video',object:label,objectType:'视频'});
 }
 const view=screen(o,'bili','视频搜索结果',entries);
 view.input.visible_order=cards.map(n=>'k'+n.ref.split(':').at(-1));
 return view;
}
async function one(o,p){
 const q=p.query,session='habits-'+p.id;
 const s=await type(o,q);
 const entries=s.elements.filter(e=>e.role==='Text'&&e.bounds[1]<s.viewport[1]*.61&&
   (e.text==='搜索'||(e.text?.startsWith(q)&&/^[\u4e00-\u9fa5A-Za-z0-9]{0,12}$/.test(e.text.slice(q.length)))))
   .map(node=>({node,label:node.text,op:node.text==='搜索'?'search':'suggestion',object:node.text==='搜索'?q:node.text,objectType:'视频关键词'}));
 const form=screen(s,'bili','搜索建议',entries);
 const edit=makeFrame(session,1,form,{type:'edit',target_id:'input',label:'搜索',region:q,app_id:apps.bili,window:'bili_main',view:'search',match:'hdc_input'},ts());
 const key=planTarget(form,'搜索'), at=ts();
 let next=await tap(form.nodes[key],900);
 if(!result(next,q))next=await d.observe(800);
 const view=list(next,q),first=videoCards(next).slice(0,3).map(n=>n.text);
 const frames=[edit,makeFrame(session,2,view,tapFact(form,key),at)];
 return measure(d,p,frames,view,a=>result(a,q)&&videoCards(a).slice(0,3).some((n,i)=>n.text!==first[i])&&
   '同一查询下，排序前后前三张卡片发生变化',900);
}
try{
 let o=await d.observe();
 for(const id of process.argv.slice(feedback?3:2)){
  const p=plan.find(x=>x.id===id&&x.group==='video');
  if(!p||load(p.phase==='followup'?new URL('../feedback/followup/records/',import.meta.url):undefined).some(r=>r.id===id))throw Error('未知或已执行');
  console.log('进行',id,p.query);
  o=await one(o,p);
 }
 if(bili(o))await d.act('home');
}finally{d.close()}
