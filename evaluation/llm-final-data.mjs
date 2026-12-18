// Use recorded clocks in model requests and monotone clocks in the replay engine.
import assert from 'node:assert/strict';
import {readFileSync,existsSync,appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {traces} from './application-traces.mjs';
import {savedDefault,signature} from './capability-default.mjs';
import {prepare,engineVersion} from '../demo/engine.mjs';
import {withPrior} from '../demo/llm-prior.mjs';
import {localProposal} from '../demo/refine.mjs';
import {model,systemPrompt,invoke} from '../demo/model.mjs';

export const baselineCommit='350e5ba1dc0ce63bb036ce53dc55f5429aff329e';
export const digest=value=>createHash('sha256').update(value).digest('hex');
export const fingerprint=p=>digest(JSON.stringify([engineVersion,model,systemPrompt(p.destination_mode),p]));
export const cacheFile=new URL('./cache/llm-final-v1.jsonl',import.meta.url);
export const v8entry=savedDefault();
export function stored(){
  const rows=existsSync(cacheFile)?readFileSync(cacheFile,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse):[];
  const cache=new Map(rows.map(r=>[r.key,r]));
  assert.equal(rows.length,cache.size);
  return cache;
}
export async function frozenEngine(dir){
  const bytes=readFileSync(join(dir,'freeze.json'));
  assert.equal(digest(bytes),'4b9fa96b77e446c4fdf82b3ef61a2eacc40670b53d69e8069a295eb106428ef1');
  const frozen=JSON.parse(bytes);
  for(const [name,expected] of Object.entries(frozen.sha)){
    if(/^(demo|replay)\//.test(name))assert.equal(digest(readFileSync(join(dir,name))),expected);
    if(['evaluation/application-traces.mjs','evaluation/real-sequence.mjs','evaluation/real-context.mjs'].includes(name))
      assert.equal(digest(readFileSync(new URL('../'+name,import.meta.url))),expected);
  }
  assert.equal(model,frozen.model);
  assert.equal(digest(systemPrompt()),frozen.prompt.find(([k])=>k==='default')[1]);
  return import(pathToFileURL(join(dir,'demo/engine.mjs')).href);
}
export const inputs=(row,screen)=>screen?row.frames:row.firstFrames;
export const settings=(row,foregroundHistory=row.rawHistory)=>({foregroundHistory,installedApps:row.installedApps,appProfiles:row.profiles});
export function clocked(payload,frames,input){
  const delta=Date.parse(input.at(-1).event_at)-Date.parse(frames.at(-1).event_at);
  if(!delta)return payload;
  return {...payload,trajectory:payload.trajectory.map(t=>({...t,time:new Date(Date.parse(t.time)+delta).toISOString()}))};
}
// Remove only the numerical V8 weight. History, order, labels and prompt remain identical.
export const mask=p=>({...p,app_choices:p.app_choices.map(({stats,...app})=>({...app,stats:[null,...stats.slice(1)]}))});
export function requests(row,screen){
  const frames=inputs(row,screen),input=screen?row.input:row.firstInput;
  const ctx=prepare(frames,[],settings(row));
  assert.ok(!ctx.request&&!localProposal(ctx));
  assert.ok(frames.every(f=>Date.parse(f.available_at)<=(screen?row.t:row.firstT)));
  assert.ok(row.rawHistory.every(f=>f.user_ref===row.user&&f.s!==row.session&&
    Date.parse(f.available_at)<Date.parse(frames[0].event_at)));
  const baseline=clocked(ctx.payload,frames,input);
  assert.deepEqual(baseline,prepare(input).payload);
  if(!screen)assert.ok(v8entry.has(signature(baseline))&&!ctx.v);
  if(row.learn)return [baseline];
  assert.ok(ctx.foreground.candidate_count>=2);
  const full=clocked(withPrior(ctx,row.profiles),frames,input);
  assert.deepEqual(full.app_choices.map(a=>a.id).sort(),ctx.foregroundState.pool.map(a=>a.app_id).sort());
  return screen?[baseline,full]:[baseline,full,mask(full)];
}
export function learningCase(row){return row.learn&&row.hasUI&&row.from!==null&&!!row.y;}

async function capture(root){
  assert.ok(process.env.DEEPSEEK_API_KEY&&model==='deepseek-flash');
  const cache=stored(),jobs=new Map();
  for(const row of traces(root)){
    if(!row.y||row.learn&&!learningCase(row))continue;
    for(const screen of row.learn?[true]:[false,true]){
      for(const p of requests(row,screen)){
        if(!p.app_choices&&v8entry.has(signature(p)))continue;
        const key=fingerprint(p);
        if(!cache.has(key))jobs.set(key,p);
      }
    }
  }
  // Interleave arms independently of both outcome and trajectory order.
  const queue=[...jobs].sort(([a],[b])=>a.localeCompare(b)).values();
  let done=0,errors=0;
  console.log({pending:jobs.size});
  async function worker(){
    for(const [key,p] of queue){
      const start=performance.now();
      let reply;
      try{reply=await invoke(p);}
      catch(e){
        if(/HTTP 4(?!29)|配置/.test(e.message)||++errors>20)throw Error('Model service unavailable');
        reply={model,error:e.name,latency_ms:Math.round(performance.now()-start)};
      }
      appendFileSync(cacheFile,JSON.stringify({key,...reply})+'\n');
      if(++done%150===0||done===1)console.log({done,errors});
    }
  }
  await Promise.all(Array.from({length:10},worker));
  console.log({done,errors});
}
if(import.meta.main){
  const [root,flag]=process.argv.slice(2);
  assert.ok(root&&flag==='--capture');
  await capture(root);
}
