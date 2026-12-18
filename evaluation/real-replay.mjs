// Retrospective, local-only, de-identified evaluation. Synthetic replay
// clocks and observation keys are never written to online memory.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepare,predict,assembleBase,learnForegroundTransition} from '../demo/engine.mjs';
import {applicationIndices,partition} from './real-sequence.mjs';
import {baselineIndex} from './unseen-baselines.mjs';
import {genericView} from './real-controls.mjs';
import {cacheKey,collect,loadReplies} from './real-model.mjs';
import {engineHash} from './unseen.mjs';

const iso=t=>new Date(t).toISOString();
const rank=f=>f.destinations.map(c=>c.app_id);
const percent=(n,total)=>total?+(100*n/total).toFixed(2):null;
const count=(rows,predicate)=>rows.filter(predicate).length;
const correct=(row,method)=>row.picks[method][0]===row.y;
const observation=(user,session,v)=>({app:v.app,t:v.t,s:session,user_ref:user,available_at:iso(v.t)});
function frame(user,session,v,i,current=false){
  const ui=current?v.ui:null;
  return {schema_version:1,session,seq:i+1,revision:0,kind:'state_change',action:null,
    event_at:iso(v.t),available_at:iso(ui?.at??v.t),system_actions:['back','switch_app'],
    context:{user_ref:user,foreground_app_id:v.app},
    current_view:ui?.labels.length?genericView(ui.labels,v.app):null};
}

export {partition};

function pathRank(past,pool){
  const votes=new Map();
  for(const app of past)votes.set(app,(votes.get(app)??0)+1);
  return pool.toSorted((a,b)=>(votes.get(b)??0)-(votes.get(a)??0)).slice(0,3);
}

function remember(index,observed){
  const {pair,to,frames,raw,signature,app}=observed;
  if(!index.paths.has(pair))index.paths.set(pair,[]);
  index.paths.get(pair).push(to);
  if(signature){
    index.apps.add(app);
    index.signatures.add(signature);
    index.onPath.add(JSON.stringify([pair,signature]));
    if(!index.controlSessions.has(pair))index.controlSessions.set(pair,new Set());
    index.controlSessions.get(pair).add(frames[0].session);
    index.matcher.observe(frames,raw,to);
  }
}

export async function replayPerson({blocks,user},outputs,{rolling=false,timed=false,fromStart=false,source}={}){
  const history=[],rows=[],seenTest=new Set();
  const previous=[];
  const index={matcher:baselineIndex(),paths:new Map(),apps:new Set(),signatures:new Set(),
    onPath:new Set(),controlSessions:new Map()};
  const cut=fromStart?0:partition(blocks).cut;
  for(const [k,visits] of blocks.flatMap(b=>b.sessions).entries()){
    const session=user+'-'+k,learning=k<cut;
    const completed=visits.map(v=>observation(user,session,v)),toRemember=[];
    const options={foregroundHistory:history};
    const indices=applicationIndices(visits);
    for(let i=0;i<indices.length-1;i++){
      const j=indices[i],v=visits[j],from=visits[indices[i-1]]?.app,app=v.app;
      const frames=source?source.prefix(user,session,visits,j,previous):
        visits.slice(Math.max(0,j-31),j+1).map((item,i)=>
        frame(user,session,item,i,item===v));
      const ctx=prepare(frames,[],options),base=ctx.foreground;
      const pool=ctx.foregroundState.pool.map(c=>c.app_id);
      assert.ok(!pool.includes('home')&&!pool.includes(app));
      const labels=v.ui?.labels;
      const signature=!from||!v.ui?null:source?source.signature(v):
        labels.length?JSON.stringify([app,labels]):null;
      const result=signature?outputs.get(source?source.key(frames,v):cacheKey(labels)):null;
      if(signature&&!result)throw Error('Missing frozen model response');
      const reply=result?.rejected?null:result;
      const ready=reply && v.ui.at+reply.ms<v.last;
      const permit=reply && (!timed||ready);
      const raw=permit?assembleBase(ctx,reply.proposal):null;
      const run=raw?await predict(frames,[],async()=>({output:raw,model:reply.model}),options):null;
      const adaptive=run?.output.foreground_forecast??base;
      assert.deepEqual({...adaptive,destinations:base.destinations},base);
      if(run?.fusion?.reason!=='applied')assert.deepEqual(adaptive,base);
      const pair=JSON.stringify([from,app]);
      const past=index.paths.get(pair)??[];
      const local=frames.filter(f=>f.context.foreground_app_id!=='home').slice(-2);
      const simple=signature?index.matcher.rank(local,raw,pool):null;
      const closest=signature?index.matcher.rankClosest(local,pool):null;
      const predictions={prior:rank(base),adaptive:rank(adaptive),
        closest:closest?.ids.slice(0,3)??rank(base),
        path:pathRank(past,pool),back:from?[from]:[]};
      for(const m of ['exact','nearest','semantic'])predictions[m]=simple?.[m].ids.slice(0,3)??predictions.prior;
      const slice=!from?'first':!v.ui?'no_view':!signature?'opaque':
        !past.length?'new_path':!index.signatures.has(signature)?'new_controls':'known_controls';
      const firstTest=signature&&!seenTest.has(signature);
      if(!learning&&signature)seenTest.add(signature);
      // Read the target only after every method has made its prediction.
      const nextIndex=indices[i+1],y=visits[nextIndex].app;
      const viaHome=visits.slice(j+1,nextIndex).some(v=>v.app==='home');
      if(!learning)rows.push({user,slice,y,app,viaHome,picks:predictions,firstTest,hasPath:!!past.length,
        realClock:v.real,hasText:!!v.ui?.text?.length,latency:reply?.ms,
        hasStage:!!run?.fusion?.binding,matched:run?.fusion?.matched,comparison:run?.fusion?.comparison,
        taskType:raw?.current_task?.task_type,intentType:raw?.user_intents[0]?.intent_type,
        hasUI:!!signature,knownApp:index.apps.has(app),supported:!!simple?.nearest.matched,
        priorSessions:index.controlSessions.get(pair)?.size??0,
        taskNamed:!!raw?.current_task && raw.current_task.task_type!=='other',
        repeated:index.onPath.has(JSON.stringify([pair,signature])),knownSemantic:!!simple?.semantic.matched,
        applied:run?.fusion?.reason==='applied',reason:run?.fusion?.reason??(result?.rejected?'rejected':'no_model'),
        ready:!!ready,possible:!!reply&&v.ui.at+reply.ms<visits[j+1].t,inPool:pool.includes(y),
        resolved:run?.fusion?.source==='model'&&!!run.fusion.intent_usable});
      if((learning||rolling)&&from){
        if(run){
          // Offline upper bound: instantaneous semantic reconstruction.
          // Timed replay uses the measured successful call duration instead.
          const next=visits.slice(j+1,nextIndex+1).map((item,k)=>frame(user,session,item,frames.length+k));
          const audit={receipt_id:'replay-'+session+'-'+j,verified:true,
            predicted_at:iso(v.ui.at+(timed?reply.ms:0)),verified_at:next.at(-1).available_at};
          const entry=learnForegroundTransition(frames,next,audit,{prediction:run});
          if(entry)completed[nextIndex]=entry;
        }
        toRemember.push({pair,to:y,frames:local,raw,signature,app});
      }
    }
    if(learning||rolling){
      if(source)previous.push(source.completed(visits));
      for(const item of toRemember)remember(index,item);
      history.push(...indices.map(i=>completed[i]));
      assert.ok(history.length<=4096,'Segment long logs before evaluation');
      assert.ok(!history.length||history.at(-1).t-history[0].t<30*86400000,'History exceeds 30 days');
    }
  }
  return rows;
}

const methods=['prior','back','path','exact','nearest','closest','semantic','adaptive'];
function summary(rows){
  const top1=Object.fromEntries(methods.map(m=>[m,count(rows,r=>correct(r,m))]));
  const gain=count(rows,r=>correct(r,'adaptive')&&!correct(r,'nearest'));
  const loss=count(rows,r=>!correct(r,'adaptive')&&correct(r,'nearest'));
  return {n:rows.length,users:new Set(rows.map(r=>r.user)).size,top1,
    nearestTop3:count(rows,r=>r.picks.nearest.includes(r.y)),
    adaptiveTop3:count(rows,r=>r.picks.adaptive.includes(r.y)),
    gain,loss,pp:percent(gain-loss,rows.length),applied:count(rows,r=>r.applied),
    changed:count(rows,r=>r.picks.adaptive[0]!==r.picks.prior[0])};
}
async function analyze(people,outputs,options){
  const rows=[];
  for(const p of people)rows.push(...await replayPerson(p,outputs,options));
  const apps=rows.filter(r=>r.slice!=='first');
  const visible=apps.filter(r=>r.hasUI);
  const novel=visible.filter(r=>r.slice==='new_controls'&&r.knownApp);
  return {all:summary(rows),withSource:summary(apps),visible:summary(visible),novel:summary(novel),
    direct:summary(rows.filter(r=>!r.viaHome)),viaHome:summary(rows.filter(r=>r.viaHome)),
    firstPerNovel:summary(novel.filter(r=>r.firstTest)),novelWithNeighbors:summary(novel.filter(r=>r.supported)),
    newPath:summary(visible.filter(r=>!r.hasPath)),
    newOnPath:summary(visible.filter(r=>r.hasPath&&!r.repeated)),
    known:summary(visible.filter(r=>r.repeated)),
    counters:{unseenCandidate:count(rows,r=>!r.inPool),
      withTree:count(apps,r=>r.slice!=='no_view'),resolved:count(visible,r=>r.resolved),
      namedTasks:count(visible,r=>r.taskNamed),sixSessions:count(visible,r=>r.priorSessions>=6),
      novelResolved:count(novel,r=>r.resolved),novelSixSessions:count(novel,r=>r.priorSessions>=6),
      sameTriple:count(visible,r=>r.knownSemantic),conservative:count(visible,r=>r.ready),
      optimistic:count(visible,r=>r.possible)},
    reasons:Object.fromEntries(Object.entries(Object.groupBy(visible,r=>r.reason)).map(([k,v])=>[k,v.length])),
    byUser:people.map(p=>summary(visible.filter(r=>r.user===p.user)))};
}

// These are screen-based sensitivity runs. The paired first-sample benchmark
// is dependency.mjs. Pre-change reports with desktop destinations stay frozen.
export function heldout(people){
  const sessions=people.flatMap(({blocks})=>blocks.flatMap(b=>b.sessions).slice(partition(blocks).cut));
  const visits=sessions.map(s=>applicationIndices(s).length);
  const noTarget=visits.filter(Boolean).length;
  return {noTarget,desktopOnly:sessions.length-noTarget,scored:visits.reduce((a,b)=>a+b,0)-noTarget};
}

export function checkReplay(result,reference){
  const primary=result.primary??result;
  const {direct,viaHome}=primary.destination??primary;
  assert.equal(primary.all.n,result.heldout.scored);
  assert.equal(primary.all.n,direct.n+viaHome.n);
  for(const [method,n] of Object.entries(primary.all.top1))
    assert.equal(n,direct.top1[method]+viaHome.top1[method]);
  if(reference){
    const saved=JSON.parse(readFileSync(reference,'utf8').replace(/^\uFEFF/,''));
    assert.equal(saved.source,result.source,'Reference uses a different replay protocol');
    assert.deepEqual(result,saved);
  }
}

export async function realReport(root){
  const outputs=loadReplies();
  const people=collect(root);
  const pool=people.flatMap(p=>p.blocks.flatMap(b=>b.sessions.flatMap(s=>applicationIndices(s).slice(1,-1).map(i=>s[i]))));
  const labeled=pool.filter(v=>v.ui?.labels.length);
  const primary=await analyze(people,outputs,{});
  const compact=async (data,opts)=>{
    const {all,withSource,visible,novel,newOnPath,firstPerNovel}=await analyze(data,outputs,opts);
    return {all,withSource,visible,novel,newOnPath,firstPerNovel};
  };
  const change=await analyze(collect(root,{change:true}),outputs,{});
  return {source:'next_different_app_offline_generic_controls',engine:engineHash(),heldout:heldout(people),
    users:people.length,blocks:people.reduce((n,p)=>n+p.blocks.length,0),
    input:{n:pool.length,withTree:count(pool,v=>v.ui),withControls:labeled.length,
      templates:new Set(labeled.map(v=>cacheKey(v.ui.labels))).size},
    primary,change:{visible:change.visible,novel:change.novel,reasons:change.reasons},
    timed:await compact(people,{timed:true}),rolling:await compact(people,{rolling:true}),
    sequential:await compact(people,{rolling:true,fromStart:true}),
    strict:await compact(collect(root,{bridgeMs:0}),{})};
}

if(import.meta.main){
  const root=process.argv[2];
  if(!root)throw Error('Expected a local root');
  const report=await realReport(root);
  if(process.argv[3]==='--check')checkReplay(report,process.argv[4]);
  else console.log(JSON.stringify(report,null,2));
}
