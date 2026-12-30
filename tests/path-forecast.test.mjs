import test from 'node:test';
import assert from 'node:assert/strict';
import { appForecast } from '../evaluation/forecast-baseline.mjs';
import {pathContexts,pathForecast,pathRank} from '../demo/forecast/path.mjs';

const events=(apps,s=1,start=0)=>Array.from(apps,(app,i)=>({app,t:start+i*1000,s,
  get y(){throw Error('label leak')},get context(){throw Error('context leak')},
  get returning(){throw Error('future leak')}
}));
const ids=out=>out.destinations.map(c=>c.app_id);

test('回放评测和在线输出一致，独立集合外提名、无上一应用及冷启动保持 V6',()=>{
  const history=[...events('AAABCADABABABCAB'),...events('EBFABCCAB',2,20000)];
  for(const train of [[],[{events:events('ABCDEFXY')}]]){
    const old=appForecast(train).openUser(),live=pathForecast(train).openUser();
    const replay=pathContexts(train).openUser();
    for(const event of history){
      const fixed=old.advance(event),out=live.advance(event),ctx=replay.advance(event);
      assert.deepEqual(ctx.output,fixed);
      assert.deepEqual(pathRank(ctx),out);
      assert.deepEqual(out.outside,fixed.outside);
      assert.deepEqual(out.recent_app_ids,fixed.recent_app_ids);
      if(!ctx.from||fixed.destinations.length<=1)assert.deepEqual(out,fixed);
    }
  }
});

test('返回与第三款应用竞争，连续路径可让二者分别排第一',()=>{
  const model=pathForecast();
  const predict=apps=>model.openUser().prime(events(apps));
  const back=predict('ABACAB'.repeat(12)+'AB');
  const third=predict('ABC'.repeat(12)+'AB');
  assert.deepEqual(ids(back),['A','C']);
  assert.deepEqual(ids(third),['C','A']);
  assert.deepEqual(ids(predict('A')),[]);
  assert.deepEqual(ids(predict('AB')),['A']);
});

test('候选限制后条件权重归一，不可用的上一应用不进入排名',()=>{
  const history=events('ABCADABABABCAB'),model=pathForecast();
  const installedApps=['A','C','E','G'];
  const result=model.openUser({installedApps}).prime(history);
  assert.deepEqual(ids(result).sort(),installedApps);
  assert.ok(Math.abs(result.destinations.reduce((n,c)=>n+c.score,0)-1)<1e-12);
  assert.ok(result.destinations.every((c,i,a)=>c.score>0&&(!i||a[i-1].score>=c.score)));
  const opts={installedApps:['C','D','G']};
  assert.deepEqual(model.openUser(opts).prime(history),appForecast().openUser(opts).prime(history));
});

test('重复观测不计入路径，分批回填和逐次输入共享时序校验及个人状态',()=>{
  const model=pathForecast(),batch=model.openUser(),single=model.openUser();
  const first=events('ABCDAABABBC'),second=events('ABCABD',2,20000);
  assert.equal(batch.prime([]),null);
  for(const part of [first,second]){
    let expected;
    for(const event of part)expected=single.advance(event);
    assert.deepEqual(batch.prime(part),expected);
    assert.deepEqual(batch.advance(part.at(-1)),expected);
    const {app,s,t}=part.at(-1);
    assert.deepEqual(batch.advance({app,s,t:t+100}),expected);
  }
  const [a,b,c]=events('ABC',2,30000);
  assert.throws(()=>batch.prime([a,{app:b.app,s:b.s,t:1},c]),/Unordered/);
  single.advance(a);
  assert.deepEqual(batch.advance(b),single.advance(b));
  assert.deepEqual(batch.advance(c),single.advance(c));
});

test('路径估计保留桌面等待、不生成桌面转移，纯桌面前缀返回空',()=>{
  const raw=['A','home','A','B','system','C','A','home','B'].map((app,t)=>({app,t,s:0}));
  const model=pathContexts(),stream=model.openUser();
  assert.equal(model.openUser().prime([{app:'home',t:0,s:0}]),null);
  assert.equal(stream.prime(raw.slice(0,2)),null);
  assert.deepEqual(stream.prime(raw.slice(2)),model.openUser().prime([0,3,5,6,8].map(i=>raw[i])));
  assert.equal(pathForecast().openUser().prime(raw.slice(0,-1)),null);
});
