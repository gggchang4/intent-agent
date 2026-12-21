// Offline only: identical visible prefixes, catalogs, history and outcomes in
// every arm. Neither references nor the next app are accessible to predict().
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {predict} from '../demo/engine.mjs';
import {model,systemPrompt} from '../demo/model.mjs';
import {toAgent2} from '../demo/agent2.mjs';
import {bindSignals,expanded} from '../demo/semantic-options.mjs';
import {cohort,item,digest} from './capability-midpoint.mjs';
import {classify} from './capability-score.mjs';
import {inputs,settings,clocked} from './llm-final-data.mjs';
import {flags,arms,keyOf,captures,naturalRows} from './ablation-capture.mjs';
import {appMetrics} from './ablation-metrics.mjs';
import ref from './ablation-reference.json' with {type:'json'};
import original from './capability-finger-labels.json' with {type:'json'};
import sceneRef from './ablation-scenes.json' with {type:'json'};
import baseline from './llm-final-results.json' with {type:'json'};

const file=new URL('./ablation-results.json',import.meta.url);
const jsonHash=x=>digest(JSON.stringify(x));
const ids=arr=>arr.map(r=>r.app_id);
const count=(rows,f)=>rows.filter(f).length;
const pct=(n,d)=>d?+(100*n/d).toFixed(2):null;
const users=rows=>new Set(rows.map(r=>r.user)).size;

// All eight calls run through the actual engine, including its checks and fallback.
async function infer(cache,used,frames,options,observation,recorded){
  const result={};
  let prior,choices;
  for(const id of arms){
    const f=flags(id);
    const config={...options,semanticFusion:id==='111'?'grounded':'llm_final',
      ...(id!=='111'&&{semanticFeatures:f}),...(observation&&{observation:bindSignals(frames.at(-1),observation)})};
    let reply,key,calls=0;
    const run=await predict(frames,[],async(payload,features)=>{
      calls++;
      const request=recorded?clocked(payload,frames,recorded):payload;
      if(recorded){
        choices??=request.app_choices;
        assert.deepEqual(request.app_choices,choices);
      }
      key=keyOf(request,features);
      reply=cache.get(key);
      if(!reply||reply.error)throw new DOMException('Capture missing or failed',reply?.error??'Error');
      return structuredClone(reply);
    },config);
    assert.equal(calls,1);
    // A capture never attempted due to budget is missing, not a fallback.
    if(!reply&&recorded&&f.input){
      result[id]=null;
      continue;
    }
    assert.ok(reply&&reply.model===model,'Missing matching frozen reply for '+id);
    used.add(key);
    const {output,ranking}=run;
    const semantic=toAgent2(output).semantic;
    const apps=ids(output.foreground_forecast?.destinations??[]);
    prior??=ranking.prior;
    assert.deepEqual(prior,ranking.prior);
    if(recorded){
      assert.equal(output.as_of,frames.at(-1).available_at);
      assert.deepEqual(apps,ids(semantic.app_forecast.destinations));
      assert.deepEqual(apps,ranking.source==='model'?reply.proposal.destination.order:ids(prior));
    }
    result[id]={apps,source:ranking.source,reason:ranking.reason,invalid:!!ranking.semantic_invalid,
      ms:reply.latency_ms,tokens:reply.tokens,task:semantic.current_task?.type??null,
      intent:semantic.intent?.type??null,stage:semantic.current_task?.stage??semantic.recognition?.stage??null};
  }
  return {arms:result,stats:ids(prior),choices:choices?.map(a=>a.id)};
}

function byLabel(rows,name,id,verbose){
  const scored=rows.filter(r=>r[name]);
  const values=scored.map(r=>({expected:r[name],predicted:r.arms[id][name]}));
  const s=classify(values,'expected','predicted');
  const fixed=count(scored,r=>r.arms['000'][name]!==r[name]&&r.arms[id][name]===r[name]);
  const broken=count(scored,r=>r.arms['000'][name]===r[name]&&r.arms[id][name]!==r[name]);
  return {n:s.n,correct:s.correct,accuracy:pct(s.correct,s.n),macroF1:s.macro_f1,fixed,broken,
    ...(verbose&&{perClass:s.classes})};
}
function semanticReport(rows,{legacy=false}={}){
  const labeled=rows.filter(r=>r.intent),tasks=rows.filter(r=>r.task);
  const joint=tasks.filter(r=>r.stage);
  const legacyIds=new Set(Object.values(original).flat());
  const legacyRows=labeled.filter(r=>legacyIds.has(r.goalHash));
  const addedRows=labeled.filter(r=>!legacyIds.has(r.goalHash));
  function group(id,rows){
    const joint=rows.filter(r=>r.task&&r.stage);
    const hits=count(joint,r=>r.arms[id].task===r.task&&r.arms[id].stage===r.stage);
    const verbose=id==='000'||id==='111';
    return {n:rows.length,users:users(rows),task:byLabel(rows,'task',id,verbose),stage:byLabel(rows,'stage',id,false),
      scene:{n:joint.length,correct:hits,accuracy:pct(hits,joint.length)},
      ...(legacy&&{intent:byLabel(rows,'intent',id,verbose),originalIntent:byLabel(legacyRows,'intent',id,false),
        addedIntent:byLabel(addedRows,'intent',id,false),
        specificIntent:count(labeled,r=>r.arms[id].intent&&r.arms[id].intent!=='other')}),
      invalid:count(rows,r=>r.arms[id].invalid),taskEmpty:count(rows,r=>!r.arms[id].task),
      intentEmpty:count(rows,r=>!r.arms[id].intent),intentOther:count(rows,r=>r.arms[id].intent==='other')};
  }
  const groups=Object.fromEntries(arms.map(id=>{
    const subset=rows.filter(r=>r.arms[id]);
    const paired=subset.length===rows.length?{}:{matchedBase:group('000',subset),matchedOff:group('0'+id.slice(1),subset)};
    return [id,{...group(id,subset),...paired}];
  }));
  const effects={};
  for(const [i,name] of ['I','V','R'].entries()){
    const complete=arms.every(id=>groups[id].n===rows.length);
    if(!complete&&i===0)continue;
    const off=arms.filter(id=>id[i]==='0'&&(complete||id[0]==='0'));
    const contrast=fn=>+(off.reduce((sum,id)=>{
      const on=id.slice(0,i)+'1'+id.slice(i+1);
      return sum+fn(groups[on])-fn(groups[id]);
    },0)/off.length).toFixed(3);
    effects[name]={comparisons:off.length,taskF1:contrast(g=>g.task.macroF1),stageF1:contrast(g=>g.stage.macroF1),
      ...(legacy&&{intentF1:contrast(g=>g.intent.macroF1),originalIntentF1:contrast(g=>g.originalIntent.macroF1)})};
  }
  return {n:rows.length,users:users(rows),taskUsers:users(tasks),stageUsers:users(joint),
    intentUsers:users(labeled),groups,effects};
}
export async function fingerReplay(cache,used){
  const scored=[];
  for(const [label,hashes] of Object.entries(original))for(const h of hashes)assert.equal(ref.intents[h],label);
  for(const r of cohort('finger')){
    const {frames}=item('finger',r);
    const output=await infer(cache,used,frames,{},null,null);
    const [task,stage]=ref.scenes[digest([r.steps,r.rawActions])]??[];
    const goalHash=digest(r.goal),intent=ref.intents[goalHash];
    assert.ok((!task||expanded.tasks.has(task))&&(!intent||expanded.intents.has(intent)));
    scored.push({...output,user:r.user,task,stage,goalHash,intent});
  }
  return scored;
}

export async function replay(root){
  assert.equal(model,'deepseek-flash');
  const cache=captures(),used=new Set(),entry=[],view=[];
  const finger=await fingerReplay(cache,used);
  const rows=await naturalRows(root);
  const sensors=jsonHash(rows.map(x=>x.signals));
  assert.equal(sensors,'885281f8cbfdbad08ef237fd605e348261c09ff1c54ced68ebbb0734fa2dcd42');
  for(const [index,{row,signals}] of rows.entries()){
    const {user,session,from,y,n,viaHome}=row;
    for(const screen of [false,true]){
      const frames=inputs(row,screen),input=screen?row.input:row.firstInput;
      const predictions=await infer(cache,used,frames,settings(row),screen?signals.view:signals.entry,input);
      const hasTree=!!frames.at(-1).current_view;
      const [task,stage]=hasTree?sceneRef[index]??[]:[];
      if(task)assert.ok(expanded.tasks.has(task)&&(!stage||expanded.stages.has(stage)));
      const controls=Object.values(frames.at(-1).current_view?.targets??{});
      const onlyMessage=hasTree&&controls.length===1&&controls[0].label==='消息'&&
        !Object.values(frames.at(-1).current_view.entities).some(e=>e.type==='可见文字');
      const shell=[from,row.app,y].some(a=>row.profiles[a]?.name==='com.huawei.shell_assistant');
      (screen?view:entry).push({user,session,from,y,n,viaHome,hasTree,shell,task,stage,onlyMessage,...predictions});
    }
  }
  assert.equal(view.filter(r=>r.task).length,Object.keys(sceneRef).length);
  const tree=view.filter(r=>r.hasTree);
  const entryMetrics=appMetrics(entry),viewMetrics=appMetrics(view),treeMetrics=appMetrics(tree);
  for(const [stats,prior] of [[entryMetrics,baseline.entry],[viewMetrics,baseline.view]]){
    const ref=prior.all.methods.final,got=stats.arms['000'];
    assert.deepEqual([got.all.top1,got.all.top3,got.nonReturn.top1],[ref.top1,ref.top3,ref.nr]);
  }
  const message=view.filter(r=>r.onlyMessage);
  const diagnostics=all=>Object.fromEntries(arms.map(id=>{
    const rows=all.filter(r=>r.arms[id]);
    const third=rows.filter(r=>r.from&&r.y!==r.from);
    const correct=(group,key)=>count(group,r=>r.arms[key].apps[0]===r.y);
    const pair=group=>({n:group.length,base:correct(group,'000'),hit:correct(group,id)});
    const specific=type=>!!type&&type!=='other';
    const matched=key=>{
      const a=rows.map(r=>r.arms[key]);
      const ms=a.map(t=>t.ms).sort((x,y)=>x-y);
      return {bothOther:count(a,t=>t.task==='other'&&t.intent==='other'),emptyIntent:count(a,t=>!t.intent),
        msMedian:ms[Math.ceil(ms.length/2)-1]??null,tokenMean:a.length?
        +(a.reduce((sum,t)=>sum+(t.tokens?.input??0)+(t.tokens?.output??0),0)/a.length).toFixed(2):null};
    };
    return [id,{
      sessions:new Set(rows.map(r=>r.session)).size,matchedBase:matched('000'),
      invalid:count(rows,r=>r.arms[id].invalid),
      fallbackReasons:Object.fromEntries([...Map.groupBy(rows.filter(r=>r.arms[id].source==='fallback'),
        r=>r.arms[id].reason)].map(([reason,g])=>[reason,g.length])),
      third:{
        changed:count(third,r=>r.arms[id].apps[0]!==r.arms['000'].apps[0]),
        viaHome:pair(third.filter(r=>r.viaHome)),direct:pair(third.filter(r=>!r.viaHome)),
        withoutShellAssistant:pair(third.filter(r=>!r.shell)),
        outsideCatalog:count(third,r=>!r.choices.includes(r.y)),
        targetOutsidePriorTop3:pair(third.filter(r=>!r.stats.includes(r.y))),
        unseen:pair(third.filter(r=>r.n===0)),sparse:pair(third.filter(r=>r.n<=2)),
        correctedTask:pair(third.filter(r=>r.task&&r.arms['000'].task!==r.task&&r.arms[id].task===r.task)),
        newlySpecific:pair(third.filter(r=>!specific(r.arms['000'].task)&&specific(r.arms[id].task)))
      }
    }];
  }));
  const result={baseline:'1c25ed8a246314fd995bb9f6dca9a5f0548af29f',model,sensors,
    requests:used.size,replyDigest:jsonHash([...used].sort().map(k=>cache.get(k))),
    references:jsonHash([ref,sceneRef]),prompts:arms.map(id=>digest(systemPrompt('llm_final',flags(id)))),
    entry:entryMetrics,view:viewMetrics,tree:treeMetrics,additional:{entry:diagnostics(entry),tree:diagnostics(tree)},
    finger:semanticReport(finger,{legacy:true}),realScene:semanticReport(tree),
    messageOnly:Object.fromEntries(arms.map(id=>{
      const group=message.filter(r=>r.arms[id]);
      return [id,{n:group.length,send:count(group,r=>r.arms[id].intent==='send_message'),
        read:count(group,r=>r.arms[id].intent==='check_messages'),empty:count(group,r=>!r.arms[id].intent)}];
    }))};
  return {result,finger,entry,view};
}
if(import.meta.main){
  const [root,flag]=process.argv.slice(2);
  assert.ok(root&&['--write','--check'].includes(flag));
  const {result}=await replay(root);
  if(flag==='--write')writeFileSync(file,JSON.stringify(result,null,2)+'\n');
  else assert.deepEqual(result,JSON.parse(readFileSync(file)));
  console.log(flag,{requests:result.requests,entry:result.entry.effects['111-000'],tree:result.tree.effects['111-000']});
}
