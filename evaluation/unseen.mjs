import {readFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assembleBase,learnForegroundTransition,prepare,predict} from '../demo/engine.mjs';
import {toAgent2} from '../demo/agent2.mjs';
import {catalog,prefix} from './unseen-cases.mjs';
import {apps,identities,regimes,order,outcome} from './unseen-profiles.mjs';
import {replies} from './unseen-model.mjs';
import {baselineIndex} from './unseen-baselines.mjs';
import {phoneSamples} from './fusion-phone.mjs';
import {replayOnline} from './unseen-online.mjs';

const local=file=>new URL(file,import.meta.url);
const iso=t=>new Date(t).toISOString();
const clock=Date.UTC(2026,0,10);
const ids=f=>f.destinations.map(c=>c.app_id);
const event=f=>({user_ref:f.context.user_ref,s:f.session,t:Date.parse(f.event_at),
  available_at:f.available_at,app:f.context.foreground_app_id});
const byStage=['entry','page','task','path'];
const hit=(row,m)=>Number(row.picks[m][0]===row.actual);
const rate=(n,d)=>d?Number((100*n/d).toFixed(2)):null;
const count=(rows,fn)=>rows.filter(fn).length;
const sum=(rows,fn)=>rows.reduce((a,r)=>a+fn(r),0);

export function engineHash(){
  const sum=createHash('sha256');
  for(const dir of ['demo','replay']){
    const base=local('../'+dir+'/');
    for(const f of readdirSync(base).filter(x=>/\.(mjs|json)$/.test(x)&&!x.endsWith('.test.mjs')).sort())
      sum.update(dir+'/'+f).update(readFileSync(new URL(f,base),'utf8').replaceAll('\r\n','\n'));
  }
  return sum.digest('hex');
}

// Check disjointness on what was visible. Strip free text, subjects and
// IDs when verifying that the new entry routes differ structurally.
export function splitAudit(items){
  const learned=items.filter(i=>i.split==='learn');
  const shape=i=>prefix(i).map(f=>[f.action.type,
    Object.values(f.current_view.targets).map(t=>t.operation)]);
  const pages=new Set(learned.map(i=>prefix(i).at(-1).current_view.page));
  const tasks=new Set(learned.map(i=>i.task));
  const routes=new Set(learned.map(i=>JSON.stringify(shape(i))));
  const subjects=new Set(learned.map(i=>i.subject));
  const pairs=new Set(learned.map(i=>prefix(i)[0].context.foreground_app_id));
  const texts=new Set(learned.map(i=>i.topic));
  assert.equal(items.length,new Set(items.map(i=>i.key)).size);
  for(const i of items.filter(i=>i.split!=='learn')){
    const f=prefix(i);
    assert.ok(!subjects.has(i.subject) && !texts.has(i.topic));
    assert.equal(pairs.has(f[0].context.foreground_app_id),i.split!=='path');
    assert.equal(routes.has(JSON.stringify(shape(i))),i.split==='path');
    assert.equal(pages.has(f.at(-1).current_view.page),['entry','path'].includes(i.split));
    assert.equal(tasks.has(i.task),i.split!=='task');
  }
  return Object.fromEntries(['learn',...byStage].map(split=>{
    const part=items.filter(i=>i.split===split);
    return [split,{prefixes:part.length,pages:new Set(part.map(i=>prefix(i).at(-1).current_view.page)).size,
      tasks:new Set(part.map(i=>i.task)).size}];
  }));
}

// All five apps are already known through unrelated, single-app sessions.
// These neutral visits give no A→B→C supervision. Nobody is shown a future
// outcome to construct the candidate pool.
function seeds(user){
  return apps.map((app,j)=>({app,user_ref:user,s:'warm-'+j,t:clock-(6-j)*60000}));
}

function receipt(frames,app,ms){
  const last=frames.at(-1),at=Date.parse(last.available_at);
  const next={schema_version:1,session:last.session,seq:last.seq+1,revision:0,
    event_at:iso(at+60000),available_at:iso(at+60050),kind:'state_change',action:null,current_view:null,
    context:{...last.context,foreground_app_id:app},system_actions:[]};
  const audit={verified:true,execution_status:'succeeded',receipt_id:'sim-'+last.session,
    predicted_at:iso(at+ms),verified_at:next.available_at};
  assert.ok(audit.predicted_at<next.event_at);
  return {next,audit};
}

// Test outcomes are not generated until all rankings for that row exist.
// Held-out sessions are never written into either history, even after scoring.
export async function replayUser(user,regime,items,frozen,actualFor=outcome) {
  const foregroundHistory=seeds(user), index=baselineIndex(), rows=[];
  const training=items.filter(i=>i.split==='learn').sort((a,b)=>order(user,a)-order(user,b));
  const testing=items.filter(i=>i.split!=='learn').sort((a,b)=>order(user,a)-order(user,b));
  for(const [i,item] of [...training,...testing].entries()){
    const frames=prefix(item,user,user+'-session-'+i,clock+i*3600000);
    const {proposal,model,ms}=frozen.get(item.key);
    const opts={foregroundHistory};
    const ctx=prepare(frames,[],opts);
    const raw=assembleBase(ctx,proposal);
    const run=await predict(frames,[],async()=>({model,output:raw}),opts);
    if(i<training.length){
      const actual=actualFor(user,regime,item);
      const {next,audit}=receipt(frames,actual,ms);
      const row=learnForegroundTransition(frames,next,audit,{prediction:run});
      foregroundHistory.push(...frames.map(event),row??event(next));
      index.observe(frames,raw,actual);
      continue;
    }
    const pool=ctx.foregroundState.pool.map(c=>c.app_id);
    assert.deepEqual(new Set(pool),new Set(apps));
    const base=ctx.foreground, after=run.output.foreground_forecast;
    assert.deepEqual(after,{...base,destinations:after.destinations});
    assert.deepEqual(toAgent2(run.output).semantic.app_forecast.destinations,after.destinations);
    const simple=index.rank(frames,raw,pool);
    const picks={v7:ids(base),adaptive:ids(after)},matched={};
    for(const [model,r] of Object.entries(simple)){
      assert.deepEqual(new Set(r.ids),new Set(pool));
      picks[model]=r.ids.slice(0,3);
      matched[model]=r.matched;
    }
    assert.equal(matched.exact,0);
    if(item.split==='page'||item.split==='task')assert.equal(matched.page,0);
    if(item.split==='path')assert.ok(!matched.nearest&&!matched.semantic);
    if(run.fusion?.reason!=='applied')assert.deepEqual(after,base);
    const actual=actualFor(user,regime,item);
    rows.push({user,split:item.split,key:item.key,service:item.service,ms,picks,actual,matched,
      reason:run.fusion?.reason??'unavailable',from:frames[0].context.foreground_app_id});
  }
  return rows;
}

// Users share a small bank of prompts. Intervals quantify profile variation
// conditional on these prompts, never independent evidence for new screens.
function interval(rows,delta){
  const perUser=Object.values(Object.groupBy(rows,r=>r.user)).map(rs=>sum(rs,delta));
  let seed=17877;
  const boot=Array.from({length:2000},()=>{
    let score=0;
    for(let i=0;i<perUser.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      score+=perUser[Math.floor(seed/2**32*perUser.length)];
    }
    return rate(score,rows.length);
  }).sort((a,b)=>a-b);
  return [boot[50],boot[1949]];
}

function compare(rows,method,base='nearest'){
  const delta=r=>hit(r,method)-hit(r,base);
  const net=sum(rows,delta);
  return {gain:count(rows,r=>delta(r)>0),loss:count(rows,r=>delta(r)<0),
    net,pp:rate(net,rows.length),paired95pp:interval(rows,delta)};
}

function summary(rows){
  const scores={};
  for(const mode of Object.keys(rows[0].picks)){
    const top1=sum(rows,r=>hit(r,mode));
    scores[mode]={top1,top1_pct:rate(top1,rows.length),
      top3:count(rows,r=>r.picks[mode].includes(r.actual)),
      ...(mode in rows[0].matched && {matched:count(rows,r=>r.matched[mode]>0)})};
  }
  return {n:rows.length,scores,vsNearest:compare(rows,'adaptive'),
    lookupVsNearest:compare(rows,'semantic'),vsLookup:compare(rows,'adaptive','semantic'),
    applied:count(rows,r=>r.reason==='applied'),
    changed:count(rows,r=>r.picks.adaptive[0]!==r.picks.v7[0])};
}

function budgets(rows){
  return [500,1000,1500,2000,3000].map(ms=>{
    const ready=count(rows,r=>r.ms<ms);
    const top1=sum(rows,r=>hit(r,r.ms<ms?'adaptive':'v7'));
    return {ms,ready,top1,top1_pct:rate(top1,rows.length),
      vsNearestPP:rate(top1-sum(rows,r=>hit(r,'nearest')),rows.length)};
  });
}

// Paired counts on the same events. These are post hoc diagnostics, not
// evidence for changing the production gate or a way to choose a new one.
function differences(rows){
  const summarize=rs=>{
    const totals=Object.fromEntries(['v7','adaptive','nearest','semantic'].map(m=>[m,sum(rs,r=>hit(r,m))]));
    return {n:rs.length,...totals,netVsNearest:totals.adaptive-totals.nearest};
  };
  const applied=rows.filter(r=>r.reason==='applied');
  const fallback=rows.filter(r=>r.reason!=='applied');
  const services=[...new Set(rows.map(r=>r.service))];
  const withoutOne=services.map(s=>{
    const r=summarize(rows.filter(r=>r.service!==s));
    return rate(r.netVsNearest,r.n);
  });
  return {applied:summarize(applied),fallback:summarize(fallback),
    leaveOneServiceOutPP:[Math.min(...withoutOne),Math.max(...withoutOne)]};
}

function recognition(items,frozen){
  return Object.fromEntries(['learn',...byStage].map(split=>{
    const part=items.filter(i=>i.split===split);
    const hits=field=>count(part,i=>frozen.get(i.key).proposal[field]===i[field]);
    const delays=part.map(i=>frozen.get(i.key).ms).sort((a,b)=>a-b);
    return [split,{task:hits('task'),intent:hits('intent'),n:part.length,
      p50ms:delays[Math.ceil(.5*delays.length)-1],p95ms:delays[Math.ceil(.95*delays.length)-1]}];
  }));
}

export async function unseenReport(){
  const items=catalog(),splits=splitAudit(items),frozen=replies();
  const result={engine:engineHash(),model:'deepseek-flash',splits,recognition:recognition(items,frozen),
    simulatedUsers:identities,profiles:{}};
  for(const regime of regimes){
    const rows=[];
    for(let u=0;u<identities;u++)
      rows.push(...await replayUser('sim-'+u,regime,items,frozen));
    const known=rows.filter(r=>r.split==='entry'||r.split==='page');
    result.profiles[regime]=summary(known);
    if(regime==='mixed'){
      result.primary={
        bySplit:Object.fromEntries(byStage.map(s=>[s,summary(rows.filter(r=>r.split===s))])),
        samePlaceScreen:summary(known.filter(r=>r.service===0)),
        otherServices:summary(known.filter(r=>r.service!==0)),
        reasons:Object.fromEntries(Object.entries(Object.groupBy(known,r=>r.reason)).map(([k,v])=>[k,v.length])),
        budgets:budgets(known),diagnostics:{all:differences(known),
          entry:differences(known.filter(r=>r.split==='entry')),
          page:differences(known.filter(r=>r.split==='page'))}
      };
    }
  }
  result.scripted=await replayOnline(phoneSamples().map(s=>({...s,source:'scripted'})));
  return result;
}

if(import.meta.main){
  const r=await unseenReport();
  if(process.argv.includes('--check'))assert.deepEqual(r,JSON.parse(readFileSync(local('./unseen-results.json'))));
  else console.log(JSON.stringify(r,null,2));
}
