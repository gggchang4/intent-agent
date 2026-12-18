// Controlled plans only. No natural records enter this file.
import {readFileSync,existsSync,appendFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {prepare,predict} from '../demo/engine.mjs';
import {withChoices} from '../demo/destination.mjs';
import {invoke} from '../demo/model.mjs';
import {fingerprint,asDirect} from './dependency-capture.mjs';
import {cases} from './dependency-cases.mjs';
import {summarize} from './dependency-metrics.mjs';

const file=new URL('./application-fixture-replies.jsonl',import.meta.url);
const report=new URL('./application-fixture-results.json',import.meta.url);
const read=()=>new Map((existsSync(file)?readFileSync(file,'utf8').trim().split(/\r?\n/).filter(Boolean):[])
  .map(l=>{const r=JSON.parse(l);return [r.key,r]}));

export function controlled(){
  const order=new Map();
  return cases().map(item=>{
    const {frames,appProfiles,pair}=item;
    const ctx=prepare(frames,[],item);
    const p=withChoices(ctx,appProfiles);
    if(!order.has(pair))order.set(pair,p.app_choices);
    p.app_choices=order.get(pair);
    return {...item,ctx,p};
  });
}

async function capture(){
  const old=read();
  const pending=controlled().flatMap(({p})=>[p,asDirect(p)]).filter(p=>!old.has(fingerprint(p)));
  const it=pending.values();
  async function worker(){
    for(const p of it){
      const {model,proposal}=await invoke(p);
      const {task,stage,intent,actions,branch,destination}=proposal;
      appendFileSync(file,JSON.stringify({key:fingerprint(p),model,proposal:{
        task,stage,intent,actions,branch,destination}})+'\n');
    }
  }
  await Promise.all([worker(),worker()]);
}

export async function controlledReport(){
  const rows=[],answers=read();
  for(const {pair,expected,frames,p,ctx,installedApps,appProfiles} of controlled()){
    const reply=answers.get(fingerprint(p)),direct=answers.get(fingerprint(asDirect(p)));
    assert.ok(reply&&direct);
    const r=await predict(frames,[],async()=>reply,{semanticFusion:'dependency',installedApps,appProfiles});
    const picks={stats:ctx.foregroundState.pool.map(x=>x.app_id),direct:direct.proposal.destination?.order??[],
      reasoning:r.dependency.decision?.order??[],fusion:r.output.foreground_forecast.destinations.map(x=>x.app_id)};
    rows.push({user:'scripted',session:pair,y:expected,picks,reason:r.dependency.reason});
  }
  const groups=[...Map.groupBy(rows,r=>r.session).values()];
  const complete=Object.fromEntries(Object.keys(rows[0].picks).map(m=>[m,groups.filter(g=>
    g.every(r=>r.picks[m][0]===r.y)).length]));
  return {source:'authored_plans',...summarize(rows,"stats"),complete,
    applied:rows.filter(r=>r.reason==='applied').length};
}

if(import.meta.main){
  if(process.argv.includes('--capture')){await capture();if(!process.argv.includes('--freeze'))process.exit(0);}
  const r=await controlledReport();
  if(process.argv.includes('--freeze'))writeFileSync(report,JSON.stringify(r,null,2)+'\n');
  if(process.argv.includes('--check'))assert.deepEqual(r,JSON.parse(readFileSync(report)));
  console.log(r.complete);
}
