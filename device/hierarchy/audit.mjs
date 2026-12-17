import {readFileSync,readdirSync,existsSync,writeFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {prepare,assembleBase} from '../../demo/engine.mjs';
import {eligibleHistory} from '../../demo/habits.mjs';
import {finalizePrediction,localProposal} from '../../demo/refine.mjs';
import {category,hierarchicalPrediction,phasePrediction,learnBehavior,learnTrajectory} from '../../demo/hierarchy.mjs';
import {isCurrent} from '../../replay/chain.mjs';
import {apps,temp} from '../bridge.mjs';
import {videoCards} from '../video-cards.mjs';
import {owner} from '../memory/plan.mjs';

const url=p=>new URL(p,import.meta.url);
const read=p=>JSON.parse(readFileSync(url(p),'utf8'));
const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const check=(ok,why)=>{if(!ok)throw Error(why)};
const validation=r=>r.phase==='validation';
const pred=r=>(validation(r)?'validation/':'')+'predictions/'+r.id+'.json';
const byTime=(a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at);
export function records(root='records/'){
 return readdirSync(url(root)).filter(f=>f.endsWith('.json')).map(f=>{
  const r=read(root+f);
  check(f===r.id+'.json','存档名与记录编号不一致');
  if(root==='records/'||root==='validation/records/')
    check(validation(r)===root.startsWith('validation/'),r.id+' 采集阶段与记录目录不符');
  return r;
 }).sort(byTime);
}

// 仅从上一阶段有后验的 36 条记录重建，新点击不入库。
function frozen(isValidation){
 const prev=['../memory/','../feedback/','../feedback/followup/'].flatMap(p=>records(p+'records/'))
  .filter(r=>r.audit.verified).sort(byTime);
 const learn=isValidation?learnTrajectory:learnBehavior;
 const h=prev.map(r=>learn(r.frames,r.actual,r.audit));
 const path=isValidation?'validation/memory.json':'memory.json';
 check(prev.length===36&&new Set(h.map(x=>x.receipt)).size===36&&same(h,read(path)),'冻结记忆与已核验历史不一致');
 if(isValidation)for(const [i,m] of h.entries()){
  if(!m.prior)continue;
  const {frames,id}=prev[i],a=frames.at(-1).action;
  const ctx=prepare(frames.slice(0,-1)),v=ctx.v;
  const clicked=ctx.options.find(c=>c.type===a.type&&c.target_id===a.target_id);
  check(clicked&&a.view===v.id&&a.window===v.window&&a.app_id===v.app_id&&a.label===clicked.label&&
    a.region===v.entities[clicked.entity_ref].name&&m.prior.scene===eligibleHistory(ctx,[]).s.scene&&
    m.prior.behavior.selected===category(clicked)&&same(new Set(m.prior.behavior.offered),
    new Set(ctx.options.filter(c=>c.type==='tap').map(category))),id+' 上一步记忆与原始轨迹不符');
 }
 return h;
}
const option=(ctx,a)=>ctx.options.find(c=>['type','target_id','operation','label','object_id'].every(k=>a[k]===c[k]));
// 此实验的冻结历史每个会话恰好一次操作，分别复算类别与控件的独立支持票。
function checkVotes(id,p,ctx){
 const {s,records:past}=eligibleHistory(ctx,ctx.history);
 check(new Set(past.map(x=>x.session)).size===past.length,id+' 历史会话重复');
 const b=p.next_behavior;
 if(b?.basis==='family_history'||b?.basis==='trajectory_history'){
  const history=b.basis==='family_history'?past:ctx.history.filter(m=>m.owner===s.owner&&m.session!==s.session&&
    m.prior?.scene===s.scene&&Date.parse(m.verified_at)<s.asOf).map(m=>m.prior);
  const offers=history.filter(m=>m.behavior.offered.includes(b.type));
  check(offers.length===b.evidence.total&&offers.filter(m=>m.behavior.selected===b.type).length===b.evidence.support,
   id+' 行为分类的历史支持数有误');
 }
 for(const hit of p.memory_evidence){
  const key=[...s.choices].find(([,target])=>target===hit.key)?.[0];
  const offers=past.filter(m=>m.offered.includes(key));
  check(key&&hit.total===offers.length&&hit.support===offers.filter(m=>m.selected===key).length&&
    p.next_actions.some(a=>a.memory_refs.includes(hit.id)&&a.label===hit.label&&a.operation===hit.operation),
    id+' 控件记忆引用或历史支持数有误');
 }
}
function score(r,ctx,actual,k){
 const p=r[k], top=p.next_actions;
 checkVotes(r.id,p,ctx);
 check(isCurrent(p,ctx.last)&&top.length<=3,r.id+' 快照版本或候选数不符');
 const seen=new Set();
 for(const [i,a] of top.entries()){
  const c=option(ctx,a);
  check(c&&a.rank===i+1&&!seen.has(c.key),r.id+' 候选的控件、对象或排序有误');
  seen.add(c.key);
  for(const id of a.memory_refs){
   const evidence=p.memory_evidence.find(e=>e.id===id);
   check(evidence&&(!evidence.key||evidence.key===c.key),r.id+' 记忆引用与动作不符');
  }
 }
 const family=k==='before'?(top.length?category(top[0]):null):p.next_behavior?.type;
 if(k==='after'&&(top.length||p.next_behavior)){
  check(top.every(a=>category(a)===a.behavior_type)&&(top.length?family===category(top[0]):ctx.options.some(o=>category(o)===family))&&
   same(p.next_behavior.action_ids,top.filter(a=>a.behavior_type===family).map(a=>a.id)),r.id+' 类别与具体候选不一致');
 }
 const rank=top.findIndex(a=>option(ctx,a)===actual)+1;
 const result={behavior:family===r.gold_behavior,rank:rank||null};
 check(same(result,r.scores[k]),r.id+' '+k+' 评分不能复现');
 return result;
}
function replayRow(r,h){
 const {id,frames,actual,audit,input_hash,predicted_at,model,model_ms,raw,before,after}=r;
 const ctx=prepare(frames,h), {v,last}=ctx;
 const at=Date.parse(r.observed_at), ready=Date.parse(predicted_at), tap=Date.parse(audit.tap_at);
 check(same(read(pred(r)),{input_hash,predicted_at,model,model_ms,raw,before,after})&&hash(frames)===input_hash,
  id+' 点击前快照或输入指纹不符');
 check(same(ctx.prefix,frames)&&frames.every(f=>f.context.user_ref===owner&&Date.parse(f.available_at)<=at)&&
   h.every(m=>Date.parse(m.verified_at)<at)&&at===Date.parse(last.available_at)&&at<=ready&&ready<tap&&tap<Date.parse(audit.verified_at),
   id+' 历史或观测、预测、点击、后验时序有误');
 check(actual.type==='tap'&&actual.view===v.id&&actual.app_id===v.app_id&&actual.window===v.window&&
   typeof audit.verified==='boolean'&&audit.execution_status==='succeeded',id+' 实际操作与页面不符');
 const selected=ctx.options.find(c=>c.type===actual.type&&c.target_id===actual.target_id);
 check(selected?.label===actual.label&&v.entities[selected.entity_ref].name===actual.region&&
   category(selected)===r.gold_behavior,id+' 实际控件或行为标签无法独立匹配');
 const clean=structuredClone(frames);
 for(const f of clean)delete f.context.user_ref;
 const blank=prepare(clean,[]),fast=localProposal(blank);
 check(same(ctx.payload,blank.payload)&&!ctx.payload.memory.length&&!('user_ref' in raw.observed)&&
   !('user_ref' in ctx.payload.context)&&isCurrent(raw,last)&&same(raw.observed.events,ctx.events)&&
   !raw.memory_evidence.length,id+' 共享输入或输出不符');
 check(fast?model==='local'&&model_ms===0&&same(raw,assembleBase(blank,fast)):model!=='local',id+' 本地短路与原始预测不符');
 const policy=validation(r)?phasePrediction:hierarchicalPrediction;
 check(same(before,finalizePrediction(ctx,raw,h))&&same(after,policy(ctx,raw,h)),id+' 两版无法从同一预测与历史重建');
 for(const k of ['before','after'])score(r,ctx,selected,k);
}
export function replay(rows,{validationRun=!!rows.length&&validation(rows[0])}={}){
 const h=frozen(validationRun), all=new Set();
 if(validationRun){
  for(const row of records())for(const key of [row.actual.view,row.audit.receipt_id])all.add(key);
 }
 for(const r of rows){
  check(validation(r)===validationRun,'主实验与独立复测必须分开计分');
  for(const key of [r.id,r.actual.view,r.audit.receipt_id]){
   check(key&&!all.has(key),r.id+' 重复记录、截点或回执');
   all.add(key);
  }
  replayRow(r,h);
 }
 const ok=rows.filter(r=>r.audit.verified);
 const hit={behavior:s=>s.behavior,top1:s=>s.rank===1,top3:s=>[1,2,3].includes(s.rank)};
 const metrics={before:{},after:{},changes:{}};
 for(const [name,test] of Object.entries(hit)){
  const wins=key=>ok.filter(r=>test(r.scores[key]));
  const before=wins('before'),after=wins('after');
  metrics.before[name]=before.length;
  metrics.after[name]=after.length;
  metrics.changes[name]={gain:after.filter(r=>!before.includes(r)).length,loss:before.filter(r=>!after.includes(r)).length};
 }
 return {initial:h.length,records:rows.length,verified:ok.length,unverified:rows.length-ok.length,
  ...metrics,excluded:rows.filter(r=>!r.audit.verified).map(r=>r.id)};
}

// 仅关联本次预测使用的 HDC 观测和回执，原始页面不写入报告。
const key=n=>'k'+n.ref.split(':').at(-1);
function matches(view,node,target){
 if(!node||node.source!=='ui_tree')return false;
 if(view.app_id===apps.calc&&node.role==='Button'){
   if(/^\d$/.test(target.label))return node.node_id==='keyCode_'+target.label;
   if(target.label==='.')return node.node_id==='keyCode_11';
   if(target.label==='%')return node.node_id==='keyCode_10';
 }
 if(target.operation==='open_video')return node.text?.startsWith(target.label)||/^其他公开视频 \d+$/.test(target.label);
 return node.text?.trim()===target.label;
}
function checkFrame(frame,observed,id){
 const v=frame.current_view,o=observed?.data.observation;
 check(o&&o.id.startsWith(v.id)&&o.focused_bundles.includes(v.app_id)&&
   observed.utc*1000<=Date.parse(frame.available_at)+5,id+' 找不到原始前台观测或时间不符');
 const nodes=new Map(o.elements.filter(e=>e.ref).map(e=>[key(e),e]));
 for(const [k,t] of Object.entries(v.targets)){
  check(matches(v,nodes.get(k),t),id+' 候选未绑定到原始控件 '+k);
 }
 if(v.visible_order)check(same(v.visible_order,videoCards(o).map(key)),id+' 视频卡片顺序不符');
 if(frame.action?.type==='edit')check(o.elements.some(e=>e.role==='TextInput'&&e.text===frame.action.region),id+' 未确认搜索输入');
 return o;
}
const has=(o,...labels)=>labels.every(t=>o.elements.some(n=>n.text===t));
const durations=o=>o.elements.map(e=>/^(\d{1,2})(?:小时|时)(\d{0,2})分?$/.exec(e.text))
 .filter(Boolean).map(m=>Number(m[1])*60+Number(m[2]));
const ascending=a=>a.length>1&&a.every((x,i)=>!i||x>=a[i-1]);
const expression=o=>o.elements.find(e=>e.node_id==='id_global_exp')?.text?.replace(/[,\s]/g,'');
function changed(row,before,after){
 const {app_id:app,label,region:q,target_id}=row.actual;
 const op=row.frames.at(-1).current_view.targets[target_id].operation;
 if(!after.focused_bundles.includes(app))return false;
 if(app===apps.bili){
  if(op==='open_video')return !has(after,'播放多')&&(has(after,'简介')||has(after,'评论'))&&
   after.elements.some(n=>n.bounds[1]<after.viewport[1]*.65&&n.text?.includes(label.slice(0,20)));
  const cards=videoCards(after).slice(0,3),old=videoCards(before);
  if(!has(after,q,'综合','播放多','新发布')||cards.length<2)return false;
  return op==='search'||(op==='filter'&&cards.some((e,i)=>e.text!==old[i]?.text));
 }
 if(app===apps.map&&has(after,q)){
  const rail=has(after,'火车','高级筛选','耗时最短','出发最早');
  if(op==='open_place')return has(after,'分享','路线')&&!after.elements.some(e=>e.role==='TextInput'&&e.text===q);
  if(op==='view_routes')return rail||(has(after,'我的位置')&&
    ['火车','飞机','客车','骑行','步行','代驾','公共交通','驾车','打车','顺风车'].filter(t=>has(after,t)).length>=2);
  if(label==='高级筛选')return !has(before,'出发车站','到达车站')&&has(after,'筛选','出发车站','到达车站');
  return label==='耗时最短'&&rail&&durations(before).length>1&&!ascending(durations(before))&&ascending(durations(after));
 }
 if(app===apps.clock){
  const mark=(o,re)=>o.elements.some(e=>re.test(e.node_id||''));
  if(label==='闹钟')return mark(after,/^alarmWatch$/);
  if(label==='世界时钟')return !mark(after,/^alarmWatch$/)&&(has(after,'本地时间')||mark(after,/world|city/i));
  if(label==='秒表')return has(after,'计次')||mark(after,/stopWatch|secWatch|chronograph/i)||after.elements.some(e=>/^00:00[.:]00/.test(e.text));
  if(label==='计时器')return mark(after,/timer|countDown/i)||after.elements.some(e=>e.role==='TimePicker');
 }
 if(app===apps.calc&&/^[0-9.]$/.test(label)){
  const left=expression(before),right=expression(after);
  return left!=null&&right===left+label;
 }
 return false;
}
function verifyTap(id,view,action,o,start,end){
 const receipt=end?.data.receipt;
 check(receipt?.execution_status==='succeeded'&&receipt.tool==='tap'&&receipt.observation_id===o.id&&
  start?.data.tool==='tap'&&start.data.action_id===receipt.id&&start.data.observation_id===o.id,id+' 点击回执不符');
 const node=o.elements.find(n=>n.ref===start.data.arguments.target);
 check(node&&action.view===view.id&&action.target_id===key(node)&&action.label===view.targets[key(node)]?.label&&
  matches(view,node,view.targets[key(node)]),id+' 实际点击与控件不符');
}
function verifyTrial(r,events,i){
 const {id,frames,audit,actual}=r;
 const end=events[i],start=events[i-1],before=events.slice(0,i-1);
 const last=frames.at(-1),obs=before.findLast(e=>e.kind==='observation');
 const pre=checkFrame(last,obs,id);
 verifyTap(id,last.current_view,actual,pre,start,end);
 const mtime=statSync(url(pred(r))).mtimeMs;
 check(Math.abs(start.utc*1000-Date.parse(audit.tap_at))<120&&Date.parse(r.predicted_at)<=mtime+5&&
  mtime<start.utc*1000&&start.utc<=end.utc&&end.utc*1000<=Date.parse(audit.verified_at)+5,id+' HDC 时序与预测落盘时间不一致');
 // 上游已重走的步骤也必须在当前运行中有真实控件和前置点击。
 for(let k=0;k<frames.length-1;k++){
   const f=frames[k],next=frames[k+1].action;
   const record=before.find(e=>e.data.observation?.id.startsWith(f.current_view.id));
   const o=checkFrame(f,record,id);
   if(next?.type==='tap'){
    const prior=before.find(e=>e.kind==='action_start'&&e.data.observation_id===o.id);
    const receipt=before.find(e=>e.data.receipt?.id===prior?.data.action_id);
    verifyTap(id,f.current_view,next,o,prior,receipt);
   }
 }
 if(!audit.verified)return;
 for(const e of events.slice(i+1)){
   if(e.kind==='action_start'||e.utc*1000>Date.parse(audit.verified_at)+5)break;
   if(e.kind==='observation'&&changed(r,pre,e.data.observation))return;
 }
 throw Error(id+' 无法从点击后的原始页面核实结果');
}
export function verifyHdc(rows){
 const root=join(temp,'runs'),matched=new Set(),byReceipt=new Map(rows.map(r=>[r.audit.receipt_id,r]));
 for(const run of readdirSync(root)){
  const file=join(root,run,'events.jsonl');
  if(!existsSync(file))continue;
  const raw=readFileSync(file,'utf8');
  if(!rows.some(r=>raw.includes(r.audit.receipt_id)))continue;
  const events=raw.split(/\r?\n/).filter(s=>/"kind"\s*:\s*"(action_start|action_end|observation)"/.test(s)).map(s=>JSON.parse(s));
  for(const [i,e] of events.entries()){
   const r=byReceipt.get(e.data.receipt?.id);
   if(e.kind!=='action_end'||!r)continue;
   check(!matched.has(r.id),'同一操作重复核验');
   verifyTrial(r,events,i);
   matched.add(r.id);
  }
 }
 check(matched.size===rows.length,'部分记录缺少 HDC 回执');
 return {matched_receipts:matched.size,saved_before_tap:matched.size};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const folder=process.argv.includes('--validation')?'validation/':'';
 const rows=records(folder+'records/');
 const report={...replay(rows,{validationRun:!!folder}),...verifyHdc(rows)};
 if(!process.argv.includes('--check')){
  check(rows.length>0,'未采集记录');
  writeFileSync(url(folder+'audit.json'),JSON.stringify(report,null,2)+'\n');
 }
 console.log(report);
}
