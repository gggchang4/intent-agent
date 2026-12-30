import test from 'node:test';
import assert from 'node:assert/strict';
import {appVisits,openingClock} from '../demo/observation/visits.mjs';
import { forecast, prepare } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import {present} from '../demo/delivery/output.mjs';
import {readAgent2,toAgent2} from '../demo/agent2.mjs';

const iso=t=>new Date(t).toISOString();
const obs=(app,t,s='one')=>({app,t,s});
const frame=(app,i)=>{
  const time=iso(1_000_000+i*1000);
  return {schema_version:1,seq:i+1,session:'live',revision:0,kind:'state_change',action:null,
    context:{foreground_app_id:app,user_ref:'u'},current_view:null,system_actions:[],
    event_at:time,available_at:time};
};

test('先切段再跳过桌面与短浮层，合并相同应用并保留首个时间',()=>{
  const raw=[obs('A',0),obs('home',10),obs('A',20),obs('system_overlay',100),obs('system',4800),
    obs('B',5100),obs('com.ohos.sceneboard',5200),obs('locked',5300),obs('C',5400),
    obs('system',5500),obs('system_overlay',5600),obs('D',10501),obs('screen_off',10600),
    obs('D',10700),obs('home',10800,'two'),obs('E',10900,'two')];
  assert.deepEqual([...appVisits(raw)],[obs('A',0,1),obs('B',5100,1),obs('C',5400,2),
    obs('D',10501,3),obs('D',10700,4),obs('E',10900,5)]);
  const open=openingClock();
  assert.equal(open(obs('A',5)).from,null);
  assert.equal(open(obs('home',6)),null);
  assert.throws(()=>open(obs('locked',5)),/Unordered/);
  assert.throws(()=>open(obs('B',6)),/Unordered/);
  assert.deepEqual(open(obs('B',10006)),{from:'A',gap:10001,segment:1});
});

test('原始前缀包含桌面，任务来源、最近应用和切换时钟取同一路径，截点不能预读',async()=>{
  const ids=['X','home','A','home','A','B'],frames=ids.map(frame);
  const asOf=frames[4].available_at;
  const ctx=prepare(frames,[],{asOf,prefixOnly:true});
  assert.deepEqual(ctx.payload.trajectory.map(t=>t.foreground),ids.slice(0,5));
  assert.equal(ctx.taskContext.from_app_id,'X');
  assert.equal(ctx.taskContext.source_seq,1);
  assert.equal(ctx.taskContext.entry_seq,3);
  assert.equal(ctx.foreground.age_ms,2000);
  assert.deepEqual(ctx.foreground.recent_app_ids,['A','X']);
  assert.deepEqual(ctx.foreground.destinations,[{app_id:'X',rank_weight:1}]);
  assert.equal(ctx.foreground.outside,null);
  const options={asOf:frames[3].available_at,installedApps:['Z','X','home']};
  const home=forecast(frames,options);
  assert.equal(home.foreground_forecast,null);
  const envelope=toAgent2(present(home));
  assert.equal(envelope.meta.foreground_app_id,'home');
  assert.deepEqual(envelope.semantic.next_app,{status:'unknown_foreground',app_ids:[]});
  const full=await predict(frames,[],async payload=>{
    assert.equal(payload.trajectory.at(-1).foreground,'home');
    assert.equal(payload.app_choices,undefined);
    return {model:'offline',proposal:{task:null,intent:null,actions:[]}};
  },{...options,semanticFusion:'dependency'});
  assert.equal(full.output.foreground_forecast,null);
  assert.deepEqual(toAgent2(present(full.output)).semantic.next_app,envelope.semantic.next_app);
});

test('锁屏、熄屏及超过五秒的系统浮层使复用的会话编号断开',()=>{
  for(const stop of ['locked','screen_off','system_overlay','unknown','session_end']){
    const frames=['X','home',stop,'B'].map(frame);
    if(stop==='system_overlay')frames[3].event_at=frames[3].available_at=iso(1_007_001);
    const ctx=prepare(frames,[],{prefixOnly:true});
    assert.equal(ctx.taskContext,null);
    assert.deepEqual(ctx.foreground.recent_app_ids,['B']);
    assert.equal(ctx.foreground.candidate_count,0);
    assert.equal(ctx.foreground.age_ms,null);
    assert.ok(!ctx.payload.trajectory.some(t=>t.foreground==='X'));
  }
});

test('历史时长包含桌面等待，重复打开同一应用不产生第二个时长样本',()=>{
  const raw=[],projected=[];
  for(let i=0;i<20;i++){
    const event=(app,ms)=>({...obs(app,i*30000+ms,'s'+i),user_ref:'u'});
    const a=event('A',0),b=event('B',7000);
    raw.push(a,event('home',10),event('A',6400),event('system_overlay',6500),b,
      event('home',8000),event('locked',9000),event('C',10000));
    projected.push(a,b,{...event('C',10000),s:'other-'+i});
  }
  const frames=['X','A','home','A'].map(frame);
  const rank=foregroundHistory=>forecast(frames,{foregroundHistory}).foreground_forecast;
  const f=rank(raw);
  assert.deepEqual(f,rank(projected));
  assert.equal(f.timing.global_support,20);
  assert.equal(f.timing.app_support,20);
  assert.equal(f.timing.median_remaining_ms,5000);
  assert.equal(f.age_ms,2000);
  assert.equal(f.candidate_count,3);
});

test('模型超时沿用当时的本地预判，新帧到达后拒收旧包',async()=>{
  const frames=['X','home','A'].map(frame);
  const options={installedApps:['X','A','B'],semanticFusion:'dependency'};
  const prior=forecast(frames,options);
  const result=await predict(frames,[],async()=>{
    frames.push(frame('B',3));
    throw new DOMException('timeout','TimeoutError');
  },options);
  assert.deepEqual(result.output,prior);
  assert.equal(result.dependency.reason,'timeout');
  const gate={enabled:true,nowMs:1,deadlineMs:100};
  assert.equal(readAgent2(toAgent2(present(result.output)),frames.at(-1),gate),null);
});
