// node evaluation/semantic-path.mjs [--dev|--test]
// Next distinct sampled app, conditional on a switch within the recorded segment.
// FingerTip has no session marker. Act2 segments break at ambiguous timestamps.
// Neither dataset provides continuous foreground telemetry or live UI semantics.
import {forecastData} from './forecast-data.mjs';
import {appForecast} from '../demo/app-forecast.mjs';
import {observe} from '../demo/recognizer.mjs';
import {intentEngine,intentProfiles} from '../demo/sequence-engine.mjs';
import {ranked} from '../demo/distribution.mjs';
import {modeScores,rankingChange} from './forecast-replay.mjs';

function histogram(){
  return {n:0,counts:new Map()};
}
function add(hist,app){
  hist.n++;
  hist.counts.set(app,(hist.counts.get(app)??0)+1);
}

// The label supervises training only, at the FIRST appearance of the source
// app. A later observation of that same app cannot revise the source label.
function fitTransitions(train){
  const table=new Map();
  for(const {events} of train){
    let first;
    for(const e of events){
      if(first&&first.s===e.s){
        if(first.app===e.app)continue;
        if(!table.has(first.app))table.set(first.app,{all:histogram(),classes:new Map()});
        const {all,classes}=table.get(first.app);
        if(!classes.has(first.y))classes.set(first.y,histogram());
        add(all,e.app);
        add(classes.get(first.y),e.app);
      }
      first=e;
    }
  }
  return table;
}

const top3=scores=>ranked(scores).map(([app])=>app);

// Equal-weight geometric pool with V6. The matched control uses only app
// transitions. Retained posterior mass refines that distribution, with five
// pseudo-observations from the control. Unseen classes and tail mass back off.
export function rerank(destinations,row,current){
  const base=destinations.slice(0,3).map(x=>x.app_id);
  if(!row)return {base,control:base,semantic:base};
  const {all,classes}=row;
  const control=new Map(),semantic=new Map();
  for(const {app_id:app,score} of destinations){
    const p=((all.counts.get(app)??0)+1/destinations.length)/(all.n+1);
    let q=p;
    for(const candidate of current){
      const hist=classes.get(candidate.label);
      if(hist)q+=candidate.score*((hist.counts.get(app)??0)-hist.n*p)/(hist.n+5);
    }
    control.set(app,score*p);
    semantic.set(app,score*q);
  }
  return {base,control:top3(control),semantic:top3(semantic)};
}

export function replay(train,users,intents){
  const paths=appForecast(train),table=fitTransitions(train),rows=[];
  for(const {events,user} of users){
    const path=paths.openUser(),intent=intents.openUser();
    let pending;
    for(const event of events){
      const o=observe(event);
      const same=pending&&pending.s===o.s;
      const {current}=intent.advance(o);
      if(same&&pending.app===o.app)continue;
      if(same){
        const {prediction,from,available,t}=pending;
        rows.push({...prediction,user,y:o.app,gap:o.t-t,covered:available.has(o.app),
          third:from!==undefined&&from!==o.app});
      }
      const {destinations}=path.advance(o);
      pending={...o,from:same?pending.app:undefined,available:new Set(destinations.map(x=>x.app_id)),
        prediction:rerank(destinations,table.get(o.app),current)};
    }
  }
  return rows;
}

function summarize(rows){
  const gaps=rows.map(r=>r.gap).sort((a,b)=>a-b);
  const medianGapMs=gaps.length?(gaps[Math.floor((gaps.length-1)/2)]+gaps[Math.floor(gaps.length/2)])/2:null;
  const modes=modeScores(rows,['base','control','semantic']);
  const change=reference=>rankingChange(rows,reference,'semantic');
  return {n:rows.length,users:new Set(rows.map(r=>r.user)).size,covered:rows.filter(r=>r.covered).length,
    within30s:gaps.filter(t=>t<=30_000).length,medianGapMs,
    modes,vsBase:change('base'),vsControl:change('control')};
}

export function semanticReport(id,split='dev'){
  if(!intentProfiles.includes(id))throw Error('Unknown task or split');
  const {train,users,sourceHash}=forecastData(id,split);
  const rows=replay(train,users,intentEngine(id,train));
  return {id,split,sourceHash,trainUsers:train.length,evaluationUsers:users.length,
    all:summarize(rows),third:summarize(rows.filter(r=>r.third))};
}

if(import.meta.main){
  const [flag='--dev',...rest]=process.argv.slice(2);
  if(!['--dev','--test'].includes(flag)||rest.length)throw Error('Expected --dev or --test');
  console.log(JSON.stringify(intentProfiles.map(id=>semanticReport(id,flag.slice(2))),null,2));
}
