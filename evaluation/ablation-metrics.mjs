// Paired 2×2×2 application replay. Only fixed keys and aggregate counts leave here.
import {isApp} from '../demo/app-visits.mjs';

const keys=Array.from({length:8},(_,i)=>i.toString(2).padStart(3,'0'));
const sources=['model','fallback','single','none'];
const slots=['task','stage','intent'];
const seed=20261218,draws=5000;
const count=(rows,test)=>rows.filter(test).length;
const round=x=>+x.toFixed(2);
const pct=(n,d)=>d?round(100*n/d):null;
const id=x=>Number.isSafeInteger(x)||typeof x==='string'&&!!x.trim();
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const ranking=x=>Array.isArray(x)&&x.length<=3&&new Set(x).size===x.length&&[...x].every(isApp);
const nonReturn=r=>r.from!=null&&r.from!==r.y;
const slices={nonReturn,returning:r=>r.from===r.y,initial:r=>r.from==null,
  unseen:r=>r.n===0,sparse:r=>r.n<=2,hasTree:r=>r.hasTree,
  direct:r=>!r.viaHome,viaHome:r=>r.viaHome};

function validate(r){
  if(!id(r.user)||!id(r.session)||!isApp(r.y)||r.from!==null&&!isApp(r.from)||
     !integer(r.n)||typeof r.hasTree!=='boolean'||typeof r.viaHome!=='boolean'||!ranking(r.stats))
    throw Error('Invalid ablation observation');
  for(const key of keys){
    const a=r.arms?.[key];
    if(key!=='000'&&a===null)continue; // Not captured. A captured failure remains an observation.
    if(!a||!sources.includes(a.source)||!ranking(a.apps)||
       a.ms!=null&&(!Number.isFinite(a.ms)||a.ms<0)||
       a.tokens!=null&&(!integer(a.tokens.input)||!integer(a.tokens.output))||
       slots.some(k=>a[k]!=null&&typeof a[k]!=='string'))
      throw Error('Missing or invalid ablation arm');
  }
}

function score(rows,key,baseKey='000'){
  const n=rows.length;
  let top1=0,top3=0,fixed=0,broken=0,fixed3=0,broken3=0,predictedReturn=0,emptyApps=0;
  for(const r of rows){
    const base=r.arms[baseKey].apps,apps=key==='stats'?r.stats:r.arms[key].apps;
    const one=apps[0]===r.y,three=apps.includes(r.y);
    const wasOne=base[0]===r.y,wasThree=base.includes(r.y);
    top1+=one;
    top3+=three;
    fixed+=one&&!wasOne;
    broken+=wasOne&&!one;
    fixed3+=three&&!wasThree;
    broken3+=wasThree&&!three;
    predictedReturn+=nonReturn(r)&&apps[0]===r.from;
    emptyApps+=!apps.length;
  }
  return {n,top1,top3,top1Pct:pct(top1,n),top3Pct:pct(top3,n),
    fixed,broken,deltaPP:pct(fixed-broken,n),fixed3,broken3,delta3PP:pct(fixed3-broken3,n),
    predictedReturn,emptyApps};
}

function diagnostics(arms){
  const source=Object.fromEntries(sources.map(s=>[s,count(arms,a=>a.source===s)]));
  const attempts=arms.filter(a=>a.source==='model'||a.source==='fallback');
  source.validPct=pct(source.model,arms.length);
  source.modelPctOfAttempts=pct(source.model,attempts.length);
  const semantic=Object.fromEntries(slots.map(k=>[k,{
    other:count(arms,a=>a[k]==='other'),empty:count(arms,a=>!a[k]?.trim())
  }]));
  semantic.bothOther=count(arms,a=>a.task==='other'&&a.intent==='other');
  const times=attempts.map(a=>a.ms).filter(Number.isFinite).sort((a,b)=>a-b);
  const quantile=q=>times[Math.ceil(q*times.length)-1]??null;
  const ms={n:times.length,median:quantile(.5),p95:quantile(.95),
    mean:times.length?round(times.reduce((s,x)=>s+x,0)/times.length):null};
  let n=0,input=0,output=0;
  for(const {tokens} of attempts)if(tokens){
    n++;
    input+=tokens.input;
    output+=tokens.output;
  }
  return {semantic,source,cost:{ms,tokens:{n,input,output,total:input+output,
    mean:n?round((input+output)/n):null}}};
}

// Each single-factor contrast toggles exactly one bit in all four backgrounds.
const pairs=mask=>keys.flatMap((off,i)=>i&mask?[]:[[keys[i|mask],off]]);
const factors={I:pairs(4),V:pairs(2),R:pairs(1)};
const withoutInput={V0:factors.V.slice(0,2),R0:factors.R.slice(0,2)};
const comparisons=[...Object.values(factors).flat(),['111','000'],['011','000']];
const strata={all:rows=>rows,nonReturn:rows=>rows.filter(nonReturn)};
const byUser=rows=>[...Map.groupBy(rows,r=>r.user).values()];

// Use a common set of observations for every pair in each factorial mean.
// Bootstrap the matched sessions, never the individual arms or switches.
function estimate(rows,contrasts,method){
  const needed=[...new Set(Object.values(contrasts).flat(2))];
  const selected=rows.filter(r=>needed.every(k=>r.arms[k]!==null));
  const effects=Object.fromEntries(Object.keys(contrasts).map(name=>[name,{
    method,n:selected.length,nonReturnN:count(selected,nonReturn)
  }]));
  const groups=byUser(selected).map(g=>[...Map.groupBy(g,r=>r.session).values()]);
  // Session vector: sample count, then Top1/Top3 net hits for each contrast.
  function vector(rows){
    const hits=Object.fromEntries(needed.map(k=>[k,[
      count(rows,r=>r.arms[k].apps[0]===r.y),count(rows,r=>r.arms[k].apps.includes(r.y))
    ]]));
    return [rows.length,...Object.values(contrasts).flatMap(pairs=>
      [0,1].map(j=>pairs.reduce((sum,[on,off])=>sum+hits[on][j]-hits[off][j],0)))];
  }
  for(const [stratum,subset] of Object.entries(strata)){
    const totals=vector(subset(selected));
    const clusters=groups.map(g=>g.map(session=>vector(subset(session))));
    const samples=totals.map(()=>[]);
    let state=seed;
    for(let b=0;totals[0]&&b<draws;b++){
      const sum=new Float64Array(totals.length);
      for(const person of clusters)for(let s=0;s<person.length;s++){
        state=(Math.imul(1664525,state)+1013904223)>>>0;
        const picked=person[Math.floor(state*person.length/2**32)];
        for(let j=0;j<sum.length;j++)sum[j]+=picked[j];
      }
      if(!sum[0])continue; // No non-return opportunities in this replicate.
      for(let j=1;j<sum.length;j++)samples[j].push(sum[j]/sum[0]);
    }
    let j=0;
    for(const [name,comparisons] of Object.entries(contrasts)){
      const metric=()=>{
        const dist=samples[++j].sort((a,b)=>a-b);
        const bound=q=>pct(dist[Math.floor(q*dist.length)],comparisons.length);
        return {pp:pct(totals[j],totals[0]*comparisons.length),
          ci95:dist.length?[bound(.025),bound(.975)]:null};
      };
      effects[name][stratum]={top1:metric(),top3:metric()};
    }
  }
  return effects;
}

function pairSlice(rows,on,off,ci){
  const hits=({top1,top3,predictedReturn})=>({top1,top3,predictedReturn});
  const result=score(rows,on,off);
  const {n,fixed,broken,fixed3,broken3,deltaPP,delta3PP}=result;
  return {n,off:hits(score(rows,off)),on:hits(result),fixed,broken,fixed3,broken3,deltaPP,delta3PP,
    ...(ci&&{ci95:ci.top1.ci95,ci95Top3:ci.top3.ci95})};
}

function contrastsFor(rows,users){
  const effects={...estimate(rows,factors,'complete_8'),...estimate(rows,withoutInput,'complete_4_I0')};
  // Pool available I toggles by observation-background pair, not by distinct
  // observation. Repeated backgrounds stay together in the session bootstrap.
  const pooled=rows.flatMap(({user,session,from,y,arms})=>factors.I
    .filter(([on,off])=>arms[on]&&arms[off])
    .map(([on,off])=>({user,session,from,y,arms:{'111':arms[on],'000':arms[off]}})));
  effects.I_paired=estimate(pooled,{I:[['111','000']]},'available_I_pairs').I;
  const contrasts={};
  for(const [on,off] of comparisons){
    const paired=r=>r.arms[on]&&r.arms[off];
    const ci=estimate(rows,{pair:[[on,off]]},'matched_pair').pair;
    if(on==='111'&&off==='000')effects['111-000']=ci;
    const compare=(group,interval)=>{
      const matched=group.filter(paired);
      return {all:pairSlice(matched,on,off,interval?.all),
        nonReturn:pairSlice(matched.filter(nonReturn),on,off,interval?.nonReturn)};
    };
    contrasts['x'+on+'-'+off]={...compare(rows,ci),
      users:users.map((g,i)=>({index:i+1,...compare(g)}))};
  }
  return {contrasts,effects,completeN:effects.I.n};
}

export function appMetrics(rows){
  rows.forEach(validate);
  const users=byUser(rows);
  const report=(key,available=()=>true)=>{
    const selected=rows.filter(available);
    return {all:score(selected,key),
      ...Object.fromEntries(Object.entries(slices).map(([k,f])=>[k,score(selected.filter(f),key)])),
      users:users.map((g,i)=>({index:i+1,...score(g.filter(available),key)}))};
  };
  const arms=Object.fromEntries(keys.map(k=>{
    const available=r=>r.arms[k]!==null;
    const selected=rows.filter(available);
    return [k,{...report(k,available),missing:rows.length-selected.length,
      matchedBase:report('000',available),...diagnostics(selected.map(r=>r.arms[k]))}];
  }));
  return {stats:report('stats'),arms,...contrastsFor(rows,users),bootstrap:{seed,draws}};
}
