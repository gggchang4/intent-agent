import {observe} from './recognizer.mjs';
import {compareDestinations,mapStream,openingClock} from './app-stream.mjs';
import {isApp} from './app-visits.mjs';

// Frozen on LSApp training and development users. Refit in memory with
// node evaluation/app-forecast.mjs --fit. Index order follows features() below.
export const destinationPolicy=Object.freeze({
  all:Object.freeze([
    -0.37024, 0.42317, -0.03343, 0.49386, -0.30946,
    -0.13487, 1.70997, 0.3136, -0.21368, 0.72143,
    0.35686, -0.32659, 0.38598, 0.11564, 0.1501,
    0.19009, 5.56687, -1.59105, 0.22143, 0.63273,
    0.17503, 1.5201, 0.15846, -0.51698, 2.01988
  ]),
  outside:Object.freeze([
    -0.55122, 0.61541, -0.18641, 0.29223, -0.26502,
    0.45196, 1.91918, 0.41809, 0.16877, 1.17025,
    0, 0, 0, 0, 0.07217,
    0.78686, 4.08713, -1.20571, 0.25333, 0.1302,
    0, 0, 0, 0, 0
  ])
});

function histogram(){
  return {n:0,counts:new Map()};
}
function record(row,app){
  row.n++;
  row.counts.set(app,(row.counts.get(app)??0)+1);
}
function bucket(table,key){
  if(!table.has(key))table.set(key,histogram());
  return table.get(key);
}
const count=(row,app)=>row?.counts.get(app)??0;
const path=(from,app)=>JSON.stringify([from,app]);
const period=t=>Math.floor(t/14_400_000)%6;

function counts(){
  return {all:histogram(),moves:new Map(),paths:new Map(),
    returns:histogram(),from:new Map(),via:new Map()};
}

// Counts can span training users. The clock and previous path never do.
function recordOpenings(state){
  const opening=openingClock();
  let last;
  return input=>{
    const event=observe(input??{});
    const {s}=event;
    if(!(typeof s==='string'?s.trim():Number.isSafeInteger(s)))throw Error('Invalid app observation');
    const visit=opening(event);
    if(!visit)return null;
    const app=event.app.trim();
    const {from,gap}=visit;
    if(from!==null){
      record(bucket(state.moves,from),app);
      record(bucket(state.paths,last.path),app);
      if(last.from!==null){
        const back=app===last.from;
        record(state.returns,back);
        record(bucket(state.from,last.from),back);
        record(bucket(state.via,from),back);
      }
    }
    record(state.all,app);
    last={...event,app,segment:visit.segment,from,path:path(from,app),gap};
    return last;
  };
}

function context(state,{app,path,from}){
  return {all:state.all,moves:state.moves.get(app),paths:state.paths.get(path),
    returns:state.returns,from:state.from.get(from),via:state.via.get(app)};
}

const logCount=(row,app)=>Math.log1p(count(row,app));
const share=(n,row,strength)=>n/((row?.n??0)+strength);
const returnBias=row=>row?(count(row,true)-row.n/2)/(row.n+5):0;

function features(app,pop,user,current,seen,mru,byHour){
  const visit=seen.get(app),distance=visit?user.all.n-visit.at:0;
  const returning=app===current.from;
  const popMoves=count(pop.moves,app),popPaths=count(pop.paths,app);
  const userMoves=count(user.moves,app),userPaths=count(user.paths,app);
  return [
    // Population and individual counts, one-step transitions and A → B → candidate.
    logCount(pop.all,app)/8,Math.log1p(popMoves)/6,Math.log1p(popPaths)/4,
    share(popMoves,pop.moves,10),share(popPaths,pop.paths,10),
    logCount(user.all,app)/5,Math.log1p(userMoves)/4,Math.log1p(userPaths)/3,
    share(userMoves,user.moves,4),share(userPaths,user.paths,3),
    // Return and other recent candidates compete in the same ranking.
    Number(returning),Number(returning)*Math.log1p(current.gap/1000)/5,
    Number(mru[1]===app),Number(mru[2]===app),Number(visit?.segment===current.segment),
    visit?Math.log1p((current.t-visit.t)/1000)/10:0,Number(!!visit),
    visit?Math.log1p(distance)/4:0,
    visit?Math.log1p(visit.heat*2**(-distance/12)):0,
    logCount(byHour,app)/4,
    // Count completed A → B → A opportunities separately for both roles.
    returning?returnBias(pop.from):0,returning?returnBias(pop.via):0,
    returning?returnBias(user.returns):0,returning?returnBias(user.from):0,returning?returnBias(user.via):0
  ];
}

// Shared by offline fitting and live inference. Only the training population is
// shared. Each personal history belongs to exactly one openUser() instance.
export function appFeatures(train=[]){
  const aggregate=counts();
  for(const {events} of train){
    const append=recordOpenings(aggregate);
    for(const event of events)append(event);
  }
  return {
    openUser({installedApps}={},onOpening){
      if(installedApps!==undefined && (!Array.isArray(installedApps) ||
        installedApps.some(a=>typeof a!=='string'||!a.trim())))throw Error('Invalid installed app IDs');
      const catalog=new Set(installedApps?.map(a=>a.trim()).filter(isApp)??aggregate.all.counts.keys());
      const state=counts(),append=recordOpenings(state);
      const seen=new Map(),hours=new Map();
      let current,mru=[];
      function remember(input){
        const visit=append(input);
        if(!visit)return;
        current=visit;
        const {app,t,segment}=current;
        if(installedApps===undefined)catalog.add(app);
        mru=[app,...mru.filter(x=>x!==app)].slice(0,3);
        const old=seen.get(app),at=state.all.n;
        const heat=1+(old?old.heat*2**((old.at-at)/12):0);
        seen.set(app,{at,t,segment,heat});
        record(bucket(hours,period(t)),app);
        // Optional path model observes exactly the validated, deduplicated prefix.
        onOpening?.({...current});
      }
      function snapshot(){
        const pop=context(aggregate,current),user=context(state,current);
        const byHour=hours.get(period(current.t));
        const candidates=[];
        for(const app of catalog){
          if(app===current.app)continue;
          candidates.push({app_id:app,x:features(app,pop,user,current,seen,mru,byHour)});
        }
        return {current_app_id:current.app,recent_app_ids:mru.slice(),candidates};
      }
      return {
        advance(input){
          remember(input);
          return isApp(input.app)?snapshot():null;
        },
        // History only depends on observations. Build candidates once at the final cutoff.
        prime(events){
          if(!Array.isArray(events))throw Error('Expected an array of app observations');
          for(const input of events)remember(input);
          return isApp(events.at(-1)?.app)?snapshot():null;
        }
      };
    }
  };
}

export function utility(weights,x){
  let score=0;
  for(let j=0;j<weights.length;j++)score+=weights[j]*x[j];
  return score;
}

function rank(candidates,weights,firstOnly=false){
  const scores=candidates.map(({app_id,x})=>({app_id,score:utility(weights,x)}));
  if(!scores.length)return scores;
  const best=scores.reduce((a,b)=>compareDestinations(a,b)<=0?a:b);
  const peak=best.score;
  let total=0;
  for(const item of scores){
    item.score=Math.exp(item.score-peak);
    total+=item.score;
  }
  if(firstOnly)return [{app_id:best.app_id,score:best.score/total}];
  for(const item of scores)item.score/=total;
  return scores.sort(compareDestinations);
}

// Scores are conditional shares, not the probability that a switch will happen.
// The additional nomination is normalized separately over apps outside MRU3.
export function rankDestinations({current_app_id,recent_app_ids,candidates},policy=destinationPolicy){
  const eligible=candidates.filter(c=>!recent_app_ids.includes(c.app_id));
  return {current_app_id,recent_app_ids,destinations:rank(candidates,policy.all),
    outside:rank(eligible,policy.outside,true)[0]??null};
}

export function appForecast(train=[]){
  const model=appFeatures(train);
  return {openUser:options=>mapStream(model.openUser(options),rankDestinations)};
}
