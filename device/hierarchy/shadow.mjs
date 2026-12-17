import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {forecast,predict,prepare} from '../../demo/engine.mjs';
import {category} from '../../demo/hierarchy.mjs';
import {canUseBehavior,canUsePrediction,isCurrent} from '../../replay/chain.mjs';
import {evaluateActions} from '../../replay/evaluate.mjs';
import {sleep} from '../bridge.mjs';
import {planTarget,tapFact,ts} from '../probe.mjs';
import {captureFrames,observeTap} from './capture.mjs';

export function shadowDelay(args) {
  const values=args.filter(v=>v.startsWith('--delay-ms='));
  if(!values.length)return 1000;
  const value=values[0].slice('--delay-ms='.length);
  if(values.length!==1||!/^\d+$/.test(value)||Number(value)>10000)
    throw Error('请提供一个 0 到 10000 毫秒的点击间隔');
  return Number(value);
}

function localForecast(frames,early,now,start) {
  try {
    const earlyPacket=early(frames);
    return {earlyPacket,early_ms:now()-start,early_error:null};
  }catch(error){
    return {earlyPacket:null,early_ms:now()-start,early_error:error?.name??'Error'};
  }
}

function arrivalStatus(row,current,before){
  if(row.error)return 'error';
  if(!row.packet)return 'unfinished';
  if(!current)return 'stale';
  if(row.targetMs==null)return 'no_tap';
  return before?'ready':'late';
}

function score({earlyPacket,...row}) {
  const {packet,frames,arrivalMs,targetMs,audit,actual}=row;
  const input=frames.at(-1);
  const current=isCurrent(packet,input);
  const before=!!packet && targetMs!=null && arrivalMs<targetMs;
  const status=arrivalStatus(row,current,before);
  const usable=canUseBehavior(earlyPacket,input,{enabled:true,nowMs:row.early_ms,deadlineMs:targetMs});
  const result={...row,status,predicted_before_tap:before,early_usable:usable,
    early_behavior:earlyPacket?.next_behavior??null,early_observed:earlyPacket?.observed??null,
    early_engine_version:earlyPacket?.engine_version??null,
    lead_ms:packet && targetMs!=null?targetMs-arrivalMs:null};
  if(!audit.verified)return {...result,scores:null};
  const gate={enabled:true,nowMs:arrivalMs,deadlineMs:targetMs};
  const check={input,opportunity:row.id,packet,actual,targetMs,arrivalMs,deadlineMs:targetMs};
  const first=evaluateActions([check]),three=evaluateActions([check],3);
  assert.equal(first.opportunities,1);
  // 先确定采用哪一层，再核对实际行为；不能从两次预测中事后挑对的。
  const expected=category(actual);
  const behavior=current && packet.next_behavior?.type===expected;
  const timely=behavior && canUseBehavior(packet,input,gate);
  const quick=usable && result.early_behavior.type===expected;
  return {...result,scores:{behavior,top1:!!first.exact,top3:!!three.exact,
    timely_behavior:timely,timely_early_behavior:quick,timely_combined_behavior:usable?quick:timely,
    timely_top1:!!first.onTime && canUsePrediction(packet,input,gate),
    timely_top3:!!three.onTime && canUsePrediction(packet,input,gate)}};
}

function report(rows,delayMs) {
  const records=rows.map(score);
  const verified=records.filter(r=>r.scores);
  const summary={opportunities:verified.length,unverified:rows.length-verified.length};
  for(const status of ['ready','late','stale','error','unfinished'])
    summary[status]=verified.filter(r=>r.status===status).length;
  summary.early_usable=verified.filter(r=>r.early_usable).length;
  for(const metric of ['behavior','top1','top3','timely_behavior','timely_top1','timely_top3',
    'timely_early_behavior','timely_combined_behavior'])
    summary[metric]=verified.filter(r=>r.scores[metric]).length;
  return {delay_ms:delayMs,summary,records};
}

function bindTap(view,frames,plan){
  const input=frames.at(-1),v=input.current_view;
  const key=planTarget(view,plan.label,plan.entity);
  assert.deepEqual(v,view.input);
  const node=view.nodes[key];
  assert(v.app_id===input.context.foreground_app_id && Object.keys(v.targets).length>=2 &&
    v.targets[key].actions.includes('tap') && node?.source==='ui_tree' && node.ref,'点击绑定失效');
  const actual=tapFact(view,key);
  const ctx=prepare(frames),choice=ctx.options.find(c=>c.type==='tap'&&c.target_id===key);
  assert(ctx.last===input && choice?.object_id,'当前窗口或点击对象失效');
  return {node,actual,choice};
}

// 每个脚本进程独立运行。时延都相对本次请求派发，墙钟只用于对照 HDC 日志。
export function createShadow({history=[],delayMs=1000,run=predict,early=forecast,now=()=>performance.now(),pause=sleep}={}) {
  assert(Number.isInteger(delayMs)&&delayMs>=0&&delayMs<=10000);
  const rows=[],pending=[],seen=new Set();
  let closed=false;
  async function fullForecast(row,start) {
    try {
      const answer=await run(row.frames,history);
      if(closed)return;
      if(!answer?.output?.observed || !Array.isArray(answer.output.next_actions) ||
         !Array.isArray(answer.output.next_tasks))throw Error('无效预测');
      row.arrivalMs=now()-start;
      row.packet=answer.output;
      row.model=answer.model;
      row.engine_version=answer.engine_version;
    }catch(error){
      if(closed)return;
      row.error=error?.name??'Error';
      row.error_ms=now()-start;
    }
  }
  async function measure(d,view,frames,plan,verify,wait=800) {
    assert(!closed&&!seen.has(plan.id),'影子采集已结束或编号重复');
    const frozen=captureFrames(frames);
    const {node,actual,choice}=bindTap(view,frozen,plan);
    const row={id:plan.id,scene:plan.scene,frames:frozen,started_at:ts(),arrivalMs:null,
      targetMs:null,packet:null,actual:null,audit:{tree_ms:view.o.elapsed,verified:false}};
    rows.push(row);
    seen.add(row.id);
    const start=now();
    // 先安排点击，再派发只读前缀。下一个截点不等待前一个推理。
    const timer=pause(delayMs);
    pending.push(Promise.resolve().then(()=>fullForecast(row,start)));
    Object.assign(row,localForecast(frozen,early,now,start));
    await timer;
    assert(now()-view.o.stamp<12000,'控件树超时');
    const eventAt=ts();
    row.audit.tap_at=eventAt;
    row.targetMs=now()-start;
    const receipt=await d.act('tap',{target:node.ref});
    row.audit.receipt_id=receipt.id;
    row.audit.execution_status=receipt.execution_status;
    assert.equal(receipt.execution_status,'succeeded');
    row.actual={...actual,operation:choice.operation,object_id:choice.object_id};
    const {after,verified}=await observeTap(d,wait,verify);
    row.audit.verified=verified;
    row.audit.verified_at=ts();
    return {after,actual,eventAt,verified};
  }
  async function finish(graceMs=3000) {
    let timer;
    try {
      await Promise.race([Promise.all(pending),new Promise(resolve=>{timer=setTimeout(resolve,graceMs)})]);
    }finally{
      clearTimeout(timer);
      closed=true;
    }
    return report(rows,delayMs);
  }
  return {measure,done:id=>seen.has(id),finish};
}

// 只重跑冻结前缀的本地预测。原模型结果和实际点击窗口均来自文件。
export function replayShadow(archive,{early=forecast,now=()=>performance.now()}={}) {
  const rows=archive.records.map(r=>({...r,...localForecast(structuredClone(r.frames),early,now,now())}));
  return {source:'同前缀离线重放，仅本地预测重新计时',...report(rows,archive.delay_ms)};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  if(process.argv[2]!=='--replay'||!process.argv[3])throw Error('使用 --replay <results.json>');
  const {source,summary,records}=replayShadow(JSON.parse(readFileSync(process.argv[3],'utf8')));
  console.log(JSON.stringify({source,summary,early_ms:records.map(r=>r.early_ms)},null,2));
}
