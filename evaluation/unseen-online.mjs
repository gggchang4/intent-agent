// Local, already de-identified JSONL only. The source and audit are collector
// attestations. This replay checks their consistency, not the collector's identity.
import {lstatSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {prepare, predict, learnForegroundTransition} from '../demo/engine.mjs';
import {isApp,openingClock} from '../demo/app-visits.mjs';
import {packPrediction} from '../demo/proposal.mjs';
import {tasks, stages, intents} from '../demo/vocabulary.mjs';
import {isCurrent, canUseForeground} from '../replay/chain.mjs';
import {baselineIndex} from './unseen-baselines.mjs';

const check = (ok,reason) => { if (!ok) throw Error(reason); };
const text = s => typeof s === 'string' && s.trim() && s.trim() === s;
const app = f => f.context.foreground_app_id;
const suffix = next => Array.isArray(next) ? next : [next];
const applicationFrames = frames => frames.filter(f=>isApp(app(f)));
const time = s => {
  const valid = text(s) && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(s);
  check(valid && Number.isFinite(Date.parse(s)) &&
    new Date(s.slice(0,10)).toISOString().startsWith(s.slice(0,10)), 'invalid timestamp');
  return Date.parse(s);
};

// All clocks refer to the captured run, never to the speed of this replay.
// deadlineMs is an optional budget from the last frame's availability.
// invalidated_at records the first intervening page or revision change.
export function assessArrival(row,{deadlineMs}={}) {
  const {frames,raw,audit,next,invalidated_at} = row;
  // An intervening desktop also invalidates a late prediction, even though
  // the target application may only become visible several seconds later.
  const start = time(frames.at(-1).available_at), switchAt = time(suffix(next)[0].event_at);
  check(start < switchAt, 'outcome must follow observation');
  check(deadlineMs === undefined || (Number.isFinite(deadlineMs) && deadlineMs > 0), 'invalid deadline');
  const deadline = Math.min(switchAt,start+(deadlineMs ?? Infinity));
  const staleAt = invalidated_at == null ? Infinity : time(invalidated_at);
  check(staleAt === Infinity || start < staleAt && staleAt <= switchAt, 'invalid page change');
  const completed = row.predicted_at ?? (row.source==='scripted' ? audit.predicted_at : null);
  if (raw == null) {
    check(completed == null && audit.predicted_at == null, 'missing result with completion timestamp');
    return {status:'missing',latency_ms:null,lead_ms:null};
  }
  const end = time(completed);
  check(end >= start && (audit.predicted_at == null || time(audit.predicted_at) === end), 'invalid completion');
  const status = end < Math.min(staleAt,deadline) ? 'ready' : staleAt < deadline ? 'stale' : 'late';
  return {status,latency_ms:end-start,lead_ms:switchAt-end};
}

function checkPacket(raw,ctx,model) {
  if (raw == null) return;
  check(text(model) && !/^(local|offline|fixture|mock)(-|$)/i.test(model), 'expected a model result');
  const {last,v} = ctx;
  check(isCurrent(raw,last) && raw.as_of === last.available_at && !raw.basis &&
    !raw.foreground_forecast && !raw.conditional_tasks && !raw.memory_evidence?.length &&
    (raw.observed.user_ref == null || raw.observed.user_ref === last.context.user_ref) &&
    raw.observed.page === (v?.page ?? null) && isDeepStrictEqual(raw.observed.events,ctx.events),
    'unbound or postprocessed model result');
  const task = raw.current_task;
  check((task === null || (tasks.has(task?.task_type) && app(last) === task.app_id &&
    (task.stage === null || stages.has(task.stage)))) && raw.user_intents.length <= 1 &&
    raw.user_intents.every(i=>intents.has(i.intent_type)) && raw.next_actions.length <= 3 &&
    raw.next_tasks.length <= 1, 'invalid proposal');
  if (task?.object) {
    const ref = Object.keys(ctx.objects).find(k=>ctx.objects[k]===task.object.id);
    check(ref != null && isDeepStrictEqual({...v.entities[ref],id:ctx.objects[ref]},task.object),
      'unbound task object');
  }
  for (const task of raw.next_tasks) {
    const top = raw.next_actions[0];
    const option = ctx.options.find(c=>c.target_id===top?.target_id && c.type===top.type);
    check(task.via_action_id===top?.id && ctx.payload.branches.some(b=>b.key===task.id &&
      b.via===option?.key && b.type===task.task_type && b.transition===task.transition),
      'unbound task branch');
  }
  // Reuse native candidate, task-reference and evidence validation. Never
  // accept a stale target or a cached rank as a new first-stage prediction.
  const checked = packPrediction(ctx,ctx.memory,raw);
  check(['next_actions','next_tasks','user_intents','prediction_status'].every(k=>
    isDeepStrictEqual(checked[k],raw[k])), 'model result does not match the prefix');
}

function validate(rows,options) {
  check(Array.isArray(rows) && rows.length, 'empty dataset');
  const users = new Map(), receipts = new Set();
  let tests = 0;
  for (const [index,row] of rows.entries()) {
    try {
      const {source,phase,frames,next,audit,raw,model} = row;
      check(['natural','scripted'].includes(source) && source === rows[0].source, 'invalid or mixed source');
      check(source==='scripted' || (row.deidentified===true && !frames.some(f=>f.action?.match==='scripted')),
        'natural data requires de-identification and unscripted observations');
      check(phase==='learn' || phase==='test', 'invalid phase');
      const ctx = prepare(frames), {last,prefix} = ctx;
      const user = last.context.user_ref, session = last.session;
      check(text(user) && text(session) && (row.user == null || row.user===user), 'missing or mixed user');
      check(prefix.length === frames.length && prefix.every((f,i)=>f===frames[i]) &&
        ctx.foregroundState, 'expected an ordered application prefix');
      const after=suffix(next),end=after.at(-1);
      check(after.length>0,'missing outcome observation');
      let previous = -Infinity;
      for (const frame of [...frames,...after]) {
        const t = time(frame.event_at);
        check(frame.schema_version===1 && frame.context.user_ref===user && frame.session===session &&
          frame.context.personalization!==false && text(app(frame)) &&
          (!frame.current_view || frame.current_view.app_id===app(frame)) &&
          Number.isSafeInteger(frame.seq) && Number.isSafeInteger(frame.revision) && frame.revision>=0 &&
          previous < t && t <= time(frame.available_at), 'invalid frame or timestamp');
        previous = t;
      }
      // A single archived desktop receipt is censored. For an indirect
      // switch require every intervening frame up to the first different app.
      const open=openingClock();
      open(visit(last));
      check(app(after[0])!==app(last),'no switch observation');
      for(const [i,f] of after.entries()){
        check(f.seq===last.seq+i+1 && time(f.available_at)<=time(end.available_at),'invalid outcome sequence');
        const start=open(visit(f));
        if(start)check(start.from===app(last)&&i===after.length-1,'not the first different app in session');
      }
      check(audit.verified===true && audit.execution_status==='succeeded' && text(audit.receipt_id) &&
        time(end.available_at) <= time(audit.verified_at), 'unverified outcome');
      check(!receipts.has(audit.receipt_id), 'duplicate receipt');
      receipts.add(audit.receipt_id);
      const state = users.get(user) ?? {sessions:new Set(),end:-Infinity};
      check(!state.sessions.has(session) && time(frames[0].event_at)>state.end, 'duplicate or overlapping session');
      check(!state.testing || phase==='test', 'learning after test');
      state.testing = phase==='test';
      if (state.testing) tests++;
      state.sessions.add(session);
      state.end = time(audit.verified_at);
      users.set(user,state);
      checkPacket(raw,ctx,model);
      assessArrival(row,options);
    } catch (error) {
      // Never include the input line, raw model text or any identifiers.
      const reason = error.constructor === Error ? error.message : 'invalid observation';
      throw Error('record '+(index+1)+': '+reason);
    }
  }
  check(tests>0,'no test observations');
  return rows;
}

export function loadOnline(path) {
  check(text(path) && !/^(?:[a-z]+:\/{2}|[\\/]{2})/i.test(path) &&
    !/^[\\/]{2}/.test(resolve(path)) && /\.jsonl$/i.test(path) && lstatSync(path).isFile(),
    'expected a local JSONL file');
  const lines = readFileSync(path,'utf8').replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
  return validate(lines.map((line,i)=>{
    try { return JSON.parse(line); }
    catch { throw Error('invalid JSON at line '+(i+1)); }
  }));
}

function distribution(samples) {
  const values = samples.filter(Number.isFinite).sort((a,b)=>a-b);
  const percentile = p=>values[Math.ceil(values.length*p)-1] ?? null;
  return {n:values.length,p50:percentile(.5),p95:percentile(.95)};
}

const visit = f => ({app:app(f),s:f.session,t:time(f.event_at),
  available_at:f.available_at,user_ref:f.context.user_ref});

const groups = ['new_path','new_page','new_trace','seen_trace','unknown'];
const methods = ['prior','page','exact','nearest','semantic','adaptive'];
const counts = () => ({n:0,top1:Object.fromEntries(methods.map(m=>[m,0])),net_vs_nearest:0});

function pathKey(ctx) {
  const {last,v,taskContext} = ctx;
  if (last.context.explicit_action || !text(v?.app_build) || !text(taskContext?.from_app_id)) return null;
  return JSON.stringify([last.context.user_ref,v.app_build,taskContext.from_app_id,app(last)]);
}

function novelty(ctx,paths,simple) {
  const path=pathKey(ctx);
  if (!path) return 'unknown';
  if (!paths.has(path)) return 'new_path';
  if (!paths.get(path) || !text(ctx.v.page)) return 'unknown';
  if (!simple.page.matched) return 'new_page';
  return simple.exact.matched ? 'seen_trace' : 'new_trace';
}

// Both page votes and semantic votes belong to the verified switch event.
// Keep an opportunity only while that event is in the common history window.
function expire(state,start) {
  const {history,learned} = state;
  const cutoff = start - 30*86400000;
  let first = Math.max(0,history.length-4096);
  while (first<history.length && history[first].t<cutoff) first++;
  if (!first) return;
  history.splice(0,first);
  while (learned.length && learned[0].t < (history[0]?.t ?? Infinity)) learned.shift();
  state.index = null;
}

function controls(state) {
  if (!state.index) {
    state.index=baselineIndex();
    state.paths=new Map();
    for (const {frames,raw,y,path} of state.learned) {
      state.index.observe(frames,raw,y);
      if (path) state.paths.set(path,state.paths.get(path) || !!text(frames.at(-1).current_view?.page));
    }
  }
  return state.index;
}

export async function replayOnline(rows,options={}) {
  validate(rows,options);
  const users = new Map(), arrivals = [], modes = {};
  const noTarget={learn:0,test:0};
  const byNovelty = Object.fromEntries(groups.map(group=>[group,counts()]));
  for (const row of rows) {
    const {frames,next,audit,phase,model} = row;
    const last = frames.at(-1), user = last.context.user_ref;
    if (!users.has(user)) users.set(user,{history:[],learned:[]});
    const state = users.get(user);
    expire(state,time(frames[0].event_at));
    const {history} = state;
    const after=suffix(next),end=after.at(-1);
    if(!isApp(app(end))||app(end)===app(last)){
      noTarget[phase]++;
      if(phase==='learn')history.push(...frames.map(visit),...after.map(visit));
      continue;
    }
    const opts = {foregroundHistory:history};
    const arrival = assessArrival(row,options);
    const raw = arrival.status==='ready' ? row.raw : null;
    const ctx = prepare(frames,[],opts);
    const pool = ctx.foregroundState.pool.map(c=>c.app_id);
    const run = raw ? await predict(frames,[],async()=>({output:raw,model}),opts) : null;
    if (phase==='learn') {
      state.learned.push({frames:applicationFrames(frames),raw,y:app(end),path:pathKey(ctx),t:time(end.event_at)});
      const proof = {...audit,predicted_at:row.predicted_at ?? audit.predicted_at};
      const learned = learnForegroundTransition(frames,next,proof,{prediction:run});
      history.push(...frames.map(visit),...after.slice(0,-1).map(visit),learned ?? visit(end));
      continue;
    }
    // Test outcomes never update either index. A missing or expired second
    // stage leaves the local first stage in place for this same opportunity.
    arrivals.push(arrival);
    const simple = controls(state).rank(applicationFrames(frames),raw,pool);
    const base = ctx.foreground.destinations.map(d=>d.app_id);
    const timely = run && canUseForeground(run.output,last,{
      enabled:true, nowMs:arrival.latency_ms, deadlineMs:arrival.latency_ms+arrival.lead_ms
    });
    const adaptive = timely ? run.output.foreground_forecast.destinations.map(d=>d.app_id) : base;
    const predictions = {prior:{ids:base},...simple,
      adaptive:{ids:adaptive,matched:timely && run.fusion?.reason==='applied'}};
    const y = app(end);
    const group = byNovelty[novelty(ctx,state.paths,simple)];
    group.n++;
    group.net_vs_nearest += Number(adaptive[0]===y)-Number(simple.nearest.ids[0]===y);
    for (const [name,{ids,matched}] of Object.entries(predictions)) {
      const m = modes[name] ??= {top1:0,top3:0,matched:0,changed:0,gain:0,loss:0};
      if (ids[0]===y) { m.top1++; group.top1[name]++; }
      if (ids.slice(0,3).includes(y)) m.top3++;
      if (matched) m.matched++;
      if (ids[0]!==base[0]) {
        m.changed++;
        if (ids[0]===y) m.gain++;
        if (base[0]===y) m.loss++;
      }
    }
  }
  const timing = {ready:0,late:0,stale:0,missing:0};
  for (const r of arrivals) timing[r.status]++;
  timing.latency_ms = distribution(arrivals.map(r=>r.latency_ms));
  timing.lead_ms = distribution(arrivals.filter(r=>r.status==='ready').map(r=>r.lead_ms));
  const learn=rows.length-arrivals.length-noTarget.learn-noTarget.test;
  return {source:rows[0].source,target:'next_different_app',users:users.size,learn,n:arrivals.length,
    noTarget,timing,modes,byNovelty};
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await replayOnline(loadOnline(process.argv[2])),null,2)); }
  catch (error) { console.error(error.code ?? error.message); process.exitCode=1; }
}
