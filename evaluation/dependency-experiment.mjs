import {fitResidual} from './conditional-rank.mjs';
import {candidates,scored,gated} from '../demo/dependency-rank.mjs';

const count=(rows,f)=>rows.filter(f).length;
const pct=(n,total)=>total?+(100*n/total).toFixed(2):null;
const ids=pool=>pool.map(a=>a.app_id);
const eligible=kind=>r=>r.pool.length>1&&r.pool.some(a=>a.app_id===r.y)&&
  (kind==='roles'||r.d.reason==='valid');

export function fit(rows,l2=5,kind='joint'){
  if(rows.some(r=>!r.learn))throw Error('Held-out observation in training');
  const examples=rows.filter(eligible(kind)).map(({pool,from,d,y})=>({
    chosen:pool.findIndex(a=>a.app_id===y),candidates:candidates(pool,from,d,kind)
  }));
  if(!examples.length)throw Error('No training alternatives');
  return fitResidual(examples,{l2}).map(w=>+w.toFixed(10));
}

// Fit every valid ordering including weak guesses. The online cue gate stays independent.
// Split by complete session within each user's learning interval. Evaluate
// untruncated conditional log loss, then refit using the entire learning block.
export function train(rows,kind='joint'){
  const early=[],dev=[];
  for(const group of Map.groupBy(rows,r=>r.user).values()){
    const sessions=[...Map.groupBy(group,r=>r.session).values()];
    const cut=Math.floor(.75*sessions.length);
    early.push(...sessions.slice(0,cut).flat());
    dev.push(...sessions.slice(cut).flat().filter(eligible(kind)));
  }
  if(!dev.length)throw Error('No validation alternatives');
  const trials=[1,5,20,100].map(l2=>{
    const weights=fit(early,l2,kind);
    const nll=dev.reduce((sum,{pool,from,d,y})=>{
      const p=scored(pool,from,d,weights,kind).find(a=>a.app_id===y);
      return sum-Math.log(p.score);
    },0)/dev.length;
    return {l2,nll:+nll.toFixed(8)};
  });
  const {l2}=trials.toSorted((a,b)=>a.nll-b.nll||b.l2-a.l2)[0];
  return {weights:fit(rows,l2,kind),eligible:count(rows,eligible(kind)),dev:dev.length,trials,l2};
}

export function score(row,policy){
  const {from,pool,d,old}=row;
  const joint=gated(pool,from,d,policy.joint.weights);
  const control=scored(pool,from,null,policy.roles.weights,'roles');
  const picks={previous:from&&pool.some(a=>a.app_id===from)?[from]:[],
    old,stats:ids(pool),sourceControl:ids(control),model:pool.length<2?ids(pool):d.order,
    full:ids(joint.ranking)};
  return {...row,picks,reason:joint.reason};
}

export function paired(rows,method,base){
  const hit=(r,m)=>r.picks[m][0]===r.y;
  const gain=count(rows,r=>hit(r,method)&&!hit(r,base));
  const loss=count(rows,r=>!hit(r,method)&&hit(r,base));
  return {gain,loss,pp:pct(gain-loss,rows.length)};
}

export function group(rows){
  const n=rows.length;
  const nonReturn=rows.filter(r=>r.from&&r.from!==r.y);
  const methods={};
  for(const name of Object.keys(rows[0]?.picks??{})){
    const hit=r=>r.picks[name][0]===r.y;
    const top1=count(rows,hit),top3=count(rows,r=>r.picks[name].slice(0,3).includes(r.y));
    const nr=count(nonReturn,hit);
    methods[name]={top1,top3,nr,hit1:pct(top1,n),hit3:pct(top3,n),nonReturn:pct(nr,nonReturn.length)};
  }
  return {n,users:new Set(rows.map(r=>r.user)).size,sessions:new Set(rows.map(r=>r.session)).size,
    nonReturn:nonReturn.length,reachable:count(rows,r=>r.pool.some(a=>a.app_id===r.y)),
    changed:count(rows,r=>r.picks.stats[0]!==r.picks.full[0]),applied:count(rows,r=>r.reason==='applied'),
    retrain:paired(rows,'stats','old'),semantic:paired(rows,'full','stats'),overall:paired(rows,'full','old'),methods};
}

export function describe(rows){
  const slice=f=>group(rows.filter(f));
  const calls=rows.filter(r=>r.ms>0).map(r=>r.ms).sort((a,b)=>a-b);
  const grounded=rows.filter(({d})=>d.reason==='valid'&&d.target&&
    ['direct','via_home'].includes(d.route)&&['request','control','object'].includes(d.cue));
  return {all:group(rows),direct:slice(r=>!r.viaHome),viaHome:slice(r=>r.viaHome),
    initial:slice(r=>!r.from),returning:slice(r=>r.y===r.from),nonReturn:slice(r=>r.from&&r.y!==r.from),
    unseen:slice(r=>r.n===0),sparse:slice(r=>r.n<=2),
    byUser:[...Map.groupBy(rows,r=>r.user).values()].map(group),
    calls:calls.length,ms50:calls[Math.ceil(calls.length*.5)-1]??null,ms95:calls[Math.ceil(calls.length*.95)-1]??null,
    grounded:grounded.length,disagree:count(grounded,r=>r.d.target!==r.picks.stats[0]),
    changedTop3:count(rows,r=>r.picks.full.slice(0,3).some((app,i)=>app!==r.picks.stats[i])),
    beforeLastPoll:count(rows,r=>r.ms>0&&r.ms<r.until),
    appliedBeforeLastPoll:count(rows,r=>r.ms>0&&r.ms<r.until&&r.reason==='applied'),
    reasons:Object.fromEntries(
      [...Map.groupBy(rows,r=>r.reason)].map(([reason,g])=>[reason,g.length]))};
}
