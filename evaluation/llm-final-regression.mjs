// Regression only. No GUI context in LSApp, no app catalog in action-only midpoints.
import assert from 'node:assert/strict';
import {forecastData} from './forecast-data.mjs';
import {pathForecast} from '../demo/path-forecast.mjs';
import {openingClock} from '../demo/app-visits.mjs';
import {cohort,item,replies} from './capability-midpoint.mjs';
import {predict} from '../demo/engine.mjs';
import {frozenEngine} from './llm-final-data.mjs';
import ref from './capability-app.json' with {type:'json'};

const v8=await frozenEngine(process.argv[2]);
const {users,sourceHash}=forecastData('lsapp','test');
assert.equal(sourceHash,ref.lsapp.sourceHash);
const path=pathForecast();
let n=0,top1=0,top3=0,nr=0;
for(const {events} of users){
  const stream=path.openUser(),opening=openingClock();
  let prior,from;
  for(const {app,t,s} of events){
    const event={app,t,s},entry=opening(event);
    if(entry?.from!=null){
      n++;
      top1+=prior[0]===app;
      top3+=prior.includes(app);
      nr+=from!=null&&from!==app&&prior[0]===app;
    }
    const forecast=stream.advance(event);
    if(entry){
      prior=forecast.destinations.slice(0,3).map(x=>x.app_id);
      from=entry.from;
    }
  }
}
const {local}=ref.lsapp.overall;
assert.deepEqual([n,top1,top3,nr],[ref.lsapp.overall.n,local.top1,local.top3,local.non_return_hits]);
console.log('LSApp',{n,top1,top3,nr});

for(const name of ['finger','act2']){
  const cache=replies(name),rows=cohort(name),seen=new Set();
  for(const row of rows){
    const {frames,key}=item(name,row);
    if(seen.has(key))continue;
    seen.add(key);
    const frozen=cache.get(key);
    assert.ok(frozen&&!frozen.error);
    let original,current;
    const a=await v8.predict(frames,[],async payload=>{original=payload;return structuredClone(frozen);});
    const b=await predict(frames,[],async payload=>{current=payload;return structuredClone(frozen);},
      {semanticFusion:'llm_final'});
    assert.deepEqual(current,original);
    assert.deepEqual(b.output,a.output);
    assert.equal(b.ranking.source,'none');
  }
  console.log(name,{rows:rows.length,identicalInputsAndOutputs:seen.size});
}
