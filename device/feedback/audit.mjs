import {createHash} from 'node:crypto';
import {existsSync,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as same} from 'node:util';
import {prepare} from '../../demo/engine.mjs';
import {learnHabit} from '../../demo/habits.mjs';
import {refine,refineAdaptive} from '../../demo/refine.mjs';
import {isCurrent} from '../../replay/chain.mjs';
import {apps,temp} from '../bridge.mjs';
import {videoCards} from '../video-cards.mjs';
import {records as priorRecords,validateSnapshots as priorSnapshots,replay as priorReplay} from '../memory/audit.mjs';
import {owner,plan} from './plan.mjs';

const read=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8'));
const hash=frames=>createHash('sha256').update(JSON.stringify(frames)).digest('hex');
const check=(ok,why)=>{if(!ok)throw Error(why)};
const modes=['base','personal','adaptive'];
const goals={map:[apps.map,'route_planning','check_route'],video:[apps.bili,'video_watch','watch_video']};
export const saved=r=>new URL((r.phase==='followup'?'followup/':'')+'predictions/'+r.id+'-'+r.actual.view+'.json',import.meta.url);
export function records(){
  const root=new URL('records/',import.meta.url);
  return readdirSync(root).filter(f=>f.endsWith('.json')).map(f=>read(new URL(f,root)))
    .sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at));
}
export function validateSnapshots(rows){
  for(const r of rows){
    const {input_hash,predicted_at}=r.audit;
    const {model,model_ms,raw,base,personal,adaptive}=r;
    check(same(read(saved(r)),{input_hash,predicted_at,model,model_ms,raw,base,personal,adaptive}),
      r.id+' 点击前保存的快照与归档不一致');
  }
}

export function actualScore(row,ctx,output){
  const [,task,intent]=goals[row.group];
  const selected=ctx.options.find(c=>c.target_id===row.actual.target_id&&c.type===row.actual.type);
  check(selected?.label===row.actual.label && ctx.v.entities[selected.entity_ref]?.name===row.actual.region,
    row.id+' 目标对象与当前页面不匹配');
  let rank=null;
  if(output){
    const actions=output.next_actions;
    check(isCurrent(output,ctx.last)&&actions.length<=3,row.id+' 输出过期或超出前三');
    const used=new Set();
    for(const [i,a] of actions.entries()){
      const option=ctx.options.find(c=>['type','target_id','operation','object_id','label'].every(k=>c[k]===a[k]));
      check(option && !used.has(option.key) && a.rank===i+1,row.id+' 操作绑定或排序错误');
      used.add(option.key);
      if(option.key===selected.key)rank=i+1;
    }
  }
  return {rank,task:output?.current_task?.task_type===task,intent:output?.user_intents[0]?.intent_type===intent};
}

export function verifyInput(row,history,seen,schedule=plan){
  const {id,group,phase,query,frames,actual,audit}=row;
  const p=schedule.find(x=>x.id===id), last=frames.at(-1), v=last.current_view;
  check(p && p.group===group && p.phase===phase && p.query===query && p.label===actual.label,
    id+' 与预定的操作不一致');
  check(v.app_id===goals[group][0] && actual.app_id===v.app_id && actual.window===v.window &&
    actual.view===v.id && actual.type==='tap' && audit.execution_status==='succeeded',id+' 应用、窗口或点击不匹配');
  for(const key of [id,last.session,v.id,audit.receipt_id]){
    check(key&&!seen.has(key),id+' 会话、页面或回执重复');
    seen.add(key);
  }
  const at=Date.parse(row.observed_at), done=Date.parse(audit.predicted_at);
  const tap=Date.parse(audit.tap_at), confirmed=Date.parse(audit.verified_at);
  check(at===Date.parse(last.available_at)&&at<=done&&done<tap&&tap<confirmed&&
    Math.abs(audit.lead_ms-(tap-done))<=3,id+' 观测、预测、点击与核验时间矛盾');
  check(frames.every(f=>f.session===last.session&&f.context.user_ref===owner&&
    Date.parse(f.event_at)<=Date.parse(f.available_at)&&Date.parse(f.available_at)<=at),id+' 跨用户、跨会话或未来输入');
  check(history.length===row.history_size&&history.every(m=>Date.parse(m.verified_at)<at),id+' 历史规模或可用时间不符');
  check(audit.input_hash===hash(frames),id+' 输入哈希不一致');
}

// 试验中每个应用只有一个页面和一条入口路径。直接按当时可见的唯一按钮复算支持票。
export function verifyVotes(row,known,versions=modes){
  for(const mode of versions){
    const output=row[mode];
    if(!output)continue;
    const evidence=output.memory_evidence;
    if(mode==='base')check(!evidence.length,row.id+' 无记忆组引用了历史');
    for(const action of output.next_actions){
      for(const ref of action.memory_refs){
        const hit=evidence.find(e=>e.id===ref);
        check(hit?.source==='personal_L3' && hit.key===action.target_id && hit.label===action.label &&
          hit.operation===action.operation,row.id+' 记忆与动作未绑定');
        const offered=known.filter(r=>r.group===row.group &&
          Object.values(r.frames.at(-1).current_view.targets).filter(t=>t.actions.includes('tap') &&
            t.operation===hit.operation && t.label===hit.label).length===1);
        const support=offered.filter(r=>r.actual.label===hit.label).length;
        check(hit.total===offered.length && support>0 && hit.support===support,row.id+' 记忆支持票或可选机会与历史不一致');
      }
    }
    check(evidence.every(e=>output.next_actions.some(a=>a.memory_refs.includes(e.id))),row.id+' 孤立记忆');
  }
}

export function verifyPredictions(row,history,frozen){
  const {id,frames,raw}=row;
  const blank=prepare(frames,[]), ctx=prepare(frames,history);
  check(same(blank.payload,ctx.payload)&&blank.payload.memory.length===0&&
    !('user_ref' in ctx.payload.context),id+' 模型输入不一致或包含个人历史');
  if(raw){
    check(isCurrent(raw,blank.last)&&!('user_ref' in raw.observed)&&same(raw.observed.events,blank.events)&&
      raw.memory_evidence.length===0,id+' 共用输出与脱敏输入不一致');
    check(same(refine(blank,raw,[]),row.base),id+' 无记忆预测无法重建');
    check(same(refine(ctx,raw,history),row.personal),id+' 原记忆预测无法重建');
    check(same(refineAdaptive(ctx,raw,history),row.adaptive),id+' 新记忆预测无法重建');
    const switched=structuredClone(frames);
    for(const f of switched)f.context.user_ref=owner+'-control';
    for(const policy of [refine,refineAdaptive]){
      const empty=policy(prepare(switched,[]),raw,[]);
      const other=policy(prepare(switched,history),raw,history);
      check(same(empty,other),id+' 其他用户受到实验历史影响');
    }
  }else check(modes.every(m=>!row[m]),id+' 缺少模型返回却产生了预测');
  for(const mode of modes)check(same(actualScore(row,blank,row[mode]),row.scores[mode]),id+' '+mode+' 评分错误');
  // 保持新版排序不变，分别移除全部历史、仅移除这轮新增的反馈。
  return {
    adaptive_empty:actualScore(row,blank,raw && refineAdaptive(blank,raw,[])),
    adaptive_frozen:actualScore(row,blank,raw && refineAdaptive(prepare(frames,frozen),raw,frozen))
  };
}

function learn(row){
  const entry=learnHabit(row.frames,row.actual,row.audit);
  check(entry?.selected,row.id+' 无法还原已核验反馈');
  return entry;
}
// 频率对照只选过去在此页面最常点击的标签，不使用原始模型分数或当前点击。
export function mostFrequent(known,frames){
  const last=frames.at(-1), view=last.current_view;
  const counts=new Map();
  for(const r of known){
    const old=r.frames.at(-1);
    if(!r.audit.verified||!(Date.parse(r.audit.verified_at)<Date.parse(last.available_at))||
        old.session===last.session||old.context.user_ref!==last.context.user_ref||
        old.current_view.app_id!==view.app_id||old.current_view.page!==view.page)continue;
    counts.set(r.actual.label,(counts.get(r.actual.label)??0)+1);
  }
  const order=[...counts].sort((a,b)=>b[1]-a[1]);
  if(!order.length || order[0][1]===order[1]?.[1])return null;
  const keys=Object.keys(view.targets).filter(k=>view.targets[k].actions.includes('tap')&&
    view.targets[k].label===order[0][0]);
  return keys.length===1?keys[0]:null;
}
function summarize(rows){
  const count=f=>rows.filter(f).length;
  const metrics=Object.fromEntries([...modes,'adaptive_empty','adaptive_frozen'].map(k=>[k,{
    top1:count(r=>r.scores[k].rank===1),top3:count(r=>[1,2,3].includes(r.scores[k].rank)),
    task:count(r=>r.scores[k].task),intent:count(r=>r.scores[k].intent)
  }]));
  const frequency={n:rows.length,top1:count(r=>r.frequency.top1),
    same_as_adaptive:count(r=>r.frequency.same),abstained:count(r=>r.frequency.abstained)};
  return {tested:rows.length,...metrics,frequency,
    improved:count(r=>r.scores.personal.rank!==1 && r.scores.adaptive.rank===1),
    regressed:count(r=>r.scores.personal.rank===1 && r.scores.adaptive.rank!==1)};
}

// 第 N 次预测只可用前 N−1 条中已核验的反馈。记录的历史大小只作校对，不用来切片。
export function replay(rows,archive){
  const prior=priorRecords().filter(r=>r.audit.verified);
  priorSnapshots(prior);
  priorReplay(prior,read('../memory/memory.json'));
  check(prior.length===14,'上一轮初始记录不完整');
  const frozen=prior.map(learn),history=frozen.slice(),known=prior.slice(),valid=[];
  const seen=new Set(prior.flatMap(r=>[r.id,r.frames.at(-1).session,r.actual.view,r.audit.receipt_id]));
  const queries=new Set(prior.map(r=>r.query));
  for(const row of rows){
    verifyInput(row,history,seen);
    check(!queries.has(row.query),row.id+' 查询重复');
    queries.add(row.query);
    const offline=verifyPredictions(row,history,frozen);
    verifyVotes(row,known);
    if(!row.audit.verified)continue;
    const key=mostFrequent(known,row.frames);
    const frequency={top1:key===row.actual.target_id,abstained:key===null,
      same:key!==null&&key===row.adaptive?.next_actions[0]?.target_id};
    valid.push({...row,scores:{...row.scores,...offline},offline,frequency});
    history.push(learn(row));
    known.push(row);
  }
  check(same(history,archive),'记忆归档与按时间重建的反馈不一致');
  const controls=Object.fromEntries(valid.map(r=>[r.id,{...r.offline,frequency:r.frequency}]));
  return {planned:plan.length,records:rows.length,initial:prior.length,final:history.length,
    unverified:rows.length-valid.length,...summarize(valid),controls};
}

// 仅检查本轮对应的 HDC 事件。原始树和具体地点不进入审计摘要。
function hitControl(event,action,observation){
  const {data}=event;
  const node=observation.elements.find(e=>e.ref===data.arguments.target);
  return data.tool==='tap'&&data.observation_id===observation.id&&
    node&&'k'+node.ref.split(':').at(-1)===action.target_id&&node.text.trim()===action.label;
}

function verifyTree(frame,o){
  const view=frame.current_view;
  check(o.id.startsWith(view.id)&&o.focused_bundles.includes(view.app_id),'页面版本或应用与 HDC 不符');
  const key=e=>'k'+e.ref.split(':').at(-1);
  const nodes=new Map(o.elements.filter(e=>e.ref).map(e=>[key(e),e]));
  for(const [id,target] of Object.entries(view.targets)){
    const node=nodes.get(id);
    const masked=target.operation==='open_video'&&/^其他公开视频 \d+$/.test(target.label);
    check(node&&(masked||node.text?.trim().startsWith(target.label)),'候选与原始控件不符');
  }
  if(view.visible_order)check(same(view.visible_order,videoCards(o).map(key)),'视频卡片次序不符');
}

function changed(row,before,after){
  const has=(o,...labels)=>labels.every(t=>o.elements.some(n=>n.text===t));
  if(row.group==='video'){
    const a=videoCards(before).slice(0,3),b=videoCards(after).slice(0,3);
    return has(after,row.query,'综合','播放多','新发布')&&a.length>=2&&b.length>=2&&b.some((n,i)=>n.text!==a[i]?.text);
  }
  if(row.actual.label==='高级筛选')
    return !has(before,'出发车站','到达车站')&&has(after,row.query,'筛选','出发车站','到达车站');
  const minutes=o=>o.elements.map(e=>/^(\d{1,2})(?:小时|时)(\d{0,2})分?$/.exec(e.text))
    .filter(Boolean).map(m=>Number(m[1])*60+Number(m[2]));
  const sorted=a=>a.length>=2&&a.every((x,i)=>!i||x>=a[i-1]);
  return row.actual.label==='耗时最短'&&has(after,row.query,'火车')&&minutes(before).length>=2&&
    !sorted(minutes(before))&&sorted(minutes(after));
}

function verifyTrial(row,events,i){
  const {id,audit,frames,actual,query}=row, end=events[i],receipt=end.data.receipt;
  const prior=events.slice(0,i);
  const start=prior.at(-1),obs=prior.findLast(e=>e.kind==='observation');
  const pre=obs.data.observation;
  const previous=prior.slice(0,-1).findLast(e=>e.kind==='action_start');
  const search=prior.find(e=>e.data.observation?.id===previous?.data.observation_id)?.data.observation;
  const submitted=prior.find(e=>e.data.receipt?.id===previous?.data.action_id)?.data.receipt;
  const action=frames.at(-1).action;
  check(start.kind==='action_start'&&start.data.action_id===receipt.id&&receipt.observation_id===pre.id&&
    receipt.execution_status==='succeeded'&&hitControl(start,actual,pre),id+' HDC 点击回执不匹配');
  check(search && submitted?.execution_status==='succeeded'&&action.view===search.id.slice(0,10)&&
    hitControl(previous,action,search)&&search.elements.some(e=>e.role==='TextInput'&&e.text===query)&&
    pre.elements.some(e=>e.text===query),id+' 未确认前置操作或查询对象');
  verifyTree(frames[0],search);
  verifyTree(frames.at(-1),pre);
  const mtime=statSync(saved(row)).mtimeMs;
  check(obs.utc*1000<=Date.parse(row.observed_at)+5&&
    Math.abs(start.utc*1000-Date.parse(audit.tap_at))<100&&
    Date.parse(audit.predicted_at)<=mtime+5&&mtime<start.utc*1000&&
    start.utc<=end.utc&&end.utc*1000<Date.parse(audit.verified_at),id+' HDC 回执与预测落盘时序不符');
  if(!audit.verified)return;
  for(const event of events.slice(i+1)){
    if(event.kind==='action_start'|| event.utc*1000>Date.parse(audit.verified_at)+5)break;
    const after=event.data.observation;
    if(after?.focused_bundles.includes(actual.app_id)&&changed(row,pre,after))return;
  }
  throw Error(id+' 后续页面无法独立核实');
}

export function verifyHdc(rows){
  const runs=join(temp,'runs'), matched=new Set();
  const index=new Map(rows.map(r=>[r.audit.receipt_id,r]));
  for(const name of readdirSync(runs)){
    const path=join(runs,name,'events.jsonl');
    if(!existsSync(path))continue;
    const log=readFileSync(path,'utf8');
    if(!rows.some(r=>log.includes(r.audit.receipt_id)))continue;
    const lines=log.split(/\r?\n/).filter(s=>/"kind"\s*:\s*"(action_start|action_end|observation)"/.test(s));
    const events=lines.map(line=>JSON.parse(line));
    for(const [i,event] of events.entries()){
      const row=index.get(event.data.receipt?.id);
      if(event.kind!=='action_end'||!row)continue;
      check(!matched.has(row.id),'同一点击回执重复');
      verifyTrial(row,events,i);
      matched.add(row.id);
    }
  }
  check(matched.size===rows.length,'部分操作没有 HDC 回执');
  return {matched_receipts:matched.size,saved_before_tap:matched.size};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const rows=records();
  validateSnapshots(rows);
  const summary={...replay(rows,read('memory.json')),...verifyHdc(rows)};
  if(!process.argv.includes('--check')){
    check(summary.records===summary.planned,'记录不完整，请用 --check 做阶段复核');
    writeFileSync(new URL('audit.json',import.meta.url),JSON.stringify(summary,null,2)+'\n');
  }
  const {controls,...metrics}=summary;
  console.log(metrics);
}
