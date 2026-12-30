import test from 'node:test';
import assert from 'node:assert/strict';
import { forecast } from '../demo/runtime/prepare.mjs';
import { learnTransition as learnForegroundTransition } from '../demo/forecast/learning.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import {pairedCases} from './fixtures/cases.mjs';
import {observed, route, share, phone} from './fixtures/request-evidence.mjs';

const at=t=>new Date(t).toISOString();
const owner='same-user';
function trial(i,choice='first',destination='C'){
  const start=Date.UTC(2026,1,10)+i*100000;
  const session='s'+i;
  const frame=(app,seq)=>({session,schema_version:1,seq,revision:0,action:null,kind:'state_change',
    event_at:at(start+seq*1000),available_at:at(start+seq*1000+50),context:{user_ref:owner,foreground_app_id:app},
    system_actions:[],current_view:null});
  const a=frame('A',1),b=frame('B',2),last=frame('B',3),next=frame(destination,4);
  b.current_view={app_id:'B',app_build:'1',id:'view'+i,window:'win',page:'tools',entities:{e:{name:'private title'}},
    targets:{picked:{operation:'tab',actions:['tap'],label:choice,entity_ref:'e'}}};
  last.current_view={...structuredClone(b.current_view),id:'new',page:choice};
  last.kind='user_action';
  last.action={app_id:'B',type:'tap',window:'win',view:b.current_view.id,target_id:'picked',label:choice,match:'event_source'};
  return {frames:[a,b,last],next,audit:{verified:true,receipt_id:'verif-'+i}};
}
function entry({frames,next,audit,options}){
  return learnForegroundTransition(frames,next,audit,options);
}
function history(){
  return Array.from({length:6},(_,i)=>entry(trial(i,i%2?'second':'first',i%2?'A':'C')));
}
const rank=(frames,foregroundHistory)=>forecast(frames,{foregroundHistory}).foreground_forecast;
const plain=rows=>rows.map(({transition,...r})=>r);

test('同一 A → B 路径中，只有操作线索确实区分历史去向时才改变首选',async()=>{
  const rows=history(),{frames}=trial(7);
  const blind=rank(frames,plain(rows)),after=rank(frames,rows);
  const other=trial(7,'second').frames;
  assert.deepEqual(blind,rank(other,plain(rows)));
  const predictions=[after,rank(other,rows)].map(p=>p.destinations[0].app_id);
  assert.deepEqual(predictions,['C','A']);
  assert.equal(predictions.filter(app=>app!==blind.destinations[0].app_id).length,1);
  assert.equal(after.destinations[0].app_id,'C');
  assert.equal(after.transition_evidence.support,3);
  assert.equal(after.transition_evidence.comparison_support,0);
  assert.deepEqual(after.outside,blind.outside);
  assert.equal(rank(trial(8,'second').frames,rows).destinations[0].app_id,'A');
  assert.equal(rank(trial(9,'new tab').frames,rows).transition_evidence,undefined);
  const raw=JSON.stringify(rows);
  assert.ok(!raw.includes('first')&&!raw.includes('private title')&&!raw.includes('verif-'));
  const run=await predict(frames,[],async payload=>{
    assert.ok(!JSON.stringify(payload).includes(rows[0].transition.key));
    return {proposal:{task:'other',intent:'other',actions:[]}};
  },{foregroundHistory:rows});
  assert.deepEqual(run.output.foreground_forecast,after);
  assert.equal(JSON.stringify(rows),raw);
});

test('历史未核验、窗口错位、动作被覆盖、时间先后错误均不学习',()=>{
  for(const edit of [
    x=>x.audit.verified=false,x=>x.audit.receipt_id='',
    x=>x.next.seq++,x=>x.next.session='other',x=>x.next.context.user_ref='other',
    x=>x.next.context.foreground_app_id='B',x=>x.next.event_at=x.frames.at(-1).available_at,
    x=>x.frames[2].action.label='other',x=>x.frames[2].action.view='new',
    x=>x.frames[2].action.match='guess',x=>x.frames[1].context.personalization=false,
    x=>x.frames[1].current_view.targets.dup=x.frames[1].current_view.targets.picked
  ]){
    const x=trial(3);edit(x);
    assert.equal(entry(x),null,String(edit));
  }
});

test('同会话、跨人、重复回执、未到达、过期及与其他操作相同的倾向不能加票',()=>{
  const {frames}=trial(8);
  for(const change of [
    r=>r[0].s=frames[0].session,r=>r[0].user_ref='someone',r=>r[0].s=r[2].s,
    r=>r[0].transition.receipt=r[2].transition.receipt,
    r=>r[0].available_at=frames[0].event_at,r=>r[0].transition.path='invalid',
    r=>r[0].t-=32*86400000,r=>r[0].app='A',r=>r.forEach(x=>x.app='C')
  ]){
    const rows=history();change(rows);
    assert.equal(rank(frames,rows).transition_evidence,undefined,String(change));
  }
  const {frames:other}=trial(9);
  other.at(-1).context.personalization=false;
  assert.deepEqual(rank(other,history()),rank(other,[]));
  const log=history(),next=structuredClone(frames.at(-1));
  next.revision++;next.available_at=at(Date.parse(next.available_at)+20);
  next.action.view='stale';
  const full=[...frames,next],options={asOf:frames.at(-1).available_at,foregroundHistory:log};
  assert.equal(forecast(full,options).foreground_forecast.transition_evidence.support,3);
  assert.equal(rank(full,log).transition_evidence,undefined);
});

test('同一控件页可按已绑定的请求检索，历史不保存地点、群名或模型猜测',()=>{
  function example(i,index,app){
    const {frames}=pairedCases()[index];
    for(const f of frames){
      f.session='example'+i;f.context.user_ref=owner;
      for(const key of ['available_at','event_at'])f[key]=at(Date.parse(f[key])+i*60000);
    }
    const last=frames.at(-1),t=Date.parse(last.available_at)+500;
    const next={...last,seq:last.seq+1,context:{...last.context,foreground_app_id:app},event_at:at(t),available_at:at(t+40),
      kind:'state_change',action:null,current_view:null};
    return {frames,next,audit:{verified:true,receipt_id:'v-'+i},options:observed(frames,[route,share,phone][index])};
  }
  const rows=Array.from({length:6},(_,i)=>entry(example(i,i%2?1:2,i%2?'app_chat':'dialer')));
  assert.ok(!JSON.stringify(rows).includes('餐厅'));
  const withRequest = ({frames,options}) => forecast(frames,{...options,foregroundHistory:rows}).foreground_forecast;
  const p=withRequest(example(7,2,'unused'));
  assert.equal(p.transition_evidence.source,'request');
  assert.equal(p.destinations[0].app_id,'dialer');
  assert.equal(withRequest(example(8,0,'unused')).transition_evidence,undefined);
});

test('未见操作通过能力声明参与切换核验，无角色或引用冲突时不计票', () => {
  const sample = trial(2);
  const view = sample.frames[1].current_view;
  const target = view.targets.picked;
  target.operation = 'organize';
  assert.equal(entry(sample), null);
  target.behavior = 'tab';
  const row = entry(sample);
  assert.equal(row.transition.kind, 'control');
  assert.doesNotMatch(JSON.stringify(row), /organize|first|private title/);
  view.targets.copy = structuredClone(target);
  assert.equal(entry(sample), null);
});
