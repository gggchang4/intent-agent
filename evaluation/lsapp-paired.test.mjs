import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compareApps} from './lsapp-paired.mjs';

const stub=rank=>({openUser:()=>({advance({app}){
  return {destinations:rank(app).map(app_id=>({app_id}))};
}})});

test('冻结对照完整排名先过滤再截前三，保留原始上下文，标签按合并访问配对',()=>{
  const raw=['A','home','A','B','home','C','locked','A','screen_off','D'];
  const users=[{user:'u',events:raw.map((app,t)=>({app,t,s:1,get y(){throw Error('leak')}}))}];
  const seen=[];
  const old=stub(id=>{
    seen.push(id);
    return ['home',id,'Y','X',id==='B'?'C':'B','Z'];
  });
  const current=stub(id=>[id==='B'?'C':'B','Y','X','Z']);
  const result=compareApps(users,old,current);
  assert.deepEqual(seen,raw);
  assert.equal(result.visits,5);
  assert.equal(result.no_target,3);
  assert.equal(result.overall.n,2);
  assert.equal(result.first.n,1);
  assert.equal(result.non_return.n,1);
  assert.equal(result.overall.frozen.top3,2);
  assert.equal(result.overall.paired.gain,2);
  assert.equal(result.overall.paired.loss,0);
  assert.throws(()=>compareApps(users,old,stub(()=>['Y','X'])),assert.AssertionError);
});

test('缺候选按未命中计分，上一应用只在本会话已知时可返回',()=>{
  const users=[{user:'u',events:['A','B','A','B','C'].map((app,t)=>({app,t,s:t>=3?2:1}))}];
  const empty=stub(()=>[]);
  const result=compareApps(users,empty,empty);
  assert.equal(result.empty_pool,3);
  assert.equal(result.out_of_pool,3);
  assert.equal(result.overall.n,3);
  assert.equal(result.overall.retrained.top1,0);
  assert.equal(result.overall.previous.top1,1);
  assert.equal(result.non_return.n,0);
  assert.equal(result.non_return.retrained.hit1_pct,null);
});
