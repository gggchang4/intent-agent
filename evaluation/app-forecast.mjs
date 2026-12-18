import assert from 'node:assert/strict';
import {forecastData} from './forecast-data.mjs';
import {appFeatures,destinationPolicy,utility} from '../demo/app-forecast.mjs';
import {appVisits} from '../demo/app-visits.mjs';
import {hash,metrics} from './benchmark.mjs';
import {v6Switches,modeScores,rankingChange} from './forecast-replay.mjs';

// Stream one record from each training user in turn. Population features for
// that user always come from the four other folds. No test cache rows are parsed.
function* examples(train){
  const ordered=train.toSorted((a,b)=>hash('destination/'+a.user).localeCompare(hash('destination/'+b.user)));
  const folds=Array.from({length:5},(_,f)=>appFeatures(ordered.filter((_,i)=>i%5!==f)));
  const active=ordered.map(({events},i)=>({events:[...appVisits(events)],stream:folds[i%5].openUser()}));
  for(let i=0;active.length;i++){
    for(let k=active.length-1;k>=0;k--){
      const {events,stream}=active[k];
      if(i+1>=events.length){active.splice(k,1);continue}
      const context=stream.advance(events[i]);
      if(events[i].s!==events[i+1].s)continue;
      const y=events[i+1].app;
      if(context.candidates.some(c=>c.app_id===y))yield {context,y};
    }
  }
}

// Minibatch Adam on conditional cross-entropy. Keep both the last iterate and
// a step²-weighted average, reducing sensitivity to users with very long logs.
function optimizer(){
  const size=destinationPolicy.all.length;
  const vector=()=>new Float64Array(size);
  const weights=vector(),grad=vector(),first=vector(),second=vector();
  const avg=vector();
  let step=0,n=0;
  function update(){
    if(!n)return;
    step++;
    const scale=.05*Math.sqrt(1-.999**step)/(1-.9**step);
    for(let j=0;j<size;j++){
      const g=grad[j]/n-.0001*weights[j];
      first[j]=.9*first[j]+.1*g;
      second[j]=.999*second[j]+.001*g*g;
      weights[j]+=scale*first[j]/(Math.sqrt(second[j])+1e-8);
    }
    for(let j=0;j<size;j++)avg[j]+=weights[j]*step*step;
    grad.fill(0);
    n=0;
  }
  return {
    observe(candidates,y){
      const scores=candidates.map(c=>utility(weights,c.x));
      const peak=Math.max(...scores);
      let total=0;
      for(let i=0;i<scores.length;i++){
        scores[i]=Math.exp(scores[i]-peak);
        total+=scores[i];
      }
      for(const [i,{app_id,x}] of candidates.entries()){
        const residual=Number(app_id===y)-scores[i]/total;
        for(let j=0;j<size;j++)grad[j]+=residual*x[j];
      }
      if(++n===64)update();
    },
    finish(){
      update();
      const total=step*(step+1)*(2*step+1)/6;
      return [weights,avg.map(x=>x/total)].map(v=>Array.from(v,x=>Number(x.toFixed(5))));
    }
  };
}

function fit(train){
  const all=optimizer(),outside=optimizer();
  for(const {context:{candidates,recent_app_ids},y} of examples(train)){
    all.observe(candidates,y);
    if(!recent_app_ids.includes(y))outside.observe(candidates.filter(c=>!recent_app_ids.includes(c.app_id)),y);
  }
  const heads=all.finish(),extra=outside.finish();
  return heads.map((weights,i)=>({all:weights,outside:extra[i]}));
}

function replay(train,users,policy,local=false){
  const rows=[];
  const ids=result=>result.destinations.slice(0,3).map(x=>x.app_id);
  for(const {user,y,group,context} of v6Switches(train,users,{policy,local})){
    const {sequence:base,direct,output,frequency}=context;
    const {recent_app_ids:mru,outside}=output;
    const eligible=x=>!mru.includes(x);
    const extra={base:base.find(eligible),direct:direct.find(eligible),forecast:outside?.app_id};
    extra.frequency=frequency??extra.base;
    const row={user,y,group,base,direct,forecast:ids(output),mru,extra};
    if(context.local){
      row.local=ids(context.local);
      extra.local=context.local.outside?.app_id;
    }
    rows.push(row);
  }
  return rows;
}

function extraScore(rows,outside,key){
  const nominations=rows.filter(r=>r.extra[key]!==undefined).length;
  const hits=outside.filter(r=>r.extra[key]===r.y).length;
  return {nominations,hits,covered:rows.length-outside.length+hits};
}

function summarize(rows){
  const outside=rows.filter(r=>!r.mru.includes(r.y));
  const extraModes=Object.fromEntries(['base','direct','frequency','forecast'].map(key=>
    [key,extraScore(rows,outside,key)]));
  const extra=(r,k)=>[r.extra[k]];
  const change=(key,select)=>rankingChange(rows,key,'forecast',select);
  const segment=group=>({n:group.length,modes:modeScores(group,['base','direct','forecast'])});
  return {
    users:new Set(rows.map(r=>r.user)).size,...segment(rows),
    returning:segment(rows.filter(r=>r.group==='returning')),other:segment(rows.filter(r=>r.group!=='returning')),
    nonReturn:segment(rows.filter(r=>r.group==='third')),
    vsBase:change('base'),vsDirect:change('direct'),
    outside:{n:outside.length,modes:extraModes,vsBase:change('base',extra),vsFrequency:change('frequency',extra)}
  };
}

// Keep the destination and the one extra nomination independent. Balance all
// switches against non-return switches so the previous app is never mandatory.
export function verifyFit(){
  const {train,users}=forecastData('lsapp','dev');
  const results=fit(train).map(policy=>{
    const s=summarize(replay(train,users,policy));
    const top1=s.modes.forecast.top1,nonReturn=s.nonReturn.modes.forecast.top1;
    const extra=s.outside.modes.forecast.hits;
    return {policy,n:s.n,top1,nonReturnN:s.nonReturn.n,nonReturn,extra,score:(top1/s.n+nonReturn/s.nonReturn.n)/2};
  });
  const destination=results.toSorted((a,b)=>b.score-a.score)[0];
  const nomination=results.toSorted((a,b)=>b.extra-a.extra)[0];
  assert.deepEqual({all:destination.policy.all,outside:nomination.policy.outside},destinationPolicy);
  return {destination:results.indexOf(destination),nomination:results.indexOf(nomination),
    dev:results.map(({policy,...result})=>result)};
}

export function destinationReport(split='test'){
  const {train,users}=forecastData('lsapp',split);
  const rows=replay(train,users,destinationPolicy,true);
  const report=summarize(rows);
  for(const mode of Object.values(report.outside.modes))assert.equal(mode.nominations,report.n);
  // No installed list and no population counts. The same frozen coefficients
  // rank seen applications; an empty candidate set remains a scored miss.
  const outside=rows.filter(r=>!r.mru.includes(r.y));
  const {top1,top3,macro}=metrics(rows,'local','base');
  const local={n:rows.length,users:report.users,top1,top3,macro,
    forecasts:rows.filter(r=>r.local.length>0).length,
    outside:{n:outside.length,...extraScore(rows,outside,'local')}};
  return {split,...report,local};
}

if(import.meta.main){
  if(process.argv.includes('--fit'))console.log(JSON.stringify(verifyFit(),null,2));
  else console.log(JSON.stringify(destinationReport(process.argv.includes('--test')?'test':'dev'),null,2));
}
