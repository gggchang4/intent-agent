// Offline paired replay. Only --capture in llm-final-data.mjs can contact a model.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {traces} from './application-traces.mjs';
import {summarize} from './llm-final-metrics.mjs';
import {predict,prepare} from '../demo/engine.mjs';
import {model,systemPrompt} from '../demo/model.mjs';
import {toAgent2} from '../demo/agent2.mjs';
import {signature} from './capability-default.mjs';
import {cacheFile,stored,baselineCommit,frozenEngine,v8entry,settings,inputs,learningCase,mask,
  fingerprint,clocked,digest} from './llm-final-data.mjs';

const resultFile=new URL('llm-final-results.json',import.meta.url);
const iso=t=>new Date(t).toISOString();
const ids=items=>items.map(x=>x.app_id);
const apps=p=>ids(p?.foreground_forecast?.destinations??[]);
const semantic=p=>[p?.current_task?.task_type??null,p?.current_task?.stage??null,p?.user_intents?.[0]?.intent_type??null];
const count=(rows,f)=>rows.filter(f).length;

function cacheCall(row,screen,arm,cache){
  let calls=0,reply;
  return {
    async call(payload){
      calls++;
      const p=clocked(payload,inputs(row,screen),screen?row.input:row.firstInput);
      const sent=arm==='masked'?mask(p):p;
      const old=arm==='v8';
      assert.equal(!sent.app_choices,old);
      if(!old)assert.equal(sent.destination_mode,'llm_final');
      reply=(old&&v8entry.get(signature(sent)))||cache.get(fingerprint(sent));
      if(!reply)throw Error('Missing matching frozen reply');
      if(reply.error)throw new DOMException('Failed request',reply.error);
      return structuredClone(reply);
    },
    verified(){
      assert.ok(calls===1&&reply&&reply.model===model,'Missing or unmatched model request');
      return reply;
    }
  };
}

function observe(row,run,ms,engine,receipts){
  if(!run?.fusion?.binding||!(ms<row.until))return;
  const observed=row.suffix.map(({app,t},i)=>({schema_version:1,session:row.session,
    seq:row.frames.at(-1).seq+i+1,revision:0,context:{user_ref:row.user,foreground_app_id:app},
    event_at:iso(t),available_at:iso(t),kind:'state_change',action:null,system_actions:[],current_view:null}));
  const audit={verified:true,receipt_id:row.session+'@'+row.firstT,
    predicted_at:iso(row.t+ms),verified_at:iso(row.nextT)};
  const record=engine.learnForegroundTransition(row.frames,observed,audit,{prediction:run});
  if(record)receipts.set(row.session+'@'+row.nextT,record);
}

async function baseline(row,screen,opts,engine,cache){
  const request=cacheCall(row,screen,'v8',cache);
  let run;
  try{run=await engine.predict(inputs(row,screen),[],request.call,opts);}
  catch(error){
    if(!request.verified().error&&!/字段不完整|候选集合外/.test(error.message))throw error;
  }
  return {run,reply:request.verified()};
}

async function compare(row,screen,opts,engine,cache,old,arm){
  const frames=inputs(row,screen);
  const original=engine.prepare(frames,[],opts),state=original.foregroundState;
  const {pool,forecast}=state;
  const check=prepare(frames,[],opts);
  assert.deepEqual(check.foregroundState.pool,pool);
  assert.deepEqual(check.foreground,forecast);
  const request=cacheCall(row,screen,arm,cache);
  const result=await predict(frames,[],request.call,{...opts,semanticFusion:'llm_final'});
  const reply=request.verified(),{source,reason,prior}=result.ranking;
  const {output}=result;
  assert.deepEqual(prior,forecast.destinations);
  assert.deepEqual(output.foreground_forecast.outside,forecast.outside);
  assert.deepEqual(output.foreground_forecast.timing,forecast.timing);
  assert.equal(output.through_seq,frames.at(-1).seq);
  assert.equal(output.as_of,frames.at(-1).available_at);
  const stats=ids(prior),final=apps(output);
  assert.deepEqual(final,source==='model'?reply.proposal.destination.order:stats);
  assert.deepEqual(ids(toAgent2(output).semantic.app_forecast.destinations),final);
  const {from,user,session,y,viaHome,n}=row;
  return {user,session,from,y,viaHome,n,hasTree:!!original.v,stats,baseline:apps(old.run?.output),final,
    source,reason,v8ms:old.reply.latency_ms,ms:reply.latency_ms,v8tokens:old.reply.tokens,tokens:reply.tokens,
    baselineSemantic:semantic(old.run?.output),finalSemantic:semantic(output),
    remaining:row.until+(screen?0:row.t-row.firstT),v8Applied:old.run?.fusion?.reason==='applied',
    invalidSemantic:!!result.ranking.semantic_invalid,pool:pool.length};
}

// Descriptive paired intervals, resampling whole sessions within each
// recorded user. No inference about unseen people from three individuals.
function sessionInterval(rows){
  let seed=20261218;
  const groups=[...Map.groupBy(rows,r=>r.user).values()].map(person=>
    [...Map.groupBy(person,r=>r.session).values()].map(g=>[g.length,
      count(g,r=>r.final[0]===r.y)-count(g,r=>r.baseline[0]===r.y)]));
  const values=Array.from({length:5000},()=>{
    let n=0,net=0;
    for(const sessions of groups)for(let i=0;i<sessions.length;i++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0;
      const [size,delta]=sessions[Math.floor(sessions.length*seed/2**32)];
      n+=size;net+=delta;
    }
    return +(100*net/n).toFixed(2);
  }).sort((a,b)=>a-b);
  return [values[124],values[4874]];
}

function report(rows){
  const data=summarize(rows);
  const timed=summarize(rows.map(r=>({...r,baseline:r.v8ms<r.remaining?r.baseline:r.stats,
    final:r.ms<r.remaining?r.final:r.stats})));
  const changed=rows.filter(r=>r.stats[0]!==r.final[0]);
  const specific=i=>count(changed,r=>r.finalSemantic[i]&&r.finalSemantic[i]!=='other');
  const nonempty=rows.filter(r=>r.baseline.length&&r.source==='model');
  return {...data,pairedIntervalPP:sessionInterval(rows),bothRanked:summarize(nonempty).all,
    changesVsStats:{n:changed.length,specificTask:specific(0),specificIntent:specific(2),
      bothOther:count(changed,r=>r.finalSemantic[0]==='other'&&r.finalSemantic[2]==='other')},
    priorSizes:{min:Math.min(...rows.map(r=>r.pool)),max:Math.max(...rows.map(r=>r.pool))},
    baselineFusionApplied:count(rows,r=>r.v8Applied),invalidSemantic:count(rows,r=>r.invalidSemantic),
    beforeLastPoll:{baseline:count(rows,r=>r.v8ms<r.remaining),final:count(rows,r=>r.ms<r.remaining),
      estimates:timed.all}};
}

export async function replay(root,dir){
  const engine=await frozenEngine(dir),cache=stored();
  const rows=traces(root),receipts=new Map(),entry=[],view=[],masked=[];
  for(const row of rows){
    if(!row.y)continue;
    for(const screen of [false,true]){
      if(row.learn&&(!screen||!learningCase(row)))continue;
      const history=screen?row.rawHistory.map(f=>receipts.get(f.s+'@'+f.t)??f):row.rawHistory;
      const opts=settings(row,history);
      const old=await baseline(row,screen,opts,engine,cache);
      if(row.learn){
        observe(row,old.run,old.reply.latency_ms,engine,receipts);
        continue;
      }
      const pair=await compare(row,screen,opts,engine,cache,old,'full');
      (screen?view:entry).push(pair);
      if(!screen)masked.push(await compare(row,false,opts,engine,cache,old,'masked'));
    }
  }
  assert.equal(entry.length,394);
  assert.equal(view.length,394);
  const ablation=summarize(entry.map((r,i)=>({...r,baseline:masked[i].final})));
  const result={baselineCommit,model,defaultPromptHash:digest(systemPrompt()),promptHash:digest(systemPrompt('llm_final')),
    replyHash:digest(readFileSync(cacheFile)),
    entryReplyHash:digest(readFileSync(new URL('cache/capability/entry-default.jsonl',import.meta.url))),
    captured:cache.size,screenLearningReceipts:receipts.size,
    entry:report(entry),view:report(view),masked:report(masked),
    fullVsMasked:ablation.all.paired.finalVsBaseline};
  const hashes=JSON.parse(readFileSync(new URL('capability-manifest.json',import.meta.url))).files;
  assert.equal(result.entryReplyHash,hashes['cache/capability/entry-default.jsonl']);
  const frozen=JSON.parse(readFileSync(new URL('capability-app.json',import.meta.url))).natural;
  assert.equal(result.entry.all.methods.baseline.top1,frozen.all.adaptive.top1);
  assert.equal(result.entry.all.methods.baseline.top3,frozen.all.adaptive.top3);
  assert.equal(result.entry.all.methods.baseline.nr,frozen.all.adaptive.non_return_hits);
  return {result,entry,view,masked};
}

if(import.meta.main){
  const [root,dir,flag]=process.argv.slice(2);
  assert.ok(['--write','--check'].includes(flag));
  const {result}=await replay(root,dir);
  if(flag==='--write')writeFileSync(resultFile,JSON.stringify(result,null,2)+'\n');
  else assert.deepEqual(result,JSON.parse(readFileSync(resultFile)));
  console.log(result.entry.all);
}
