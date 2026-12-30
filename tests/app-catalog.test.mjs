import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCatalog} from '../demo/forecast/catalog.mjs';
import {foregroundState,foregroundForecast} from '../demo/forecast/foreground.mjs';
import {transitionRecord} from '../demo/forecast/transition.mjs';

const at=t=>new Date(t).toISOString();
function visit(app,seq=1,session='test',start=100_000){
  const time=at(start+seq*1000);
  return {schema_version:1,session,seq,revision:0,event_at:time,available_at:time,
    context:{foreground_app_id:app,user_ref:'u'},current_view:{app_id:app,app_build:'1'}};
}
const ids=state=>state.pool.map(r=>r.app_id).sort();
function checkRank(state){
  assert.equal(state.forecast.candidate_count,state.pool.length);
  assert.ok(Math.abs(state.pool.reduce((s,c)=>s+c.score,0)-1)<1e-12);
  assert.deepEqual(state.forecast.destinations,state.pool.slice(0,3).map(({app_id,score})=>({app_id,rank_weight:score})));
}

test('应用目录缺省和显式空目录语义不同，去重并剔除桌面和系统状态',()=>{
  assert.equal(validateCatalog(undefined),undefined);
  assert.deepEqual(validateCatalog([]),[]);
  const input=Object.freeze([' beta ','beta','home','alpha','home','com.ohos.sceneboard',
    'system','system_overlay','locked','screen_off','unknown','session_end']);
  assert.deepEqual(validateCatalog(input),['beta','alpha']);
  for(const invalid of [null,{},'app',[1],['a','  '],[null],Array(1)])
    assert.throws(()=>foregroundState([visit('a')],[],null,invalid),/installedApps/);
});

test('零历史的当前帧、桌面进入和跨应用轨迹都可提名首次使用的应用',()=>{
  const directory=['a','b','c','d','e'];
  for(const p of [[visit('b')],[visit('home'),visit('b',2)],[visit('a'),visit('b',2)]]){
    const state=foregroundState(p,[],null,directory);
    assert.equal(state.forecast.candidate_scope,'installed_apps');
    assert.deepEqual(ids(state),['a','c','d','e']);
    checkRank(state);
    assert.deepEqual(foregroundForecast(p,[],null,directory),state.forecast);
    assert.ok(!state.forecast.recent_app_ids.includes(state.forecast.outside.app_id));
    assert.deepEqual(state.earlier,[]);
  }
  for(const id of ['home','com.ohos.sceneboard','system_overlay','locked','screen_off']){
    assert.equal(foregroundState([visit(id)],[],null,['home','a']),null);
    assert.equal(foregroundState([visit('a'),visit(id,2)],[],null,directory),null);
  }
});

test('显式目录排除已卸载应用，缺省沿用历史与前缀；关闭个性化仍可用目录',()=>{
  const prefix=[visit('X'),visit('b',2)];
  const history=[{user_ref:'u',app:'Y',t:0,s:'past'}];
  const base=foregroundState(prefix,history);
  assert.equal(base.forecast.candidate_scope,'observed_history');
  assert.deepEqual(ids(base),['X','Y']);
  assert.deepEqual(ids(foregroundState(prefix,history,null,[])),[]);
  const allowed=foregroundState(prefix,history,null,['b','z']);
  assert.deepEqual(ids(allowed),['z']);
  assert.equal(allowed.forecast.outside.app_id,'z');
  checkRank(allowed);
  prefix[1].context.personalization=false;
  assert.deepEqual(foregroundState(prefix,history,null,['b','z']).earlier,[]);
  assert.deepEqual(ids(foregroundState(prefix,history,null,['b','z'])),['z']);
  assert.deepEqual(ids(foregroundState(prefix,history)),['X']);
});

test('历史操作票包含已卸载去向时，剩余候选权重仍归一，独立提名不受影响',()=>{
  const request={intent:'check_route'};
  const rows=['map','map','map','map','old','a','a'].map((dest,i)=>{
    const f=(app,n)=>visit(app,n,'past'+i,i*10000);
    const prefix=[f('a',1),f('b',2)];
    return transitionRecord({prefix,last:prefix.at(-1),request:i<5?request:{intent:'share_location'}},
      f(dest,3),{verified:true,receipt_id:'r'+i});
  });
  const p=[visit('a'),visit('b',2)],directory=['a','map','mail'];
  const state=foregroundState(p,rows,request,directory);
  assert.equal(state.forecast.transition_evidence?.support,4);
  assert.deepEqual(ids(state),['a','mail','map']);
  checkRank(state);
  assert.deepEqual(state.forecast.outside,foregroundForecast(p,rows,null,directory).outside);
});
