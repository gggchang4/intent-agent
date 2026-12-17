import {appFeatures,rankDestinations,utility} from './app-forecast.mjs';
import {compareDestinations,mapStream} from './app-stream.mjs';

// Reproduce using node evaluation/path-forecast.mjs --fit on LSApp train/dev.
export const pathPolicy=Object.freeze({
  weights:Object.freeze([
    -0.900911,-0.334896,0.497899,-0.66711,0.270889,0.04019,0.009522,
    -0.106165,0.911208,0.822377,0.125007,0.273282,-0.142837,0.050395,
    0.021719,-0.186583,0.065597,0.0431,-0.074184,0.001543,0.436827,
    -0.01415,0.024509,0.064927,0.029722,0.179912
  ]),
  alternativeWeight:.25,
  returnScale:.8
});

const rates=()=>({returns:0,trials:0});
const histogram=()=>({...rates(),n:0,hits:new Map()});
const count=(row,id)=>row.hits.get(id)?.count??0;
function bucket(map,key,make=histogram){
  if(!map.has(key))map.set(key,make());
  return map.get(key);
}
function trial(row,back){
  row.trials++;
  row.returns+=Number(back);
}
const heat=(item,clock)=>item?item.heat*2**((item.at-clock)/40):0;
function record(row,id,clock){
  const prev=row.hits.get(id);
  row.hits.set(id,{count:(prev?.count??0)+1,at:clock,heat:1+heat(prev,clock)});
  row.n++;
}

// Observe an A → B → C outcome only once C has opened. A session start
// supplies a B → C transition but never a trial of the A → B → A gate.
function pathHistory(){
  const paths=new Map(),edges=new Map(),escapes=new Map(),sources=new Map();
  const global=rates(),other=histogram();
  let last=null,clock=0;
  function push({app,from,path,gap}){
    clock++;
    if(from!==null){
      const back=app===last.from;
      if(last.from!==null){
        trial(global,back);
        trial(last.edge,back);
        trial(last.path,back);
        trial(last.source,back);
      }
      record(last.edge,app,clock);
      record(last.path,app,clock);
      if(!back){
        record(last.escape,app,clock);
        record(other,app,clock);
      }
    }
    last={app,from,gap,clock,global,other,path:bucket(paths,path),
      source:from===null?null:bucket(sources,from,rates),
      edge:bucket(edges,app),escape:bucket(escapes,app),
      depth:from===null?1:last.depth+1,loop:from!==null&&app===last.from};
  }
  return {push,get current(){return last;}};
}
const smooth=(n,total,prior=.5,k=5)=>(n+k*prior)/(total+k);
const bias=(row,k=5)=>smooth(row.returns,row.trials,.5,k);
const ratio=(n,total)=>Math.log((n+1)/(total-n+1));

// Condition on excluding A and B. Back off from exact paths to exits,
// B's transitions, personal frequency, then V6 scores.
function alternatives(state,destinations,back,edgeTotal,pathTotal){
  const {from,app,path,edge,other,escape,clock}=state;
  const otherTotal=other.n-count(other,from)-count(other,app);
  const exitTotal=escape.n-count(escape,from);
  const candidates=[];
  let total=0;
  for(const {app_id:id,score} of destinations){
    if(id===from)continue;
    const base=score/(1-back);
    const freq=smooth(count(other,id),otherTotal,base,15);
    const current=smooth(count(edge,id),edgeTotal,freq,15);
    const depart=smooth(count(escape,id),exitTotal,current,8);
    const route=smooth(count(path,id),pathTotal,depart,5);
    const recent=heat(escape.hits.get(id),clock)+heat(path.hits.get(id),clock);
    total+=recent;
    candidates.push({id,base,route,recent});
  }
  let mass=0;
  for(const item of candidates){
    const recent=(item.recent+4*item.route)/(total+4);
    item.route=(item.route+recent)/2;
    mass+=item.route;
  }
  // An explicit installed-app allowlist may exclude past destinations.
  for(const item of candidates)item.route/=mass;
  return candidates;
}

function branch(state,{destinations}){
  const {from,app,path,edge,source,global,other,clock}=state;
  if(from===null)return null;
  const back=destinations.find(c=>c.app_id===from)?.score;
  if(!back||back>=1)return null;
  const pathHit=path.hits.get(from),edgeHit=edge.hits.get(from);
  const pathReturns=pathHit?.count??0,edgeReturns=edgeHit?.count??0;
  const edgeTotal=edge.n-edgeReturns,pathTotal=path.n-pathReturns;
  const candidates=alternatives(state,destinations,back,edgeTotal,pathTotal);
  if(!candidates.length)return null;
  const x=[
    1,back,Math.log((back+1e-7)/(1-back+1e-7)),candidates[0].base,
    Number(state.loop),Math.log(state.depth),Math.log1p(state.gap/1000),
    bias(global,15),bias(source),bias(edge),bias(path),smooth(edgeReturns,edge.n),
    Math.log1p(edge.n),Math.log1p(path.n),Math.log1p(edgeTotal),Math.log1p(pathTotal),
    ratio(pathReturns,path.n),ratio(edgeReturns,edge.n),
    pathHit?Math.log1p(clock-pathHit.at):0,edgeHit?Math.log1p(clock-edgeHit.at):0,
    Number(!!pathHit),Number(!!edgeHit),Number(state.depth===2),Number(state.gap<=10000),
    Math.log1p(count(other,from)),Math.log1p(count(other,app))
  ];
  return {from,candidates,x};
}

export function pathContexts(train=[]){
  const model=appFeatures(train);
  return {openUser(options){
    const history=pathHistory(),stream=model.openUser(options,history.push);
    return mapStream(stream,context=>{
      const output=rankDestinations(context);
      const state=history.current;
      return {output,branch:branch(state,output),from:state.from};
    });
  }};
}

// Conditional shares among possible destinations if a switch occurs. The
// extra MRU3 nomination remains an independent V6 ranking.
export function pathRank(context,policy=pathPolicy){
  if(!context)return null;
  const {output,branch}=context;
  if(!branch)return output;
  const {weights,alternativeWeight:u,returnScale}=policy;
  const back=1/(1+Math.exp(-utility(weights,branch.x))/returnScale);
  const destinations=branch.candidates.map(({id,base,route})=>({
    app_id:id,score:(1-back)*((1-u)*base+u*route)
  }));
  destinations.push({app_id:branch.from,score:back});
  destinations.sort(compareDestinations);
  return {...output,destinations};
}

export function pathForecast(train=[]){
  const model=pathContexts(train);
  return {openUser:options=>mapStream(model.openUser(options),pathRank)};
}
