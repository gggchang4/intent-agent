// Mobile Task Annotation. Predict whether the last visit to A belongs to the
// same task, once A is already visible again. Task IDs are never online inputs.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {divide,hash,pairedChanges} from './benchmark.mjs';

const inc=(map,key)=>map.set(key,1+(map.get(key)??0));
const gap=ms=>Math.log1p(ms/1000);

export function* returnObservations(events) {
  const lastVisit=new Map(),visits=new Map(),outgoing=new Map(),edges=new Map();
  let prev,run=0,entries=0,returns=0,quick=0;
  for(const [i,{t,s,app}] of events.entries()){
    if(!app||s==null||!Number.isFinite(t)||(prev&&prev.t>=t))throw Error('Invalid app timeline');
    if(prev?.s!==s){
      lastVisit.clear();
      prev=null;
      run=0;
    }
    if(prev?.app!==app){
      run++;
      const a=lastVisit.get(app);
      if(a){
        const between=run-a.run-1;
        // B: gaps from the last A and previous observation, plus app runs.
        const path=[gap(t-a.t),gap(t-prev.t),Math.log1p(between),Number(between===1)];
        // C adds observed usage rates from this user's past, without feedback.
        const frequency=visits.get(app)/entries;
        const fromPrev=((edges.get(prev.app)?.get(app)??0)+frequency)/((outgoing.get(prev.app)??0)+1);
        yield {i,previous:a.i,direct:between===1,gapMs:t-a.t,path,
          personal:[...path,frequency,fromPrev,(quick+1)/(returns+2)]};
        returns++;
        if(t-a.t<=300000)quick++;
      }
      if(prev){
        inc(outgoing,prev.app);
        if(!edges.has(prev.app))edges.set(prev.app,new Map());
        inc(edges.get(prev.app),app);
      }
      inc(visits,app);
      entries++;
    }
    // Last observation of A before departure, not its first opening.
    lastVisit.set(app,{i,t,run});
    prev={s,t,app};
  }
}

function replay(users,models) {
  const rows=[];
  for(const {user,events} of users){
    for(const o of returnObservations(events)){
      const predictions=models?{B:models.B(o.path),C:models.C(o.personal)}:{};
      const y=events[o.i].y;
      if(!y||!events[o.previous].y)throw Error('Missing reference task');
      const same=y===events[o.previous].y;
      const interrupted=same && events.slice(o.previous+1,o.i).some(e=>e.y!==y);
      rows.push({user,...o,...predictions,same,interrupted});
    }
  }
  return rows;
}

// Identical L2 logistic regression in both arms. Scale and fit on train only.
function fit(rows,key) {
  const n=rows.length,d=rows[0][key].length;
  const mean=fn=>rows.reduce((v,r)=>v+fn(r),0)/n;
  const center=rows[0][key].map((_,j)=>mean(r=>r[key][j]));
  const scale=center.map((x,j)=>Math.sqrt(mean(r=>(r[key][j]-x)**2))||1);
  const features=values=>[1,...values.map((x,j)=>(x-center[j])/scale[j])];
  const x=rows.map(r=>features(r[key])),w=Array(d+1).fill(0);
  const probability=v=>1/(1+Math.exp(-v.reduce((z,a,j)=>z+a*w[j],0)));
  const penalty=.05,step=1/((d+1)/4+penalty);
  for(let iter=0;iter<500;iter++){
    const g=w.map((v,j)=>j?penalty*v:0);
    for(let i=0;i<n;i++){
      const error=(probability(x[i])-Number(rows[i].same))/n;
      for(let j=0;j<=d;j++)g[j]+=error*x[i][j];
    }
    for(let j=0;j<=d;j++)w[j]-=step*g[j];
  }
  return values=>probability(features(values));
}

const count=(rows,fn)=>rows.filter(fn).length;
const ratio=(a,b)=>b?a/b:null;
function metrics(rows,key) {
  let tp=0,tn=0,fp=0,fn=0,brier=0;
  const users=new Map();
  for(const row of rows){
    const hit=row[key]>=.5;
    if(hit)row.same?tp++:fp++;
    else row.same?fn++:tn++;
    brier+=(row[key]-Number(row.same))**2;
    if(!users.has(row.user))users.set(row.user,{n:0,correct:0});
    const u=users.get(row.user);
    u.n++;
    u.correct+=hit===row.same;
  }
  return {tp,tn,fp,fn,correct:tp+tn,accuracy:ratio(tp+tn,rows.length),
    macro:ratio([...users.values()].reduce((v,u)=>v+u.correct/u.n,0),users.size),
    precision:ratio(tp,tp+fp),recall:ratio(tp,tp+fn),f1:ratio(2*tp,2*tp+fp+fn),
    brier:ratio(brier,rows.length),interruptedHits:count(rows,r=>r.interrupted&&r[key]>=.5)};
}

function summarize(rows) {
  const n=rows.length,same=count(rows,r=>r.same),interrupted=count(rows,r=>r.interrupted);
  const paired=rows.map(r=>({user:r.user,y:r.same,fixed:[r.B>=.5],adaptive:[r.C>=.5]}));
  const gain=count(paired,r=>r.fixed[0]!==r.y&&r.adaptive[0]===r.y);
  const loss=count(paired,r=>r.fixed[0]===r.y&&r.adaptive[0]!==r.y);
  return {n,users:new Set(rows.map(r=>r.user)).size,over30Min:count(rows,r=>r.gapMs>1800000),
    same,interrupted,continuous:same-interrupted,
    different:n-same,B:metrics(rows,'B'),C:metrics(rows,'C'),delta:{gain,loss,...pairedChanges(paired)}};
}

export function compareReturns({train,dev,test}) {
  const ids=[...train,...dev,...test].map(r=>r.user);
  if(new Set(ids).size!==ids.length)throw Error('Overlapping users');
  const training=replay(train);
  if(!training.length)throw Error('No training returns');
  const models={B:fit(training,'path'),C:fit(training,'personal')};
  const summarizeSplit=users=>{
    const rows=replay(users,models);
    return {all:summarize(rows),direct:summarize(rows.filter(r=>r.direct))};
  };
  return {split:{train:train.length,dev:dev.length,test:test.length},
    train:{n:training.length,same:count(training,r=>r.same),direct:count(training,r=>r.direct)},
    dev:summarizeSplit(dev),test:summarizeSplit(test)};
}

export function taskReturnReport(){
  const bytes=readFileSync(new URL('cache/task.jsonl',import.meta.url));
  const sourceHash=hash(bytes);
  const manifest=JSON.parse(readFileSync(new URL('cache/manifest.json',import.meta.url)));
  if(sourceHash!==manifest.datasets.task.sha256)throw Error('Mobile Task cache changed');
  const groups=divide('task',bytes.toString('utf8').trim().split('\n').map(JSON.parse));
  const splitHash=hash(JSON.stringify(Object.entries(groups).map(([k,v])=>[k,v.map(u=>u.user).sort()])));
  return {dataset:'Mobile Task Annotation',sourceHash,splitHash,
    target:'已回到 A 时，是否与上次 A 属于同一任务。A→B→A 是所有返回的子集。',
    B:'路径与时间：距上次 A 和上一条记录的间隔、中间应用段数、是否直接返回。',
    C:'路径时间加个人历史：先前 A 的访问占比、从上一应用进入 A 的频率、五分钟内返回的比例。',
    ...compareReturns(groups)};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  console.log(JSON.stringify(taskReturnReport(),null,2));
