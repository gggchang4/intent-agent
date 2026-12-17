import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {evaluateDev,selectionFor,userFolds} from './selection.mjs';
import {publishDevelopment,publishReport} from './artifacts.mjs';
import {fitNext} from './next-fit.mjs';

const users=Array.from({length:10},(_,i)=>({
  user:'u'+i,
  events:[0,0,1,1].map((s,t)=>({s,t,app:'app'+(t%2),y:'label'+i}))
}));

test('五折按用户固定分组，每位用户只验证一次，训练集不含该用户',()=>{
  const folds=userFolds(users);
  const membership=groups=>groups.map(f=>f.users.map(u=>u.user));
  assert.equal(folds.length,5);
  assert.deepEqual(membership(folds),membership(userFolds(users.toReversed())));
  assert.deepEqual(membership(folds).flat().sort(),users.map(u=>u.user));
  for(const fold of folds){
    assert.equal(fold.model.prior.size,8);
    for(const u of fold.users)assert.ok(!fold.model.prior.has(u.events[0].y));
  }
});

test('两轮选参使用相同的会话内相邻对，下一步打分无需读取当前真值',()=>{
  const env=userFolds(users)[0];
  const cfg={appStrength:1,local:12,width:4,power:.55,confidence:0,anchor:0,strength:1,decay:1};
  const {n,top1,top3}=evaluateDev(env,cfg);
  assert.equal(n,4);
  assert.equal(evaluateDev(env,cfg,'recognition').n,n);
  const masked=structuredClone(env.users);
  for(const {events} of masked)for(const i of [0,2]){
    Object.defineProperty(events[i],'y',{get(){throw Error('unexpected segment-start label')}});
  }
  assert.deepEqual(evaluateDev({...env,users:masked},cfg,'next'),{n,top1,top3});
});

test('选中策略须确实参与搜索，空策略与缺项分别处理，属性顺序不影响匹配',()=>{
  const entry={id:'demo',selected:{recent:1,app:.5},search:[{next:null},{next:{app:.5,recent:1}}]};
  const lookup=(items,policies)=>selectionFor(items,'demo',policies,'next');
  const policy={demo:entry.selected};
  assert.equal(lookup([entry],policy).selected,entry.search[1]);
  assert.equal(lookup([{...entry,selected:null}],{demo:null}).selected,entry.search[0]);
  assert.throws(()=>lookup([],policy),/one development record/);
  assert.throws(()=>lookup([entry,entry],policy),/one development record/);
  assert.throws(()=>lookup([entry],{}),/missing policy/);
  assert.throws(()=>lookup([entry],{demo:null}),/differs/);
  assert.throws(()=>lookup([{...entry,search:[]}],policy),/missing from search/);
  assert.throws(()=>fitNext({id:'demo'},{}),/Missing recognition policy/);
});

test('--check 对比原始字节，换行不符或文件缺失均不写入',t=>{
  const dev=[{id:'demo',selected:null}],report={text:'验证'};
  const files=new Map([
    ['sample-dev.json',JSON.stringify(dev,null,2)+'\n'],
    ['sample-policy.json','{\n  "demo": null\n}\n'],
    ['sample-results.json','{\n  "text": "验证"\n}\n'],
    ['sample.html','<p>验证</p>']
  ]);
  const argv=process.argv;
  t.mock.method(fs,'readFileSync',url=>{
    const file=url.pathname.split('/').at(-1);
    if(!files.has(file))throw Error('missing '+file);
    return Buffer.from(files.get(file));
  });
  t.mock.method(fs,'writeFileSync',()=>assert.fail('unexpected write'));
  t.mock.method(console,'log',()=>{});
  syncBuiltinESMExports();
  try{
    process.argv=[...argv,'--check'];
    publishDevelopment('sample',dev);
    publishReport('sample',report,'<p>验证</p>');
    assert.throws(()=>publishReport('sample',report,'<p>验证</p>\n'),/sample.html changed/);
    files.delete('sample-policy.json');
    assert.throws(()=>publishDevelopment('sample',dev),/missing sample-policy/);
  }finally{
    process.argv=argv;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
