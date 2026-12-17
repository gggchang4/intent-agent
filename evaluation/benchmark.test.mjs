import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assign,pairs,metrics,replay} from './benchmark.mjs';
import {interval} from './run.mjs';
import {sequenceEngine,selectSequence} from '../demo/sequence-engine.mjs';
import {applicable,contradicts} from '../demo/memory-policy.mjs';
import {fixedApplicable} from '../demo/sequence.mjs';

const event=(y,t,s=0,app=y)=>({y,t,s,app});
const train=[{user:'train',events:[event('A',1),event('B',2)]}];
test('用户划分与输入顺序无关，OOD 全部留出',()=>{
  const rows=Array.from({length:90},(_,i)=>({user:'u'+i,split:i<80?'id':'ood'}));
  const plan=assign('act2',rows);
  assert.deepEqual(plan,assign('act2',rows.toReversed()));
  assert.equal([...plan.values()].filter(x=>x==='test').length,10);
  assert.ok(rows.slice(80).every(r=>plan.get(r.user)==='test'));
  assert.throws(()=>assign('task',[rows[0],rows[0]]));
});
test('截点后的字段、测试用户以及后续会话均不能改变前一条预测',()=>{
  const run=y=>replay('fingertip',train,[
    {user:'u',events:[event('A',1),event(y,2,0,'target'),event('later',3)]},
    {user:'other',events:[event('A',1),event('x',2)]}]);
  const a=run('C'),b=run('D');
  assert.deepEqual(a[0].base,b[0].base);
  assert.deepEqual(a[0].personal,['B']);
  assert.equal(a.at(-1).evidence,null);
  assert.deepEqual([...pairs('androidintent',[event('done',1,1),event('open',2,2)])],[]);
  assert.throws(()=>[...pairs('task',[event('a',1),event('b',1)])]);
});
test('同一会话的短期选择可单独关闭，完整会话在下一次进入前写回',()=>{
  const events=[event('A',1),event('C',1),event('A',1),event('C',1),event('A',2,1),event('D',2,1)];
  const users=[{user:'u',events}];
  const full=replay('androidintent',train,users);
  const delayed=replay('androidintent',train,users,{previousSessionsOnly:true});
  assert.equal(full[2].evidence.support,1);
  assert.equal(delayed[2].evidence,null);
  assert.equal(delayed[3].evidence.support,2);
});
test('任务编号只产生目标，当前两条的应用及间隔产生上下文',()=>{
  const run=id=>[...pairs('task',[event('1',100,0,'A'),event(id,61000,0,'B')])][0];
  assert.equal(run('1').key,run('9').key);
  assert.equal(run('1').y,'continue');
  assert.equal(run('9').y,'new');
});
test('固定门槛与相对支持度的边界、群体强弱和反向证据',()=>{
  const e={support:4,total:6,recent:.65,rival:2,recentRival:.35,priorMargin:.25};
  assert.equal(fixedApplicable(e),true);
  assert.equal(fixedApplicable({...e,recent:.649}),false);
  const rule={mode:'relative',min:2,strength:12,recency:0};
  assert.equal(applicable(e,rule),false);
  assert.equal(applicable({...e,priorMargin:.1},rule),true);
  assert.equal(contradicts({...e,rival:5}),false);
  assert.equal(contradicts({...e,rival:6}),true);
});
test('真实序列接口隔离用户、关闭个性化、与离线重放一致',()=>{
  const service=sequenceEngine('lsapp',[...pairs('lsapp',train[0].events)]);
  const a=service.openUser(),b=service.openUser(),query={key:'A',exclude:'A'};
  const stream=[event('A',1),event('C',2),event('A',3),event('C',4),event('A',5),event('B',6)];
  const reference=replay('lsapp',train,[{user:'u',events:stream}]);
  for(const [i,{y,session,...input}] of [...pairs('lsapp',stream)].entries()){
    const first=a.predict(input);
    assert.deepEqual(first.predictions,selectSequence(reference[i],'lsapp').adaptive);
    assert.equal(first.predictions.includes(input.exclude),false);
    a.observe(input,y);
  }
  assert.deepEqual(b.predict(query).predictions,['B']);
  assert.equal(b.predict(query).evidence,null);
  assert.deepEqual(a.predict(query,{personalization:false}),b.predict(query));
});
test('两者皆错只计改动，空答计入分母，用户区间可复现',()=>{
  const samples=[{user:'a',base:['a'],fixed:['a'],adaptive:['b'],y:'c'},
    {user:'a',base:[],fixed:[],adaptive:['b'],y:'b'},
    {user:'b',base:['c'],fixed:['c'],adaptive:[],y:'c'}];
  assert.deepEqual(metrics(samples,'adaptive','fixed'),{top1:1,top3:1,changed:3,gain:1,loss:1,macro:.25});
  assert.deepEqual(interval(samples),interval(samples));
  assert.equal(interval(samples.slice(0,2)),null);
});
