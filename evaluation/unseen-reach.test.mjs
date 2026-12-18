import assert from 'node:assert/strict';
import test from 'node:test';
import {pathReach} from './unseen-reach.mjs';

function trace(...sessions) {
  const events = sessions.flatMap((word,s) => [...word].map(app => ({app,s})));
  return {user:'fixture',events:events.map((e,t) => ({...e,t}))};
}
const counts = group => Object.fromEntries(Object.entries(group).map(([key,{n}]) => [key,n]));

test('只看已结束会话，首次切换单列，改写最后目的地不改变可达性',() => {
  const report = end => pathReach([trace('ABCABX','AB'+end)]);
  assert.deepEqual(report('X'),report('Y'));
  assert.deepEqual(counts(report('Y').complete),
    {first:2,unseen:5,sparse:0,supported:0,diverse:0,contrast:0});
  assert.equal(report('Y').optimistic.sparse.n,1);
});

test('重复路径每会话仅一票，方向、用户和会话边界独立',() => {
  const {complete,n,users} = pathReach([trace('ABCABCABCABCABCABC','ABX','BAX'),
    {...trace('ABX'),user:'another'}, {...trace('A','B'),user:'no-switch'}]);
  assert.equal(users,2);
  assert.equal(n,23);
  assert.deepEqual(complete.sparse,{n:1,users:1});
  assert.equal(complete.supported.n,0);
  assert.equal(complete.first.n+complete.unseen.n+complete.sparse.n+complete.supported.n,n);
});

test('六票仅为起点，单一去向、5比1、4比2分别核算',() => {
  for (const [choices,diverse,contrast] of [['CCCCCC',0,0],['CCCCCD',1,0],['CCCCDD',1,1]]) {
    const row = trace(...[...choices].map(c => 'AB'+c),'ABZ');
    const {complete,optimistic} = pathReach([row]);
    assert.deepEqual(complete,optimistic);
    assert.deepEqual(counts(complete),{first:7,unseen:1,sparse:5,supported:1,diverse,contrast});
  }
});

test('冲突会话完整记录时弃票，乐观上界也只能提供一票',() => {
  const {complete,optimistic} = pathReach([trace('ABC','ABC','ABC','ABD','ABD','ABCABD','ABZ')]);
  assert.equal(complete.supported.n,0);
  assert.equal(optimistic.supported.n,1);
  assert.equal(optimistic.contrast.n,1);
});

test('30 天看历史目标时刻，按当前会话开始冻结，临界日期包含在内',() => {
  for (const extra of [0,1]) {
    const {events} = trace('ABC','XABD');
    const cutoff = events[2].t + 30*86400000 + extra;
    for (const [i,e] of events.slice(3).entries()) e.t = cutoff+i*1000;
    const {complete} = pathReach([{user:'x',events}]);
    assert.equal(complete.sparse.n,1-extra);
  }
});

test('4096 条按原始前台事件计数，历史路径绑定在目标事件上',() => {
  for (const extra of [0,1]) {
    const row = trace('ABC',...Array(4095+extra).fill('X'),'ABD');
    assert.equal(pathReach([row]).complete.sparse.n,1-extra);
  }
});

test('拒绝交错会话、乱序观测、同一会话重复访问和重复用户',() => {
  const mixed = trace('AB','CD','EF');
  mixed.events.at(-1).s = 0;
  assert.throws(() => pathReach([mixed]),/session/);
  const tied = trace('AB');
  tied.events[1].t = 0;
  assert.throws(() => pathReach([tied]),/chronology/);
  assert.throws(() => pathReach([trace('AA')]),/distinct/);
  assert.throws(() => pathReach([trace('A'),trace('B')]),/duplicate/);
});
