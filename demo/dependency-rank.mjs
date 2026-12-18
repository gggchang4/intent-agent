// The statistical log-score is the offset. The route conditions the target
// application. A launcher never receives a logit of its own.
export const roles=['source'];
export const ordering=['first','second','third'];
export const signals=['target','direct_target','via_home_target','resume_target','handoff_target',
  'request_or_object_target','control_target','activity_target'];

export function candidates(pool,from,d,kind='joint'){
  return pool.map(({app_id,score})=>{
    const x=[app_id===from];
    if(kind!=='roles'){
      const rank=d?.order.indexOf(app_id);
      x.push(rank===0,rank===1,rank===2);
      const t=d?.target===app_id;
      if(kind==='joint')x.push(t,t&&d.route==='direct',t&&d.route==='via_home',
        t&&d.need==='resume',t&&d.need==='handoff',t&&['object','request'].includes(d.cue),
        t&&d.cue==='control',t&&d.cue==='activity');
    }
    return {app_id,offset:Math.log(Math.max(Number.MIN_VALUE,score)),x:x.map(Number)};
  });
}

export function scored(pool,from,d,weights,kind='joint'){
  const values=candidates(pool,from,d,kind).map(({app_id,offset,x})=>{
    if(weights.length!==x.length)throw Error('Mismatched destination policy');
    const z=x.reduce((s,v,i)=>s+v*weights[i],offset);
    if(!Number.isFinite(z))throw Error('Non-finite destination policy');
    return {app_id,score:z};
  });
  const peak=Math.max(...values.map(r=>r.score));
  let mass=0;
  for(const r of values){r.score=Math.exp(r.score-peak);mass+=r.score;}
  for(const r of values)r.score/=mass;
  return values.sort((a,b)=>b.score-a.score);
}

export function gated(pool,from,d,weights,kind='joint'){
  const fallback=reason=>({ranking:pool,reason});
  if(pool.length<2)return fallback('no_alternative');
  if(d?.reason!=='valid')return fallback(d?.reason??'missing');
  if(d.cue==='none')return fallback('no_cue');
  const ranked=scored(pool,from,d,weights,kind);
  const first=ranked[0].app_id;
  if(first!==pool[0].app_id&&(!['direct','via_home'].includes(d.route)||
    first!==d.target||d.cue==='activity'))return fallback('unverified_route');
  return {ranking:ranked,reason:'applied'};
}
