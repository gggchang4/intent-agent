import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { prepare } from '../../demo/engine.mjs';
import { learnHabit, rankHabit } from '../../demo/habits.mjs';
import { refine } from '../../demo/refine.mjs';
import { isCurrent } from '../../replay/chain.mjs';
import { apps, temp } from '../bridge.mjs';
import { videoCards } from '../video-cards.mjs';
import { plan } from './plan.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const check = (condition, reason) => { if (!condition) throw new Error(reason); };
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const modes = ['base','personal'];
const goals = {
  video: {app:apps.bili,task:'video_watch',intent:'watch_video',routine:'播放多',exception:'新发布'},
  map: {app:apps.map,task:'route_planning',intent:'check_route',routine:'高级筛选',exception:'耗时最短'}
};
export function records(){
  const files = readdirSync(new URL('records/',import.meta.url)).filter(k=>k.endsWith('.json'));
  return files.map(k=>read('records/'+k)).sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at));
}

const predictionFile = row => new URL('predictions/'+row.id+'-'+row.actual.view+'.json',import.meta.url);
export function validateSnapshots(rows){
  for(const row of rows){
    const {raw,base,personal,model,model_ms,audit:{input_hash,predicted_at}}=row;
    check(isDeepStrictEqual(read(predictionFile(row)), {input_hash,predicted_at,raw,base,personal,model,model_ms}),
      '预先落盘的预测与记分时的输出不一致');
  }
}

function verifyScores(row,ctx,output,mode) {
  const goal=goals[row.group], expected=ctx.options.find(o=>o.type==='tap' && o.target_id===row.actual.target_id);
  check(expected && expected.label===row.actual.label,'预期动作无法绑定到当前视图');
  let rank=null;
  if(output){
    check(isCurrent(output,ctx.last),'预测与会话或视图不匹配');
    check(output.next_actions.length<=3,'超出 Top 3');
    for (const [i,a] of output.next_actions.entries()){
      check(a.rank===i+1,'动作序号不连续');
      check(ctx.options.some(c=>c.type===a.type && c.target_id===a.target_id && c.operation===a.operation &&
        c.object_id===a.object_id && c.label===a.label),'动作控件、对象或能力不匹配');
      if(a.type===expected.type && a.target_id===expected.target_id && a.object_id===expected.object_id &&
          a.operation===expected.operation) rank=i+1;
    }
  }
  const score=row.scores[mode];
  check(rank===score.rank && score.task===(output?.current_task?.task_type===goal.task) &&
        score.intent===(output?.user_intents[0]?.intent_type===goal.intent),mode+' 评分不一致');
}

// 两个实验分支从完全相同的无记忆模型输出开始。历史只按核验时间逐条重建。
export function replay(rows,archive){
  check(rows.length>0,'没有可复核记录');
  const history=[],seen=new Set(),learningQueries=new Set();
  const owner=rows[0].frames.at(-1).context.user_ref;
  let testing=false;
  for(const row of rows){
    const {frames,actual,audit,group,split,variant}=row;
    const last=frames.at(-1), view=last.current_view;
    const goal=goals[group], expected=plan.find(p=>p.id===row.id);
    check(expected && expected.query===row.query && expected.label===actual.label && expected.split===split &&
      expected.variant===variant && expected.group===group,'操作计划与实际样本不一致');
    check(goal && ['learn','test'].includes(split) && ['routine','exception'].includes(variant),'未知实验组');
    check(owner && last.context.user_ref===owner && view.app_id===goal.app && actual.app_id===goal.app &&
      actual.view===view.id && actual.window===view.window && actual.type==='tap' && actual.label===goal[variant],
      '用户、场景、窗口或目标不符合计划');
    for(const id of [row.id,last.session,view.id,audit.receipt_id]){
      check(id && !seen.has(id),'会话、视图或回执重复');
      seen.add(id);
    }
    check(audit.input_hash===hash(frames),'输入哈希不一致');
    const observed=Date.parse(row.observed_at),ready=Date.parse(last.available_at);
    const done=Date.parse(audit.predicted_at),tap=Date.parse(audit.tap_at),verified=Date.parse(audit.verified_at);
    check(frames.every(f=>Date.parse(f.event_at)<=Date.parse(f.available_at) &&
      Date.parse(f.available_at)<=observed && f.session===last.session),'预测读取到跨会话或未来事件');
    check(observed<=done && observed<tap && tap<verified && Math.abs(tap-done-audit.lead_ms)<=3,
      '预测、点击和核验时间矛盾');
    check(row.history_size===history.length && history.every(m=>Date.parse(m.verified_at)<ready),'历史规模或时间不匹配');
    const blank=prepare(frames,[]), personal=prepare(frames,history);
    check(isDeepStrictEqual(blank.payload,personal.payload) && !('user_ref' in personal.payload.context) &&
      personal.payload.memory.length===0,'两组输入不一致或模型可见个人历史');
    const hit=rankHabit(personal,history);
    check(rankHabit(blank,[])===null,'无记忆分支不应召回');
    if(hit){
      const available=plan.filter(p=>p.split==='learn' && p.group===group).length;
      check(hit.label===goal.routine && hit.total<=available && hit.support<=hit.total,
        '召回的历史跨越了当前场景或混入测试反馈');
    }
    if(row.raw){
      check(isCurrent(row.raw,last) && !('user_ref' in row.raw.observed) &&
        isDeepStrictEqual(row.raw.observed.events,blank.events),'共用快照与脱敏观测前缀不一致');
      for(const mode of modes) {
        const result=mode==='base'?refine(blank,row.raw,[]):refine(personal,row.raw,history);
        check(isDeepStrictEqual(result,row[mode]),mode+' 分支预测无法复现');
        verifyScores(row,blank,result,mode);
      }
      check(row.base.memory_evidence.length===0 && row.base.basis.action!=='verified_habit','基准组误用了历史');
      if(row.personal.basis.action==='verified_habit'){
        check(hit && row.personal.memory_evidence.some(m=>isDeepStrictEqual(m,hit)) &&
          row.personal.next_actions[0]?.memory_refs.includes(hit.id),'记忆来源与召回或动作不匹配');
      }
    }else{
      check(!row.base && !row.personal,'缺少共用原始输出');
      for(const mode of modes)verifyScores(row,blank,null,mode);
    }
    const key=group+'|'+row.query.normalize('NFKC').trim();
    if(split==='learn'){
      check(!testing,'验证期间加入了学习记录');
      learningQueries.add(key);
      if(!audit.verified)continue;
      const learned=learnHabit(frames,actual,audit);
      check(learned && learned.selected,'学习操作没有唯一可复现的记忆');
      history.push(learned);
    }else{
      testing=true;
      check(history.length===plan.filter(p=>p.split==='learn').length,'验证提前开始');
      check(!learningQueries.has(key),'学习与测试重复查询');
    }
  }
  check(isDeepStrictEqual(history,archive),'归档记忆并非只由已核验学习记录生成');
  const trials=rows.filter(r=>r.split==='test'&&r.audit.verified);
  const count=f=>trials.filter(f).length;
  const metrics=Object.fromEntries(modes.map(mode=>[mode,{
    top1:count(r=>r.scores[mode].rank===1),top3:count(r=>[1,2,3].includes(r.scores[mode].rank)),
    task:count(r=>r.scores[mode].task),intent:count(r=>r.scores[mode].intent)}]));
  return {records:rows.length,learned:history.length,tested:trials.length,
    unverified:rows.filter(r=>!r.audit.verified).length,used_memory:count(r=>r.personal?.basis.action==='verified_habit'),
    improved:count(r=>r.scores.personal.rank===1 && r.scores.base.rank!==1),
    regressed:count(r=>r.scores.personal.rank!==1 && r.scores.base.rank===1),...metrics};
}

// 仅解析包含本轮回执的日志中与该次触控直接相邻的事件，不将原始界面写入报告。
function* matchingEvents(rows) {
  const folder=join(temp,'runs');
  const index=new Map(rows.map(row=>[row.audit.receipt_id,row]));
  for(const name of readdirSync(folder)){
    const file=join(folder,name,'events.jsonl');
    if(!existsSync(file)) continue;
    const log=readFileSync(file,'utf8');
    const ids=[...index.keys()].filter(id=>log.includes(id));
    if(!ids.length)continue;
    const lines=log.split(/\r?\n/);
    for(const [i,line] of lines.entries()){
      if(!line.includes('"receipt"')||!ids.some(id=>line.includes(id)))continue;
      const end=JSON.parse(line);
      const row=index.get(end.data?.receipt?.id);
      if(!row || end.kind!=='action_end')continue;
      let before,start,prevStart,prev;
      for(let j=i-1;j>=0;j--){
        if(!/"kind"\s*:\s*"(?:action_start|observation)"/.test(lines[j]))continue;
        const event=JSON.parse(lines[j]);
        if(event.kind==='action_start'){
          if(!start)start=event;
          else prevStart=event;
        }
        if(event.kind==='observation'){
          if(!before)before=event;
          else if(prevStart){prev=event;break;}
        }
      }
      const posts=[];
      for(let j=i+1;j<lines.length;j++){
        if(!/"kind"\s*:\s*"(?:action_start|observation)"/.test(lines[j]))continue;
        const event=JSON.parse(lines[j]);
        if(event.kind==='action_start' || event.utc*1000>Date.parse(row.audit.verified_at)+5)break;
        if(event.kind==='observation')posts.push(event.data.observation);
      }
      yield {row,before,start,end,posts,prevStart,prev};
    }
  }
}

function verifiedChange(row,before,after){
  const has=(o,...labels)=>labels.every(t=>o.elements.some(n=>n.text===t));
  if(row.group==='video'){
    const first=videoCards(before).slice(0,3),next=videoCards(after).slice(0,3);
    return has(after,row.query,'综合','播放多','新发布') && first.length>=2 && next.length>=2 &&
      next.some((v,i)=>v.text!==first[i]?.text);
  }
  if(row.actual.label==='高级筛选'){
    return !has(before,'出发车站','到达车站')&&has(after,row.query,'筛选','出发车站','到达车站');
  }
  const duration=o=>o.elements.map(n=>/^(\d{1,2})(?:小时|时)(\d{0,2})分?$/.exec(n.text)).filter(Boolean)
    .map(m=>Number(m[1])*60+Number(m[2]));
  const sorted=x=>x.length>1 && x.every((v,i)=>!i||x[i-1]<=v);
  return has(after,row.query,'火车')&&duration(before).length>1&&!sorted(duration(before))&&sorted(duration(after));
}

function checkTree(frame,o) {
  const view=frame.current_view;
  check(o?.id.slice(0,10)===view.id && o.focused_bundles.includes(view.app_id),'输入页面与 HDC 不一致');
  const key=e=>'k'+e.ref.split(':').at(-1);
  const controls=new Map(o.elements.filter(e=>e.ref).map(e=>[key(e),e]));
  for(const [id,t] of Object.entries(view.targets)){
    const n=controls.get(id),masked=t.operation==='open_video'&&/^其他公开视频 \d+$/.test(t.label);
    check(n && (masked || n.text?.trim().startsWith(t.label)),'候选控件与页面内容不匹配');
  }
  if(view.visible_order)check(isDeepStrictEqual(view.visible_order,videoCards(o).map(key)),'视频卡片顺序无法核实');
}

function verifyHdc(rows) {
  const matched=new Set();
  let timely=0, beforeTap=0;
  for(const {row,before,start,end,posts,prevStart,prev} of matchingEvents(rows)){
    const {actual,audit}=row,receipt=end.data.receipt;
    const pre=before?.data.observation;
    check(!matched.has(receipt.id),'同一回执出现在多个日志中');
    matched.add(receipt.id);
    check(receipt.execution_status==='succeeded' && receipt.observation_id===pre?.id &&
      actual.view===pre.id.slice(0,10) && start?.data.tool==='tap' && posts.length,'未找到完整触控链路');
    check([pre,...posts].every(o=>o.focused_bundles.includes(actual.app_id)),'前台应用发生变化');
    const search=prev?.data.observation, action=row.frames.at(-1).action;
    checkTree(row.frames[0],search);
    checkTree(row.frames.at(-1),pre);
    check(search.elements.some(e=>e.role==='TextInput' && e.text===row.query) &&
      prevStart.data.tool==='tap' && action.view===search.id.slice(0,10) &&
      search.elements.some(e=>e.ref===prevStart.data.arguments.target &&
        'k'+e.ref.split(':').at(-1)===action.target_id && e.text.trim()===action.label),
      '前置搜索操作未能独立确认');
    const clicked=pre.elements.find(e=>e.ref===start.data.arguments.target);
    check(clicked && 'k'+clicked.ref.split(':').at(-1)===actual.target_id && clicked.text.trim()===actual.label,
      '实际 HDC 触控与记录控件不一致');
    check(pre.elements.some(n=>n.text===row.query),'无法确认当前查询');
    check(Math.abs(start.utc*1000-Date.parse(audit.tap_at))<100 && before.utc*1000<=Date.parse(row.observed_at)+5 &&
      start.utc<=end.utc && end.utc*1000<Date.parse(audit.verified_at),'HDC 操作时间与实验记录不符');
    check(statSync(predictionFile(row)).mtimeMs<start.utc*1000 && Date.parse(audit.predicted_at)<start.utc*1000,
      '预测未能在该次 HDC 点击前写入磁盘');
    if(audit.verified)check(posts.some(p=>verifiedChange(row,pre,p)),'点击后页面变化未能独立核实');
    if(row.split==='test' && audit.verified && row.raw){
      if(Date.parse(audit.predicted_at)<start.utc*1000)beforeTap++;
      if(audit.lead_ms>0)timely++;
    }
  }
  check(matched.size===rows.length,'有回执未找到原始触控日志');
  return {matched_receipts:matched.size,returned_before_submission:timely,returned_before_hdc:beforeTap};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const rows=records();
  validateSnapshots(rows);
  const summary={planned:plan.length,...replay(rows,read('memory.json')),...verifyHdc(rows)};
  writeFileSync(new URL('audit.json',import.meta.url),JSON.stringify(summary,null,2)+'\n');
  console.log(summary);
}
