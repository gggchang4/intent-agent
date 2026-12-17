import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {createShadow,replayShadow,shadowDelay} from './hierarchy/shadow.mjs';
import {records} from './hierarchy/audit.mjs';

const cases=records('validation/records/').filter(r=>r.audit.verified);
const sample=cases.find(r=>r.scores.after.rank===1);
const reply=r=>({output:structuredClone(r.after),model:'fixture'});

// 只在内存中使用已冻结的语义帧。模拟设备没有 HDC 通道。
function simulate(run,{verified=true,early}={}) {
  let clock=0;
  const taps=[];
  const session=createShadow({run,early,delayMs:100,now:()=>clock,
    pause:async ms=>{await tick();clock+=ms}});
  const device={
    async act(action,{target}){
      assert.equal(action,'tap');
      taps.push(target);
      return {id:'fake-'+taps.length,execution_status:'succeeded'};
    },
    async observe(){return {verified}}
  };
  function step(id,r=sample,frames=structuredClone(r.frames),age=0) {
    const {target_id:key,label,region}=r.actual;
    const view={input:frames.at(-1).current_view,o:{stamp:clock-age,elapsed:44},
      nodes:{[key]:{source:'ui_tree',ref:'fixture-'+key}}};
    return session.measure(device,view,frames,{id,label,entity:region},o=>o.verified);
  }
  return {...session,taps,step};
}

test('下一次点击不等上一轮预测，延迟响应只接触已冻结的前缀',async()=>{
  const pending=Promise.withResolvers(),seen=[];
  const s=simulate(async (...args)=>{
    assert.equal(args.length,2);
    seen.push(args[0]);
    return seen.length===1?pending.promise:reply(sample);
  });
  const frames=structuredClone(sample.frames);
  assert.equal((await s.step('first',sample,frames)).verified,true);
  frames.push({seq:999,actual:'future'});
  frames[0].context.future=true;
  await s.step('second');
  assert.equal(s.taps.length,2);
  assert.equal(seen[0].length,sample.frames.length);
  assert.equal(seen[0][0].context.future,undefined);
  pending.resolve(reply(sample));
  const {records:[a,b],summary}=await s.finish();
  assert.equal(a.status,'late');
  assert.equal(a.lead_ms,-100);
  assert.equal(b.status,'ready');
  assert.equal(b.lead_ms,100);
  assert.equal(summary.top1,2);
  assert.equal(summary.timely_top1,1);
});

function local(type=sample.gold_behavior){
  return {...structuredClone(sample.after),next_actions:[],next_tasks:[],prediction_status:'abstained',
    next_behavior:type?{type,specificity:'behavior_only',action_ids:[]}:null};
}

test('本地命中不计入完整模型，组合优先采用有效本地结果，即使它猜错',async()=>{
  const stale=local();
  stale.revision++;
  const localRuns=[()=>local(),()=>local('wrong'),()=>local(null),()=>stale,()=>{throw Error('fixture')}];
  let first=true;
  const s=simulate(()=>{
    if(first){first=false;throw Error('full prediction failed')}
    return reply(sample);
  },{early:frames=>{
    assert.deepEqual(frames.map(f=>f.seq),sample.frames.map(f=>f.seq));
    return localRuns.shift()();
  }});
  for(const id of ['local','wrong','empty','stale','failed'])await s.step(id);
  const {records,summary}=await s.finish();
  assert.deepEqual(records.map(r=>r.early_usable),[true,true,false,false,false]);
  assert.deepEqual(records.map(r=>r.scores.timely_combined_behavior),[true,false,true,true,true]);
  assert.equal(summary.timely_early_behavior,1);
  assert.equal(summary.timely_behavior,4);
  assert.equal(summary.timely_combined_behavior,4);
  assert.equal(records[0].early_behavior.type,sample.gold_behavior);
  assert.equal(records[4].early_error,'Error');
});

test('同前缀离线重放不调用完整推理，不覆盖原件，点击同刻本地结果不可用',async()=>{
  const s=simulate(()=>reply(sample),{early:()=>local(null)});
  await s.step('a');
  const archive=await s.finish(),saved=structuredClone(archive);
  const times=[0,100];
  const result=replayShadow(archive,{early:(...args)=>{
    assert.equal(args.length,1);
    assert.deepEqual(args[0],saved.records[0].frames);
    return local('wrong');
  },now:()=>times.shift()});
  assert.match(result.source,/离线/);
  assert.equal(result.records[0].early_ms,100);
  assert.equal(result.summary.early_usable,0);
  assert.equal(result.summary.timely_combined_behavior,1);
  assert.deepEqual(archive,saved);
});

test('同刻到达、旧视图、模型失败和未完成均不增加及时命中',async()=>{
  const late=Promise.withResolvers(),missing=Promise.withResolvers();
  const old=reply(sample);
  old.output.revision++;
  const runs=[()=>late.promise,()=>old,()=>{throw Error('fixture')},()=>missing.promise];
  const s=simulate(()=>runs.shift()());
  await s.step('equal');
  late.resolve(reply(sample));
  await tick();
  for(const id of ['stale','error','missing'])await s.step(id);
  const result=await s.finish(0);
  assert.deepEqual(result.records.map(r=>r.status),['late','stale','error','unfinished']);
  assert.equal(result.records[0].lead_ms,0);
  assert.equal(result.summary.opportunities,4);
  assert.equal(result.summary.timely_top1,0);
  assert.equal(result.summary.timely_behavior,0);
  missing.resolve(reply(sample));
  await tick();
  assert.equal(result.records[3].packet,null);
});

test('模拟复测 27 条的历史快照，时间充足时复现归档行为和精确按钮分数',async()=>{
  const queue=[...cases],s=simulate(()=>reply(queue.shift()));
  for(const r of cases)await s.step(r.id,r);
  const {summary}=await s.finish();
  assert.equal(summary.opportunities,27);
  assert.equal(summary.timely_behavior,25);
  assert.equal(summary.timely_top1,16);
  assert.equal(summary.timely_top3,22);
});

test('未核验动作单列，过期页面和重复机会不点击，拒绝异常脚本间隔',async()=>{
  const s=simulate(()=>reply(sample),{verified:false});
  await s.step('a');
  await assert.rejects(s.step('a'),/重复/);
  await assert.rejects(s.step('b',sample,structuredClone(sample.frames),12000),/超时/);
  assert.equal(s.taps.length,1);
  const {summary}=await s.finish();
  assert.equal(summary.opportunities,0);
  assert.equal(summary.unverified,2);
  assert.equal(shadowDelay(['clock','--shadow','--validation','--delay-ms=1200']),1200);
  assert.equal(shadowDelay([]),1000);
  for(const value of ['-1','1.25','NaN','10001',''])
    assert.throws(()=>shadowDelay(['--delay-ms='+value]));
});
