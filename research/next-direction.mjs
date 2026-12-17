// Offline diagnostics for the Agent 1 research note. Run from the project root.
// Reuses the frozen policies. No network access, device commands or artifact writes.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {read, divide, hash, metrics, pairs, pairedChanges} from '../evaluation/benchmark.mjs';
import {userFolds} from '../evaluation/selection.mjs';
import {observe, fitRecognizer, jointStream} from '../demo/joint.mjs';
import {sequenceEngine} from '../demo/sequence-engine.mjs';
import {records} from '../device/hierarchy/audit.mjs';
import {phoneScores} from '../evaluation/phone.mjs';
import recognition from '../demo/joint-policy.json' with {type:'json'};
import nextPolicy from '../demo/next-policy.json' with {type:'json'};

const manifest = JSON.parse(readFileSync('evaluation/cache/manifest.json', 'utf8'));
function source(id) {
  assert.equal(hash(readFileSync('evaluation/cache/'+id+'.jsonl')),manifest.datasets[id].sha256);
  return read(id);
}

function studyApps() {
  const id='lsapp';
  const fingerprint = manifest.datasets[id].sha256;
  const saved=JSON.parse(readFileSync('evaluation/results.json','utf8')).public.find(d=>d.id===id);
  assert.equal(fingerprint,saved.sourceHash);
  const groups=divide(id,source(id));
  const {train}=groups;
  const baseline=sequenceEngine(id,train.flatMap(({events})=>[...pairs(id,events)]));
  // A fixed training-population baseline: promote the modal successor of A,B
  // only if there were at least ten observations with at least half in agreement.
  const paths=new Map();
  for(const {events} of train) {
    for(let i=1; i+1<events.length; i++) {
      const a=events[i-1], b=events[i], c=events[i+1];
      if(a.s!==b.s || b.s!==c.s) continue;
      const key=a.app+'/'+b.app;
      if(!paths.has(key)) paths.set(key,{n:0, counts:new Map()});
      const path=paths.get(key);
      path.n++;
      path.counts.set(c.app,(path.counts.get(c.app)??0)+1);
    }
  }
  const qualified=new Map();
  for(const [key,{n,counts}] of paths) {
    const [winner,hits]=[...counts].sort(([a,x],[b,y])=>y-x||a.localeCompare(b))[0];
    if(n>=10 && hits/n>=.5) qualified.set(key,winner);
  }
  const promote=(winner,list)=>winner?[winner,...list.filter(k=>k!==winner)].slice(0,3):list;
  for(const split of ['dev','test']) {
    const rows=[];
    for(const {user,events} of groups[split]){
      const stream=baseline.openUser();
      // Reset the previous-app feature at session edges. Personal counts and
      // the recency proxy span sessions but never span users.
      let last,previous,mru=[];
      const history=new Map();
      for(const e of events){
        if(last?.s!==e.s){last=null;previous=null}
        // Score the prediction made before this observation, then learn its outcome.
        if(last){
          const y=e.app;
          rows.push({user,y,...previous,returning:previous.from===y,seconds:(e.t-last.t)/1000});
          stream.observe(previous.input,y);
        }
        history.set(e.app,(history.get(e.app)??0)+1);
        const freq=[...history.keys()].sort((a,b)=>history.get(b)-history.get(a));
        mru=[e.app,...mru.filter(a=>a!==e.app)].slice(0,5);
        const input={key:e.app,exclude:e.app};
        const base=stream.predict(input).predictions;
        const from=last?.app;
        const proposed=from && qualified.get(from+'/'+e.app);
        previous={input,from,mru,base,freq:freq.slice(0,6),returnRule:promote(from,base),pair:promote(proposed,base)};
        last=e;
      }
    }
    const summary=(list,mode,ref='base')=>{
      const scores=metrics(list,mode,ref);
      const ci=pairedChanges(list.map(r=>({user:r.user,y:r.y,fixed:r[ref],adaptive:r[mode]})));
      return {...scores,...ci};
    };
    const slice=list=>({n:list.length,base:metrics(list,'base').top1,prev:metrics(list,'returnRule').top1,pair:metrics(list,'pair').top1});
    const scores=metrics(rows,'base');
    if(split==='test'){
      assert.equal(rows.length,saved.n);
      for(const k of ['top1','top3','macro'])assert.equal(scores[k],saved.modes.adaptive[k]);
    }
    // Counterfactual coverage only. One additional nomination per opportunity,
    // outside the most recently observed k distinct apps, including the current app.
    for(const k of [2,3,5]) {
       const outside=rows.filter(r=>!r.mru.slice(0,k).includes(r.y));
       function extra(r,key) {
         const available = item => !r.mru.slice(0,k).includes(item);
         const preferred = r[key].find(available);
         return preferred ?? (key==='freq' ? r.base.find(available) : undefined);
       }
       const gain=key=>outside.filter(r=>extra(r,key)===r.y).length;
       const attempts=key=>rows.filter(r=>extra(r,key)!==undefined).length;
       const comp=pairedChanges(rows.map(r=>({user:r.user,y:r.y,fixed:[extra(r,'base')],adaptive:[extra(r,'freq')]})));
       const byMode=fn=>Object.fromEntries(['base','returnRule','pair','freq'].map(key=>[key,fn(key)]));
       console.log({split,k,comp,outside:slice(outside),extraHits:byMode(gain),nominations:byMode(attempts)});
    }
    console.log('LSApp',split,{
      n:rows.length,users:new Set(rows.map(r=>r.user)).size,
      base:scores,returnRule:summary(rows,'returnRule'),pair:summary(rows,'pair'),vsReturnRule:summary(rows,'pair','returnRule'),
      onlyReturns:slice(rows.filter(r=>r.returning)),other:slice(rows.filter(r=>!r.returning)),withPrevious:slice(rows.filter(r=>r.from)),
      thirty:slice(rows.filter(r=>r.seconds<=30)),
      missedReturns:slice(rows.filter(r=>r.returning&&!r.base.includes(r.y)))
    });
  }
}


// Development-only stress test of a separate binary persistence decision.
// Current scores and all history are produced by the deployed recognition stream.
function examples(model,users,policy){
  const rows=[];
  for(const {user,events} of users){
    const stream=jointStream(model,policy),counts=new Map(),repeats=new Map();
    let prev,streak=1,self=0;
    for(const [i,event] of events.entries()){
      const o=observe(event);
      const last=prev;
      const {current,next}=stream.advance(o);
      const c=current[0].label,b=next[0].label;
      const alternative=next.find(x=>x.label!==c),d=alternative.label;
      // The deployed ranking returns three scores. If C is missing, approximate
      // its score by half of rank 3. The first alternative D is always observable.
      const pc=current[0].score,qd=alternative.score;
      const qc=next.find(x=>x.label===c)?.score??.5*next[2].score;
      const same=Boolean(prev&&prev.s===o.s&&o.app===prev.app);
      const lag=prev&&prev.s===o.s?(o.t-prev.t)/1000:0;
      streak=same?streak+1:1;
      if(same){ self++; repeats.set(o.app,(repeats.get(o.app)??0)+1) }
      const old=counts.get(o.app)??0,h=Math.floor(o.t/3600000)%24;
      const x=[
        1,Number(c===b),pc,qc,qd,Math.log((qc+1e-8)/(qd+1e-8)),pc*(qc-qd),
        next[0].score-next[1].score,current[0].score-current[1].score,next[2].score,
        +same,Math.log(1+streak),Math.log(1+lag),Number(lag<=60),Number(lag<=1800),
        Math.cos(h*Math.PI/12),Math.sin(h*Math.PI/12),
        (self+1)/(i+2),((repeats.get(o.app)??0)+1)/(old+2),(old+1)/(i+2),Math.log(1+i),
        model.transition(c).get(c)??0,model.transition(c).get(d)??0,
        model.appTransition(o.app).get(c)??0,model.appTransition(o.app).get(d)??0,
        current.find(x=>x.label===d)?.score??0,Number(c===prev?.c),Number(prev?.d===c)
      ];
      prev={...o,c,d};
      counts.set(o.app,old+1);
      // Gold labels enter supervision or scoring only. Neither row is fed to stream.
      if(i+1===events.length||events[i+1].s!==o.s)continue;
      const t=event.y,y=events[i+1].y,stay=t===y;
      rows.push({user,x,b,c,d,y,t,stay,correct:c===t,
        top3:next.some(z=>z.label===y), gap:(events[i+1].t-event.t)/1000,
        previousRule:last?.s===o.s&&last.c!==c?last.c:b,
        oracleGate:stay?c:d,oracleBoth:stay?t:next.find(z=>z.label!==t).label});
    }
  }
  return rows;
}

function solve(A,b){
  const n=b.length;
  for(let j=0;j<n;j++){
    for(let i=j+1;i<n;i++){
      const ratio=A[i][j]/A[j][j];
      for(let k=j+1;k<n;k++)A[i][k]-=ratio*A[j][k];
      b[i]-=ratio*b[j];
    }
  }
  for(let j=n-1;j>=0;j--){
    for(let k=j+1;k<n;k++)b[j]-=A[j][k]*b[k];
    b[j]/=A[j][j];
  }
  return b;
}
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const sigmoid=z=>1/(1+Math.exp(-z));
// L2-regularized logistic regression, with training-only standardization.
function fit(rows){
  const n=rows.length,k=rows[0].x.length,zero=()=>new Float64Array(k);
  const mean=zero(),sd=zero();
  for(const {x} of rows)for(let j=1;j<k;j++){
    mean[j]+=x[j]/n;
    sd[j]+=x[j]*x[j]/n;
  }
  sd[0]=1;
  for(let j=1;j<k;j++)sd[j]=Math.sqrt(Math.max(1e-6,sd[j]-mean[j]**2));
  const transform=x=>x.map((v,i)=>(v-mean[i])/sd[i]);
  const data=rows.map(r=>[transform(r.x),Number(r.stay)]);
  const weights=zero();
  for(let it=0;it<12;it++){
    const H=Array.from({length:k},zero),g=zero();
    for(const [x,y] of data){
      const p=sigmoid(dot(weights,x)),v=p*(1-p);
      for(let j=0;j<k;j++){
        g[j]+=x[j]*(y-p);
        for(let i=0;i<=j;i++)H[j][i]+=v*x[i]*x[j];
      }
    }
    for(let j=0;j<k;j++){
      H[j][j]+=j===0?1e-6:30;
      if(j)g[j]-=weights[j]*30;
      for(let i=0;i<j;i++)H[i][j]=H[j][i];
    }
    const delta=solve(H,g);
    for(let j=0;j<k;j++)weights[j]+=delta[j];
    if(dot(delta,delta)<1e-10)break;
  }
  return x=>sigmoid(dot(weights,transform(x)));
}

function auc(rows){
  const items=[...rows].sort((a,b)=>a.p-b.p);
  let neg=0,pos=0,wins=0;
  for(let i=0;i<items.length;){
    let j=i,s=0;
    while(j<items.length&&items[j].p===items[i].p){s+=Number(items[j].stay);j++}
    const m=j-i-s;
    wins+=s*(neg+m/2);
    pos+=s;neg+=m;i=j;
  }
  return wins/(neg*pos);
}

function summarize(rows){
  const count=fn=>rows.filter(fn).length;
  const hit=key=>count(r=>r[key]===r.y);
  return {n:rows.length,base:hit('b'),top3:count(r=>r.top3),previousRule:hit('previousRule'),hard:hit('hard'),oracleGate:hit('oracleGate'),
    oracleBoth:hit('oracleBoth'),pairMax:count(r=>r.y===r.c||r.y===r.d),
    gain:count(r=>r.hard===r.y&&r.b!==r.y),loss:count(r=>r.hard!==r.y&&r.b===r.y)};
}

function studyGate(id) {
  const {train,dev}=divide(id,source(id)),policy={...recognition[id],next:nextPolicy[id]};
  const oof=userFolds(train).flatMap(({model,users})=>examples(model,users,policy));
  const predict=fit(oof);
  const rows=examples(fitRecognizer(train),dev,policy);
  for(const r of rows){
    r.p=predict(r.x);
    r.hard=r.p>=.5?r.c:r.d;
  }
  const count=fn=>rows.filter(fn).length;
  const stay=count(r=>r.stay);
  console.log(id,{trainUsers:train.length,devUsers:dev.length,oof:oof.length,n:rows.length,
    stay,within30s:count(r=>r.gap<=30),majorityGate:Math.max(stay,rows.length-stay),currentCorrect:count(r=>r.correct),
    implicitGate:count(r=>(r.b===r.c)===r.stay),hardGate:count(r=>(r.p>=.5)===r.stay),
    auc:auc(rows).toFixed(4)});
  console.table(Object.fromEntries(Object.entries({
    all:rows,stay:rows.filter(r=>r.stay),switch:rows.filter(r=>!r.stay),
    currentCorrect:rows.filter(r=>r.correct),currentWrong:rows.filter(r=>!r.correct),
    correctSwitch:rows.filter(r=>r.correct&&!r.stay)
  }).map(([k,v])=>[k,summarize(v)])));
}

function taskReturns() {
  const rows=[];
  for(const {events} of source('task')) {
    for(let i=1;i<events.length-1;i++) {
      const a=events[i-1], b=events[i], c=events[i+1];
      if(a.s!==b.s||b.s!==c.s||a.app===b.app||a.app!==c.app) continue;
      rows.push({same:a.y===b.y&&b.y===c.y,back:a.y!==b.y&&a.y===c.y,other:a.y!==c.y});
    }
  }
  console.log('Mobile Task, A-B-A',rows.length,
    Object.fromEntries(['same','back','other'].map(k=>[k,rows.filter(r=>r[k]).length])));
}

function deviceReplay() {
  const {behavior,button}=phoneScores();
  const rows=records('validation/records/').filter(r=>r.audit.verified);
  const median=list=>list.slice().sort((a,b)=>a-b)[Math.floor(list.length/2)];
  const hits=list=>list.filter(r=>r.adaptive[0]===r.y).length;
  const lag=r=>Date.parse(r.predicted_at)-Date.parse(r.observed_at);
  const all=['../memory/','../feedback/','../feedback/followup/','','validation/']
    .flatMap(p=>records(p+'records/')).filter(r=>r.audit.verified);
  console.log('Phone validation',{
    verified:all.length, tap:all.filter(r=>r.actual.type==='tap').length,
    crossAppPrefixes:all.filter(r=>new Set(r.frames.map(f=>f.context.foreground_app_id)).size>1).length,
    valid:rows.length, sessions:new Set(rows.map(r=>r.frames[0].session)).size,
    independentIntentLabels:rows.filter(r=>r.gold?.intent).length,
    behavior:hits(behavior), button:hits(button),
    archivedDelayMs:median(rows.map(lag)),treePlusDelayMs:median(rows.map(r=>lag(r)+r.audit.tree_ms)),
    controlledLeadMs:median(rows.map(r=>Date.parse(r.audit.tap_at)-Date.parse(r.predicted_at)))
  });
}

for(const id of ['act2','fingertip']) studyGate(id);
studyApps();
taskReturns();
deviceReplay();
