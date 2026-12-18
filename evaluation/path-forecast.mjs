import assert from 'node:assert/strict';
import {forecastData} from './forecast-data.mjs';
import {appSwitches} from './forecast-replay.mjs';
import {utility} from '../demo/app-forecast.mjs';
import {pathContexts,pathRank,pathPolicy} from '../demo/path-forecast.mjs';
import {metrics,pairedChanges} from './benchmark.mjs';

function replay(users,population=[]){
  const model=pathContexts(population);
  return appSwitches(users,()=>model.openUser().advance);
}

// Positive definite regularized information matrix, solved in place.
function solve(matrix,b){
  const n=b.length;
  for(let j=0;j<n;j++){
    for(let i=j+1;i<n;i++){
      const factor=matrix[i][j]/matrix[j][j];
      for(let k=j+1;k<n;k++)matrix[i][k]-=factor*matrix[j][k];
      b[i]-=factor*b[j];
    }
  }
  for(let j=n-1;j>=0;j--){
    for(let k=j+1;k<n;k++)b[j]-=matrix[j][k]*b[k];
    b[j]/=matrix[j][j];
  }
  return b;
}

// Learn the gate on local training prefixes only. No user's later observations
// enter that user's population counters. Feature zero is the intercept.
function fit(train){
  const rows=[];
  for(const {context:{branch},y} of replay(train)){
    if(branch)rows.push({x:branch.x,y:Number(y===branch.from)});
  }
  const k=rows[0].x.length,n=rows.length;
  const vector=()=>new Float64Array(k);
  const mean=vector(),scale=vector(),w=vector();
  for(const {x} of rows)for(let j=1;j<k;j++){
    mean[j]+=x[j]/n;
    scale[j]+=x[j]*x[j]/n;
  }
  scale[0]=1;
  for(let j=1;j<k;j++)scale[j]=Math.sqrt(Math.max(1e-6,scale[j]-mean[j]**2));
  for(const {x} of rows)for(let j=1;j<k;j++)x[j]=(x[j]-mean[j])/scale[j];
  for(let step=0;step<12;step++){
    const matrix=Array.from({length:k},vector),gradient=vector();
    for(const {x,y} of rows){
      const p=1/(1+Math.exp(-utility(w,x))),v=p*(1-p);
      for(let j=0;j<k;j++){
        gradient[j]+=x[j]*(y-p);
        for(let i=0;i<=j;i++)matrix[j][i]+=v*x[i]*x[j];
      }
    }
    for(let j=0;j<k;j++){
      matrix[j][j]+=j===0?1e-6:30;
      if(j!==0)gradient[j]-=w[j]*30;
      for(let i=0;i<j;i++)matrix[i][j]=matrix[j][i];
    }
    const delta=solve(matrix,gradient);
    for(let j=0;j<k;j++)w[j]+=delta[j];
    if(utility(delta,delta)<1e-10)break;
  }
  w[0]-=w.reduce((sum,v,j)=>sum+v*mean[j]/scale[j],0);
  return Array.from(w,(v,j)=>Number((v/scale[j]).toFixed(6)));
}

// Require both modes to preserve returns and improve overall and A→B→C.
// Maximize the weaker mode's mean Top1 rate gain across overall and A→B→C.
function search(users,population,policies){
  const results=policies.map(()=>({overall:0,returning:0,third:0}));
  let n=0,third=0;
  for(const {context,y,group} of replay(users,population)){
    n++;
    third+=group==='third';
    if(!context.branch)continue;
    const base=context.output.destinations[0]?.app_id===y;
    for(const [i,policy] of policies.entries()){
      const guess=pathRank(context,policy).destinations[0]?.app_id;
      const delta=Number(guess===y)-Number(base);
      results[i].overall+=delta;
      results[i][group]+=delta;
    }
  }
  return results.map(r=>{
    const valid=r.overall>0&&r.third>0&&r.returning>=0;
    return {...r,score:valid?(r.overall/n+r.third/third)/2:-Infinity};
  });
}

export function verifyFit(){
  const {train,users}=forecastData('lsapp','dev');
  const weights=fit(train);
  const policies=[];
  for(const alternativeWeight of [0,.25,.5,.75]){
    for(const returnScale of [.72,.75,.78,.8,.82,.85,.88]){
      policies.push({weights,alternativeWeight,returnScale});
    }
  }
  const local=search(users,[],policies),population=search(users,train,policies);
  const scores=local.map((r,i)=>Math.min(r.score,population[i].score));
  const best=scores.indexOf(Math.max(...scores));
  assert.ok(Number.isFinite(scores[best]),'No policy meets development criteria');
  assert.deepEqual(policies[best],pathPolicy);
  return {trials:policies.length,policy:policies[best],local:local[best],population:population[best]};
}

function summary(rows){
  const {top1,top3,macro}=metrics(rows,'fixed','fixed');
  const {gain,loss,changed,...v7}=metrics(rows,'adaptive','fixed');
  const hits=rows.map(({user,y,fixed,adaptive})=>({
    user,y:true,fixed:[fixed.includes(y)],adaptive:[adaptive.includes(y)]
  }));
  const change=metrics(hits,'adaptive','fixed');
  return {
    n:rows.length,users:new Set(rows.map(r=>r.user)).size,
    v6:{top1,top3,macro},v7,gain,loss,changed,...pairedChanges(rows),
    top3Change:{gain:change.gain,loss:change.loss,...pairedChanges(hits)}
  };
}

function compare(users,population){
  const ids=r=>r.destinations.slice(0,3).map(c=>c.app_id);
  const rows=[];
  for(const {user,context,y,group} of replay(users,population)){
    const fixed=ids(context.output),adaptive=ids(pathRank(context));
    rows.push({user,y,fixed,adaptive,group});
  }
  const part=key=>summary(rows.filter(r=>r.group===key));
  // V6's "other" includes both real third destinations and session starts.
  return {overall:summary(rows),returning:part('returning'),third:part('third'),
    start:part('start'),other:summary(rows.filter(r=>r.group!=='returning'))};
}

export function pathReport(split='dev'){
  const {train,users}=forecastData('lsapp',split);
  return {split,local:compare(users,[]),population:compare(users,train)};
}

if(import.meta.main){
  if(process.argv.includes('--fit'))console.log(JSON.stringify(verifyFit(),null,2));
  else console.log(JSON.stringify(pathReport(process.argv.includes('--test')?'test':'dev'),null,2));
}
