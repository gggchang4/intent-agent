import {appendFileSync,readFileSync,existsSync,mkdirSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {prepare,assembleBase} from '../demo/engine.mjs';
import {invokeLegacy} from '../demo/model.mjs';
import {isCurrent} from '../replay/chain.mjs';
import {applicationIndices,streams} from './real-sequence.mjs';
import {genericPrefix,firstView,digest} from './real-controls.mjs';

const cache=new URL('./cache/real-outputs-v1.jsonl',import.meta.url);
export const cacheKey=labels=>digest(genericPrefix(labels));
export function loadReplies(){
  const data=existsSync(cache)?readFileSync(cache,'utf8').trim().split(/\r?\n/).filter(Boolean):[];
  return new Map(data.map(line=>{const r=JSON.parse(line);return [r.key,r]}));
}

// This transform is local. Raw paths, application names, times, and layouts
// never leave it. No observed destination or identifier is written to disk.
export function collect(root,options){
  // Preserve raw sessions for the split and bind trees before merging visits.
  const people=streams(root,{bridgeMs:options?.bridgeMs});
  for(const {blocks} of people)for(const {sessions} of blocks)for(const s of sessions){
    const eligible=new Set(applicationIndices(s).slice(1,-1));
    for(const [i,visit] of s.entries()){
      visit.ui=eligible.has(i)?firstView(visit,options?.change):null;
      delete visit.views;
    }
  }
  return people;
}

async function infer(labels){
  const frames=genericPrefix(labels);
  const ctx=prepare(frames);
  for(let attempt=0;;attempt++){
    const t=performance.now();
    try{
      const {output:p,model}=await invokeLegacy(frames,[]);
      const ms=Math.ceil(performance.now()-t);
      assert.ok(isCurrent(p,ctx.last)&&!p.basis&&model==='deepseek-flash');
      const actions=p.next_actions.map(a=>ctx.options.find(c=>c.target_id===a.target_id &&
        c.operation===a.operation && c.type===a.type)?.key);
      assert.ok(actions.every(Boolean));
      const proposal={task:p.current_task?.task_type??null,stage:p.current_task?.stage??null,
        intent:p.user_intents[0]?.intent_type??null,actions,branch:p.next_tasks[0]?.id??null};
      const check=assembleBase(ctx,proposal);
      assert.equal(check.next_actions.length,p.next_actions.length);
      assert.equal(check.next_tasks.length,p.next_tasks.length);
      return {key:digest(frames),model,ms,proposal};
    }catch(error){
      if(attempt>=2||!/429|已有推理请求|HTTP 5|timeout|连接失败/.test(error.message))throw error;
      await pause(2200*(attempt+1));
    }
  }
}

if(import.meta.main){
  if(process.argv[2]!=='--capture-controls'||!process.argv[3])throw Error('Expected --capture-controls <local root>');
  mkdirSync(new URL('./cache/',import.meta.url),{recursive:true});
  const existing=loadReplies(),pending=new Map();
  const views=process.argv.includes('--change-only')?[{change:true}]:[{},{bridgeMs:0},{change:true}];
  for(const options of views){
    const people=collect(process.argv[3],options);
    for(const {blocks} of people)for(const {sessions} of blocks)for(const s of sessions)for(const v of s){
      const labels=v.ui?.labels;
      if(labels?.length&&!existing.has(cacheKey(labels)))pending.set(cacheKey(labels),labels);
    }
  }
  // Order by a public template digest, never by user or collection chronology.
  console.log('Distinct generic inputs pending',pending.size);
  for(const key of [...pending.keys()].sort()){
    const reply=await infer(pending.get(key));
    appendFileSync(cache,JSON.stringify(reply)+'\n');
  }
  console.log('Completed',pending.size);
}
