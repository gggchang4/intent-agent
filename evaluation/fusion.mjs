import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {forecast, learnForegroundTransition, predict, prepare} from '../demo/engine.mjs';
import {fuseForeground, fusionPolicy} from '../demo/semantic-fusion.mjs';
import {isApp} from '../demo/app-visits.mjs';
import {toAgent2} from '../demo/agent2.mjs';
import {scenarios} from './fusion-scenarios.mjs';
import {phoneSamples} from './fusion-phone.mjs';
import {controlCheck} from './fusion-controls.mjs';

const modes = ['v7','intent','task','joint','adaptive'];
const ids = forecast => forecast.destinations.map(d => d.app_id);
const read = file => JSON.parse(readFileSync(new URL(file,import.meta.url)));

// Predict before revealing the next observation. Only completed learning
// sessions are fed back. The phone test partition keeps a frozen history.
export async function replay(samples, {onPredict} = {}) {
  const users = new Map(), pages = new Map(), rows = [];
  for (const sample of samples) {
    const {user,frames,raw,model,phase,kind} = sample;
    if (!users.has(user)) users.set(user,[]);
    const foregroundHistory = users.get(user);
    const opts = {foregroundHistory};
    onPredict?.({frames,foregroundHistory});
    const prior = forecast(frames,opts).foreground_forecast;
    const ctx = prepare(frames,[],opts);
    const run = await predict(frames,[],async () => ({output:raw,model}),opts);
    const base = {...run.output,foreground_forecast:prior};
    assert.deepEqual(ctx.foreground,prior);
    const after = run.output.foreground_forecast??prior;
    // A cheap control: condition on the current page alone, with exactly the
    // same prior pool as the two model variants. Break ties in V7 order.
    const page = JSON.stringify([user,ctx.taskContext?.from_app_id,ctx.v.app_id,ctx.v.page]);
    if (!pages.has(page)) pages.set(page,new Map());
    const counts = pages.get(page);
    const simple = ctx.foregroundState.pool.map(c=>c.app_id)
      .sort((a,b)=>(counts.get(b)??0)-(counts.get(a)??0));
    assert.deepEqual(after.timing,prior.timing);
    assert.deepEqual(after.outside,prior.outside);
    assert.equal(after.candidate_count,prior.candidate_count);
    assert.deepEqual(toAgent2(run.output).semantic.app_forecast?.destinations??[],after.destinations);
    const {next,audit} = sample;
    assert.ok(audit.verified && audit.predicted_at < next.event_at);
    assert.equal(next.session,frames[0].session);
    assert.notEqual(next.context.foreground_app_id,prior.current_app_id);
    if (phase !== 'learn'&&isApp(next.context.foreground_app_id)) {
      const y = next.context.foreground_app_id;
      const group = !ctx.taskContext?'initial':y === ctx.taskContext.from_app_id?'returning':'third';
      const score = (mode,policy = fusionPolicy,stage) => {
        const relabel = p => stage ? {...p,current_task:{...p.current_task,stage}} : p;
        const candidate = {...relabel(base)};
        const info = fuseForeground(ctx,relabel(raw),candidate,{mode,policy,model});
        return {info,forecast:candidate.foreground_forecast};
      };
      const proposed = score('adaptive');
      assert.deepEqual(proposed.forecast,after);
      assert.deepEqual(proposed.info??null,run.fusion??null);
      rows.push({user,kind,group,y,score,session:frames[0].session,task:raw.current_task?.task_type,
        stage:raw.current_task?.stage,intent:raw.user_intents[0]?.intent_type,
        ms:sample.model_ms,lead:Date.parse(next.event_at)-Date.parse(audit.predicted_at),
        prior,after,info:run.fusion,simple,pageAvailable:counts.size>0,page:ctx.v.page});
    }
    if (phase !== 'test') {
      const actual = next.context.foreground_app_id;
      if(isApp(actual))counts.set(actual,(counts.get(actual)??0)+1);
      const learned = learnForegroundTransition(frames,next,audit,{prediction:run});
      for (const f of frames) foregroundHistory.push({user_ref:user,s:f.session,
        t:Date.parse(f.event_at),app:f.context.foreground_app_id,available_at:f.available_at});
      foregroundHistory.push(learned ?? {user_ref:user,s:next.session,
        t:Date.parse(next.event_at),app:next.context.foreground_app_id,available_at:next.available_at});
    }
  }
  return rows;
}

function measure(rows,mode,policy) {
  const result = {top1:0,top3:0,gain:0,loss:0,changed:0,applied:0,returning:0,third:0};
  const reasons = {};
  const byUser = new Map();
  for (const row of rows) {
    const {prior,y,group,user} = row;
    const {forecast:f,info} = mode === 'v7' || mode === 'page' ? {forecast:prior} : row.score(mode,policy);
    const before = ids(prior)[0], candidates = mode === 'page' ? row.simple.slice(0,3) : ids(f);
    const hit = candidates[0] === y;
    if (mode === 'page' && row.pageAvailable) result.applied++;
    const diff = Number(hit)-Number(before===y);
    if (info?.reason === 'applied') result.applied++;
    else {
      assert.deepEqual(f,prior);
      if (info) reasons[info.reason] = (reasons[info.reason] ?? 0)+1;
    }
    if (hit) { result.top1++; result[group]=(result[group]??0)+1; }
    if (candidates.includes(y)) result.top3++;
    if (diff === 1) result.gain++;
    if (diff === -1) result.loss++;
    if (before !== candidates[0]) result.changed++;
    const cluster=byUser.get(user)??{net:0,n:0};
    cluster.net+=diff;
    cluster.n++;
    byUser.set(user,cluster);
  }
  if (mode === 'adaptive') {
    result.fallback = reasons;
    if (byUser.size > 1) result.paired95pp = interval([...byUser.values()]);
  }
  return result;
}

// Resample complete users, not repeated templates within each simulated log.
function interval(users) {
  let seed = 10537;
  const samples = Array.from({length:2000},() => {
    let total = 0, n = 0;
    for (let i=0;i<users.length;i++) {
      seed = (Math.imul(seed,1664525)+1013904223)>>>0;
      const sample=users[Math.floor(seed/2**32*users.length)];
      total+=sample.net;
      n+=sample.n;
    }
    return total*100/n;
  }).sort((a,b)=>a-b);
  return [samples[50],samples[1949]].map(x=>+x.toFixed(2));
}

function summary(rows) {
  return {n:rows.length, users:new Set(rows.map(r=>r.user)).size,
    returning:rows.filter(r=>r.group==='returning').length,
    modes:Object.fromEntries([...modes,'page'].map(mode=>[mode,measure(rows,mode)]))};
}

function select(rows) {
  // Tune on separate simulated users. Prefer fewer regressions when tied.
  const results = [];
  for (const min of [3,5]) for (const strength of [1,2,5,10]) for (const lift of [.15,.30,.5]) {
    const policy={strength,min,lift};
    const r=measure(rows,'adaptive',policy);
    results.push({policy,net:r.gain-r.loss,loss:r.loss,applied:r.applied});
  }
  return results.sort((a,b)=>b.net-a.net || a.loss-b.loss || a.applied-b.applied)[0];
}

function breakdown(rows) {
  return Object.fromEntries([...new Set(rows.map(r=>r.kind))].map(kind=>{
    const part=rows.filter(r=>r.kind===kind);
    return [kind,{n:part.length,v7:measure(part,'v7').top1,adaptive:measure(part,'adaptive').top1}];
  }));
}

// Stage error stress test only. Perturb the current label, keeping the actual
// frozen model decisions in each simulated user's previous sessions intact.
export function stageStress(rows) {
  const swapped=rows.map(r=>{
    const stage=({details:'results',results:'details'})[r.stage];
    assert.ok(stage);
    return {...r,score:(m,p)=>r.score(m,p,stage)};
  });
  const strict={...fusionPolicy,stageBackoff:false};
  return {n:rows.length,clean:measure(rows,'adaptive',strict),
    strict:measure(swapped,'adaptive',strict),backoff:measure(swapped,'adaptive')};
}

function phoneExamples(rows) {
  const first = f => f.destinations.map(d => [d.app_id,+d.rank_weight.toFixed(5)]);
  return rows.map(r=>({session:r.session,task:r.task,stage:r.stage,intent:r.intent,
    prior:first(r.prior),after:first(r.after),actual:r.y,reason:r.info?.reason??'no_path',
    ...(r.info?.matched!=null && {matched:r.info.matched,comparison:r.info.comparison}),
    model_ms:r.ms,lead_ms:r.lead}));
}

function latency(rows) {
  const samples=[];
  for(let i=0;i<120;i++) for(const r of rows){
    const start=performance.now();
    r.score('adaptive');
    if(i>=20)samples.push((performance.now()-start)*1000);
  }
  samples.sort((a,b)=>a-b);
  return {unit:'us',n:samples.length,p50:samples[Math.floor(samples.length*.5)],p95:samples[Math.floor(samples.length*.95)]};
}

export async function report() {
  const synthetic=await replay(scenarios('test'));
  const phone=await replay(phoneSamples());
  return {policy:fusionPolicy,simulated:{...summary(synthetic),profiles:breakdown(synthetic),
    samePage:summary(synthetic.filter(r=>r.page==='门店详情'))},
    phone:{unscorable:phoneSamples().filter(s=>s.phase==='test').length-phone.length,...summary(phone),examples:phoneExamples(phone)},controls:await controlCheck()};
}

export async function example() {
  const samples=phoneSamples();
  const first=samples.findIndex(s=>s.phase==='test');
  let input;
  await replay(samples.slice(0,first+1),{onPredict:({frames,foregroundHistory})=>{
    if(frames===samples[first].frames) input={frames,memory:[],foregroundHistory};
  }});
  return input;
}

if (import.meta.main) {
  if(process.argv.includes('--stress')){
    console.log(JSON.stringify(stageStress(await replay(scenarios('dev'))),null,2));
  }else if(process.argv.includes('--dev')){
    const dev=await replay(scenarios('dev'));
    console.log(JSON.stringify({selected:select(dev),initial:measure(dev,'adaptive',{strength:2,min:3,lift:.3}),
      ...summary(dev),profiles:breakdown(dev)},null,2));
  }else if(process.argv.includes('--example')){
    console.log(JSON.stringify(await example(),null,2));
  }else if(process.argv.includes('--bench')){
    console.log(latency(await replay(phoneSamples())));
  }else{
    const result=await report();
    if(process.argv.includes('--check')){
      const previous=read('./fusion-results.json');
      assert.deepEqual(result.simulated,previous.simulated);
      assert.equal(result.phone.n+result.phone.unscorable,previous.phone.n);
      assert.deepEqual(select(await replay(scenarios('dev'))).policy,fusionPolicy);
    }
    else console.log(JSON.stringify(result,null,2));
  }
}
