import {writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {load,historyOf,grade} from './experiment.mjs';
import {prepare} from '../../demo/engine.mjs';
import {refine} from '../../demo/refine.mjs';

// 额外的纯频率基线。只统计同应用、同页面的学习记录，候选不唯一时不预测。
export function frequent(rows) {
  const tests=rows.filter(r=>r.split==='test' && r.audit.verified);
  let hit=0,matched=0;
  for(const r of tests){
    const view=r.frames.at(-1).current_view;
    const counts=new Map();
    for(const earlier of rows) {
      if(earlier.split!=='learn'||!earlier.audit.verified||earlier.audit.verified_at>=r.observed_at)continue;
      const then=earlier.frames.at(-1).current_view;
      if(then.app_id!==view.app_id || then.page!==view.page)continue;
      counts.set(earlier.actual.label,(counts.get(earlier.actual.label)??0)+1);
    }
    const ranking=[...counts].sort((a,b)=>b[1]-a[1]);
    if(!ranking.length||ranking[0][1]===ranking[1]?.[1])continue;
    const ids=Object.keys(view.targets).filter(id=>view.targets[id].label===ranking[0][0]&&view.targets[id].actions.includes('tap'));
    if(ids.length!==1)continue;
    if(ids[0]===r.actual.target_id)hit++;
    if(ids[0]===r.personal.next_actions[0]?.target_id)matched++;
  }
  return {n:tests.length,top1:hit,same_as_personal:matched};
}

export function controls(rows) {
  const tests=rows.filter(r=>r.split==='test' && r.audit.verified);
  const learned=rows.filter(r=>r.split==='learn' && r.audit.verified);
  const evaluate=(count,otherUser=false)=>{
    const seen=new Map();
    const history=historyOf(learned.filter(row=>{
      const n=seen.get(row.group)??0;
      seen.set(row.group,n+1);
      return n<count;
    }));
    const data=tests.map(r=>{
      const frames=structuredClone(r.frames);
      if(otherUser)for(const f of frames)f.context.user_ref='control-owner';
      const ctx=prepare(frames,history);
      assert.deepEqual(ctx.payload,prepare(r.frames,[]).payload);
      const output=refine(ctx,r.raw,history);
      const result=grade(r.group,ctx,r.actual,output);
      const used=output.basis.action==='verified_habit';
      if(otherUser || count<3) {
        assert.equal(used,false);
        assert.deepEqual(result,r.scores.base);
      } else assert.deepEqual(result,r.scores.personal);
      return {...result,used};
    });
    return {records_per_app:count,other_user:otherUser,n:data.length,
      adopted:data.filter(p=>p.used).length,top1:data.filter(p=>p.rank===1).length,
      top3:data.filter(p=>p.rank!=null&&p.rank<=3).length};
  };
  return [...[0,1,2,3].map(n=>evaluate(n)),evaluate(3,true)];
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const rows=load(),result=controls(rows),frequency=frequent(rows);
  writeFileSync(new URL('controls.json',import.meta.url),JSON.stringify({profiles:result,frequency},null,2)+'\n');
  console.table(result);
  console.log('纯频率对照',frequency);
}
