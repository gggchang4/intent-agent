import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {score,summarize} from './score.mjs';

const read=name=>JSON.parse(readFileSync(new URL('./results/'+name+'.json',import.meta.url),'utf8'));
const cases=read('report').cases;
const sample=id=>structuredClone(cases.find(c=>c.id===id));

test('跨会话、过期版本和错误前台不能命中，空答也必须对应当前观测',()=>{
  const miss={task:false,stage:false,intent:false,action:false,action_top3:false,next_task:false,on_time:false};
  for(const change of [
    o=>{o.schema_version++},o=>{o.session='other'},o=>{o.through_seq--},o=>{o.revision++},
    o=>{o.observed.view='wrong'},o=>{o.observed.foreground_app_id='other'},
    o=>{delete o.observed},o=>{delete o.revision},o=>{o.prediction_status='abstained'}
  ]){
    const row=sample('group-share');
    change(row.output);
    assert.deepEqual(score(row),miss);
  }
  const idle=sample('idle-refresh');
  idle.output.session='other';
  assert.deepEqual(score(idle),{...miss,on_time:null});
  const staleTree=sample('group-share');
  staleTree.frames.at(-1).context.foreground_app_id='other';
  assert.deepEqual(score(staleTree),miss);
});

test('按有效版本绑定按钮及对象，错对象不会计入首选、前三和按时命中',()=>{
  const revised=sample('revised');
  revised.frames.reverse();
  assert.deepEqual(score(revised),revised.scores);
  const row=sample('address'), actions=row.output.next_actions;
  row.latency_ms=1;
  assert.equal(score(row).on_time,true);
  actions[0].object_id=actions[1].object_id;
  const scores=score(row);
  assert.equal(scores.action,false);
  assert.equal(scores.action_top3,false);
  assert.equal(scores.on_time,false);
  assert.equal(scores.next_task,false);
  assert.equal(scores.task,true);
});

test('恢复任务需对应实际入口、对象和挂起任务的来源',()=>{
  for(const change of [
    t=>{t.object_id='other'},t=>{t.via_action_id='a2'},t=>{t.app_id='other'},
    t=>{t.resume_task_id='unknown'},t=>{t.resume_task_id=null},
    (_,prior)=>{prior.conversation_ref='other'},(_,prior)=>{prior.evidence=[41]},
    (_,prior)=>{prior.task_type='other'},(_,prior)=>{prior.app_id='other'}
  ]){
    const row=sample('group-share');
    change(row.output.next_tasks[0],row.output.suspended_tasks[0]);
    assert.equal(score(row).next_task,false);
    assert.equal(score(row).action,true);
  }
  const row=sample('address');
  row.output.next_tasks[0].object_id=row.output.next_actions[1].object_id;
  assert.equal(score(row).next_task,false);
});

test('新任务只核对可确认的目标应用，不从任务类型推断支付应用',()=>{
  const route=sample('group-route');
  route.output.next_tasks[0].app_id='other';
  assert.equal(score(route).next_task,false);
  const payment=sample('checkout-submit');
  assert.equal(payment.output.next_tasks[0].app_id,null);
  assert.equal(score(payment).next_task,true);
  payment.output.next_tasks[0].resume_task_id='other';
  assert.equal(score(payment).next_task,false);
});

test('历版合成报告的单条判定和汇总指标均可复算',()=>{
  for(const file of ['first-run',...['report','holdout'].flatMap(k=>['','-v2','-v3','-v4'].map(v=>k+v))]){
    const {cases,metrics}=read(file);
    for(const row of cases)assert.deepEqual(score(row),row.scores,file+' '+row.id);
    assert.deepEqual(summarize(cases),metrics,file);
  }
});
