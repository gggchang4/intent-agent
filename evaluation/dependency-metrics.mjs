// Paired scores for one preselected slice. Keep empty rankings in the denominator.
const id=value=>typeof value==='string'&&!!value.trim();
const key=value=>id(value)||Number.isSafeInteger(value);

export function summarize(rows,baseline='v7'){
  const names=Object.keys(rows[0]?.picks??{});
  if(rows.length&&!names.includes(baseline))throw Error('Missing baseline ranking');
  for(const {user,session,y,picks} of rows){
    if(!key(user)||!key(session)||!id(y))throw Error('Missing identity or observed destination');
    if(!picks||Object.keys(picks).length!==names.length||names.some(name=>
      !Object.hasOwn(picks,name)||!Array.isArray(picks[name])||!picks[name].every(id)))
      throw Error('Every method needs a ranking on every row. Use [] for abstentions.');
  }

  const groups=[...Map.groupBy(rows,r=>r.user).values()];
  const sessions=groups.reduce((n,g)=>n+new Set(g.map(r=>r.session)).size,0);
  const home=rows.filter(r=>r.y==='home').length;
  const macro=sum=>Number((100*sum/groups.length).toFixed(2));

  function score(name){
    let top1=0,top3=0,gain=0,loss=0,appPicks=0,appHits=0,falseApp=0,falseHome=0,firstAppHits=0;
    let sum1=0,sum3=0;
    for(const group of groups){
      let hits1=0,hits3=0;
      for(const {picks,y} of group){
        const rank=picks[name],first=rank[0],hit=first===y,prior=picks[baseline][0]===y;
        if(hit)hits1++;
        if(rank.slice(0,3).includes(y))hits3++;
        if(hit&&!prior)gain++;
        if(!hit&&prior)loss++;
        if(first&&first!=='home'){
          appPicks++;
          if(hit)appHits++;
          if(y==='home')falseApp++;
        }
        if(y!=='home'&&first==='home')falseHome++;
        if(rank.find(app=>app!=='home')===y)firstAppHits++;
      }
      top1+=hits1;
      top3+=hits3;
      sum1+=hits1/group.length;
      sum3+=hits3/group.length;
    }
    return {top1,top3,gain,loss,appPicks,appHits,falseApp,falseHome,firstAppHits,
      macroTop1:macro(sum1),macroTop3:macro(sum3)};
  }

  return {n:rows.length,users:groups.length,sessions,home,apps:rows.length-home,baseline,
    methods:Object.fromEntries(names.map(name=>[name,score(name)]))};
}
