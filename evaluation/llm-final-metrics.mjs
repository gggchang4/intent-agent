// Percentages and percentage-point deltas use the unrounded counts.
import {isApp} from '../demo/app-visits.mjs';

const methods=['stats','baseline','final'];
const sources=['model','fallback','single','none'];
const reasons=['valid','no_choice','timeout','unavailable','malformed','abstained',
  'invalid_count','duplicate','invalid_candidate'];
const count=(rows,test)=>rows.filter(test).length;
const round=x=>+x.toFixed(2);
const pct=(n,d)=>d?round(100*n/d):null;
const hit=(r,key)=>r[key][0]===r.y;
const returning=r=>r.from===r.y;
const nonReturn=r=>r.from!=null&&!returning(r);
const identity=x=>Number.isSafeInteger(x)||typeof x==='string'&&!!x.trim();

function validate(r){
  // Only fixed categories may become output keys. Never echo input values on failure.
  if(!identity(r.user)||!identity(r.session)||!isApp(r.y)||r.from!=null&&!isApp(r.from)||
    !Number.isSafeInteger(r.n)||r.n<0||typeof r.viaHome!=='boolean'||typeof r.hasTree!=='boolean'||
    !sources.includes(r.source)||!reasons.includes(r.reason))throw Error('Invalid scored observation');
  for(const key of methods){
    const rank=r[key];
    if(!Array.isArray(rank)||rank.length>3||!rank.every(isApp)||new Set(rank).size!==rank.length)
      throw Error('Expected a unique Top 3 ranking or []');
  }
  for(const fields of [r.baselineSemantic,r.finalSemantic]){
    if(!Array.isArray(fields)||fields.length!==3)throw Error('Expected task, stage and intent slots');
  }
}

function paired(rows,key,base){
  const changed=count(rows,r=>r[key][0]!==r[base][0]);
  const gain=count(rows,r=>hit(r,key)&&!hit(r,base));
  const loss=count(rows,r=>!hit(r,key)&&hit(r,base));
  return {changed,gain,loss,bothWrong:changed-gain-loss,pp:pct(gain-loss,rows.length)};
}

function group(rows){
  const users=Map.groupBy(rows,r=>r.user);
  const sessions=[...users.values()].reduce((n,g)=>n+new Set(g.map(r=>r.session)).size,0);
  const n=rows.length,other=rows.filter(nonReturn),backRows=rows.filter(returning);
  function score(key){
    const correct=r=>hit(r,key);
    const top1=count(rows,correct),top3=count(rows,r=>r[key].includes(r.y));
    const nr=count(other,correct),back=count(backRows,correct);
    return {top1,top3,hit1:pct(top1,n),hit3:pct(top3,n),nr,nonReturn:pct(nr,other.length),
      back,returning:pct(back,backRows.length),empty:count(rows,r=>!r[key].length)};
  }
  return {n,users:users.size,sessions,nonReturn:other.length,returning:backRows.length,
    methods:Object.fromEntries(methods.map(k=>[k,score(k)])),
    paired:{baselineVsStats:paired(rows,'baseline','stats'),finalVsStats:paired(rows,'final','stats'),
      finalVsBaseline:paired(rows,'final','baseline')}};
}

function latency(rows,key){
  const values=rows.map(r=>r[key]).filter(ms=>Number.isFinite(ms)&&ms>=0).sort((a,b)=>a-b);
  const p=q=>values[Math.ceil(q*values.length)-1]??null;
  return {n:values.length,p50:p(.5),p95:p(.95)};
}

function tokens(rows,key){
  let n=0,input=0,output=0;
  for(const row of rows){
    const t=row[key];
    if(t==null)continue;
    if(![t.input,t.output].every(x=>Number.isSafeInteger(x)&&x>=0))throw Error('Invalid token counts');
    n++;input+=t.input;output+=t.output;
  }
  const mean=x=>n?round(x/n):null;
  return {n,input,output,total:input+output,meanInput:mean(input),meanOutput:mean(output),meanTotal:mean(input+output)};
}

function disagreement(rows,i){
  let comparable=0,changed=0,baselineOnly=0,finalOnly=0;
  for(const row of rows){
    const a=row.baselineSemantic[i],b=row.finalSemantic[i];
    if(a&&b){comparable++;changed+=a!==b;}
    else if(a)baselineOnly++;
    else if(b)finalOnly++;
  }
  return {comparable,changed,changedPct:pct(changed,comparable),baselineOnly,finalOnly,
    neither:rows.length-comparable-baselineOnly-finalOnly};
}

// Agreement with the statistical rank is descriptive, not evidence of causation.
function anchor(rows,key){
  const valid=rows.filter(r=>r.stats.length&&r[key].length),n=valid.length;
  const sameFirst=count(valid,r=>r.stats[0]===r[key][0]);
  const sameTop3=count(valid,r=>r.stats.length===r[key].length&&r.stats.every(x=>r[key].includes(x)));
  const sameOrder=count(valid,r=>r.stats.length===r[key].length&&r.stats.every((x,i)=>r[key][i]===x));
  const outside=valid.filter(r=>!r.stats.includes(r[key][0]));
  return {n,sameFirst,sameFirstPct:pct(sameFirst,n),sameTop3,sameTop3Pct:pct(sameTop3,n),
    sameOrder,sameOrderPct:pct(sameOrder,n),outsideTop3:outside.length,outsideTop3Pct:pct(outside.length,n),
    outsideHits:count(outside,r=>hit(r,key))};
}

export function summarize(rows){
  rows.forEach(validate);
  const attempts=rows.filter(r=>r.source==='model'||r.source==='fallback');
  const model=attempts.filter(r=>r.source==='model');
  const slice=f=>group(rows.filter(f));
  const bySource=Object.fromEntries(sources.map(k=>[k,slice(r=>r.source===k)]));
  return {all:group(rows),model:bySource.model,bySource,
    byReason:Object.fromEntries([...Map.groupBy(rows,r=>r.reason)].map(([k,g])=>[k,group(g)])),
    initial:slice(r=>r.from==null),returning:slice(returning),nonReturn:slice(nonReturn),
    unseen:slice(r=>r.n===0),sparse:slice(r=>r.n<=2),direct:slice(r=>!r.viaHome),viaHome:slice(r=>r.viaHome),
    withTree:slice(r=>r.hasTree),withoutTree:slice(r=>!r.hasTree),
    byUser:[...Map.groupBy(rows,r=>r.user).values()].map((g,i)=>({index:i+1,...group(g)})),
    latency:{baseline:latency(attempts,'v8ms'),final:latency(attempts,'ms')},
    tokens:{baseline:tokens(attempts,'v8tokens'),final:tokens(attempts,'tokens')},
    semantic:Object.fromEntries(['task','stage','intent'].map((k,i)=>[k,disagreement(attempts,i)])),
    anchoring:{baseline:anchor(rows,'baseline'),final:anchor(rows,'final'),model:anchor(model,'final')}};
}
