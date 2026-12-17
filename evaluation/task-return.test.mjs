import {test} from 'node:test';
import assert from 'node:assert/strict';
import {returnObservations,compareReturns} from './task-return.mjs';

const events=(apps,tasks='')=>[...apps].map((app,i)=>({app,s:1,t:1000*i,y:tasks[i]}));
const user=(id,apps,tasks)=>({user:id,events:events(apps,tasks)});

test('读取首次回访时不访问任何任务标签、事后上下文或未来记录',()=>{
  const seq=events('ABA').map(({app,t,s})=>({app,t,s,
    get y(){throw Error('label')},get context(){throw Error('context')}}));
  seq.push({get t(){throw Error('future')}});
  const {value:r}=returnObservations(seq).next();
  assert.equal(r.previous,0);
  assert.equal(r.i,2);
  assert.equal(r.direct,true);
  assert.deepEqual(r.personal.slice(0,r.path.length),r.path);
  assert.deepEqual(r.personal.slice(-3),[.5,.5,.5]);
});

test('连续应用段只生成一次回访，使用离开 A 前的最后一条观测，断点不连边',()=>{
  const sequence=events('AABBAACDA');
  const rows=[...returnObservations(sequence)];
  assert.deepEqual(rows.map(r=>[r.previous,r.i,r.direct]),[[1,4,true],[5,8,false]]);
  assert.equal(rows[0].path[0],Math.log1p(3));
  assert.equal(rows[1].personal.at(-1),2/3);
  for(const e of sequence.slice(4))e.s=2;
  assert.deepEqual([...returnObservations(sequence)].map(r=>r.i),[8]);
  sequence[1].t=sequence[0].t;
  assert.throws(()=>[...returnObservations(sequence)],/timeline/);
});

test('相同路径可有不同历史频率，当前观测不纳入自己的转移计数',()=>{
  const a=[...returnObservations(events('ABABA'))].at(-1);
  const b=[...returnObservations(events('ABCABA'))].at(-1);
  assert.deepEqual(a.path,b.path);
  assert.notDeepEqual(a.personal,b.personal);
  assert.equal(a.personal.at(-2),.75);
  assert.equal(b.personal.at(-2),.2);
});

test('真实任务只用于监督与评分。持续、打断后同任务及不同任务分开计数，用户不得交叉',()=>{
  const train=[user('t','ABACADA','1112112')],dev=[user('d','ABCA','1221')];
  const test=[user('a','ABA','111'),user('b','ABA','121'),user('c','ABCA','1222')];
  const result=compareReturns({train,dev,test}).test;
  const {all,direct}=result;
  assert.deepEqual([all.n,all.continuous,all.interrupted,all.different],[3,1,1,1]);
  assert.equal(direct.n,2);
  const changed=structuredClone(test);
  for(const person of changed)for(const e of person.events)e.y='constant';
  const rescored=compareReturns({train,dev,test:changed}).test.all;
  for(const arm of ['B','C']){
    assert.equal(all[arm].tp+all[arm].fp,rescored[arm].tp+rescored[arm].fp);
  }
  assert.equal(all.delta.gain-all.delta.loss,all.C.correct-all.B.correct);
  assert.throws(()=>compareReturns({train,dev,test:dev}),/Overlapping/);
  assert.throws(()=>compareReturns({train:[],dev,test}),/No training/);
});
