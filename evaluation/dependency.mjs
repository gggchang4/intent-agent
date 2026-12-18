import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {prepare,predict,learnForegroundTransition} from '../demo/engine.mjs';
import {isApp} from '../demo/app-visits.mjs';
import {withChoices} from '../demo/destination.mjs';
import {model} from '../demo/model.mjs';
import {traces,request} from './dependency-traces.mjs';
import {loadAnswers,fingerprint} from './dependency-capture.mjs';
import {train,score,describe} from './dependency-experiment.mjs';
import {frozenDemo,frozenManifest} from './frozen-apps.mjs';

const url=f=>new URL(f,import.meta.url);
const weights=url('../demo/dependency-policy.json');
const report=url('./application-results.json');
const iso=t=>new Date(t).toISOString();
const ids=pool=>pool.map(c=>c.app_id);
const scopes=['personal','directory','prefix'];
const options=(row,scope)=>scope==='prefix'?{prefixOnly:true}:
  {installedApps:row.installedApps,...(scope==='personal'&&{foregroundHistory:row.rawHistory})};

function materialize(row,scope,cache,screen=false){
  const frames=screen?row.frames:row.firstFrames;
  const ctx=prepare(frames,[],options(row,scope));
  const pool=ctx.foregroundState.pool;
  const p=request(row,screen,scope==='prefix');
  assert.deepEqual(ids(pool).sort(),p.app_choices.map(a=>a.id).sort());
  assert.equal(ctx.taskContext?.from_app_id??null,row.from);
  const key=fingerprint(p);
  const result=pool.length<2?{answer:{order:[],reason:'no_alternative'},ms:0}:cache.get(key);
  if(!result||pool.length>=2&&result.model!==model)throw Error('Missing frozen application reply');
  const {user,session,learn,from,app,n,viaHome,y}=row;
  return {user,session,learn,from,app,n,viaHome,y,pool,d:result.answer,ms:result.ms,
    until:row.until+(screen?0:row.t-row.firstT),key};
}

export function calibrate(data,cache){
  const result={};
  for(const scope of scopes){
    const rows=data.filter(r=>r.learn&&r.y).map(r=>materialize(r,scope,cache));
    result[scope]={joint:train(rows),roles:train(rows,'roles')};
  }
  return result;
}

// Strictly the legacy untruncated ranking. V7 had no semantic receipts
// on the first foreground poll (no focused screen) or direct control events.
export function legacy(row,frames,engine,pool){
  const state=engine.foregroundState(frames,row.rawHistory,null,row.installedApps);
  const old=ids(state.pool).filter(id=>isApp(id)&&id!==row.app);
  assert.deepEqual(old.toSorted(),ids(pool).sort());
  return old;
}

// The engine's internal clocks are monotonic across recordings. Restore the
// original wall clock and deterministic choice order only at the model boundary.
function cachedCall(row,screen,scope,cache,key){
  return async payload=>{
    if(!payload.app_choices)return {model:'local',proposal:{task:null,intent:null,actions:[]}};
    const input=screen?row.input:row.firstInput;
    const external=prepare(input,[],scope==='prefix'?{prefixOnly:true}:{installedApps:row.installedApps});
    const sent=withChoices(external,row.profiles);
    const normalize=p=>({...p,trajectory:p.trajectory.map(({time,...step})=>step),
      app_choices:p.app_choices.toSorted((a,b)=>a.id.localeCompare(b.id))});
    assert.deepEqual(normalize(payload),normalize(sent));
    assert.equal(fingerprint(sent),key);
    const reply=cache.get(key);
    if(reply.answer.reason==='failed')throw new DOMException('Capture failed','TimeoutError');
    // Cache contains typed slots and an already validated decision only.
    return {model:reply.model,proposal:{...reply.proposal,
      destination:reply.answer.reason==='valid'?reply.answer:null}};
  };
}

async function replay(data,cache,engine,policies,screen){
  const scored=[],receipts=new Map();
  for(const row of data){
    if(!row.y)continue;
    const frames=screen?row.frames:row.firstFrames;
    const raw=materialize(row,'personal',cache,screen);
    const opts=options(row,'personal');
    opts.foregroundHistory=row.rawHistory.map(f=>receipts.get(f.s+'@'+f.t)??f);
    const run=await predict(frames,[],cachedCall(row,screen,'personal',cache,raw.key),
      {...opts,appProfiles:row.profiles,semanticFusion:'dependency'});
    if(row.learn){
      if(screen&&run.fusion?.binding&&raw.ms<raw.until){
        const observed=row.suffix.map(({app,t},i)=>({
          schema_version:1,session:row.session,seq:frames.at(-1).seq+i+1,revision:0,
          context:{user_ref:row.user,foreground_app_id:app},event_at:iso(t),available_at:iso(t),
          kind:'state_change',action:null,system_actions:[],current_view:null
        }));
        const audit={verified:true,receipt_id:row.session+'@'+row.firstT,
          predicted_at:iso(row.t+raw.ms),verified_at:iso(row.nextT)};
        const receipt=learnForegroundTransition(frames,observed,audit,{prediction:run});
        if(receipt)receipts.set(row.session+'@'+row.nextT,receipt);
      }
      continue;
    }
    raw.old=legacy(row,frames,engine,raw.pool);
    const result=score(raw,policies[run.dependency.profile??'personal']);
    const actual=ids(run.output.foreground_forecast?.destinations??[]);
    const adaptive=run.fusion?.reason==='applied';
    if(!adaptive){
      assert.deepEqual(result.picks.full.slice(0,3),actual);
      if(raw.d.reason==='valid')assert.equal(run.dependency.reason,result.reason);
    }
    result.picks.full=actual;
    result.reason=adaptive?'adaptive':result.reason;
    // Last poll is a proxy for time to leave, not proof of an unchanged view.
    result.picks.timed=raw.ms<raw.until?actual:result.picks.stats;
    scored.push(result);
  }
  return {receipts:receipts.size,...describe(scored)};
}

export async function evaluate(root,archive,{fitOnly=false}={}){
  const data=traces(root),cache=loadAnswers();
  const policies=calibrate(data,cache);
  const policy=Object.fromEntries(scopes.map(scope=>[scope,policies[scope].joint.weights]));
  if(fitOnly){
    writeFileSync(weights,JSON.stringify(policy,null,2)+'\n');
    return policies;
  }
  assert.deepEqual(policy,JSON.parse(readFileSync(weights)),'Run --train before evaluating');
  const old=await frozenDemo(archive,'foreground.mjs');
  const counts=learn=>{
    const rows=data.filter(r=>r.learn===learn);
    return {visits:rows.length,unscorable:rows.filter(r=>!r.y).length,
      withTree:rows.filter(r=>r.y&&r.hasUI).length,treeAtEntry:rows.filter(r=>r.y&&r.firstFrames.at(-1).current_view).length};
  };
  return {source:'natural',model,frozenManifest,policies,learning:counts(true),heldOut:counts(false),
    first:await replay(data,cache,old,policies,false),screen:await replay(data,cache,old,policies,true)};
}

if(import.meta.main){
  const [root,archive,action]=process.argv.slice(2);
  if(!root||!archive)throw Error('Expected recording root and frozen project root');
  const result=await evaluate(root,archive,{fitOnly:action==='--train'});
  if(action==='--freeze')writeFileSync(report,JSON.stringify(result,null,2)+'\n');
  if(action==='--check')assert.deepEqual(result,JSON.parse(readFileSync(report)));
  console.log(JSON.stringify(result.first?.all??result,null,2));
}
