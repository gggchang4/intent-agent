import {readFileSync,readdirSync,mkdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {owner,directory} from './plan.mjs';
import {load as previous,paired,grade} from '../memory/experiment.mjs';
import {ts,tapFact,planTarget} from '../probe.mjs';
import {sleep} from '../bridge.mjs';
import {prepare} from '../../demo/engine.mjs';
import {refineAdaptive,refineOnline} from '../../demo/refine.mjs';
import {learnHabit} from '../../demo/habits.mjs';

const extra=new URL('followup/records/',import.meta.url);
export function load(dir=directory){
 mkdirSync(dir,{recursive:true});
 return readdirSync(dir).filter(n=>n.endsWith('.json')).map(n=>JSON.parse(readFileSync(new URL(n,dir))))
   .sort((a,b)=>a.observed_at.localeCompare(b.observed_at));
}
export function available(rows){
 return rows.filter(r=>r.audit.verified).map(r=>{
   const data=learnHabit(r.frames,r.actual,r.audit);
   assert(data?.selected,'未能绑定核验反馈');
   return data;
 });
}
export async function measure(d,p,frames,view,verify,delay){
 const follow=p.phase==='followup', root=new URL(follow?'followup/':'./',import.meta.url);
 const earlier=[...previous(),...load(),...(follow?load(extra):[])];
 assert(!earlier.some(r=>r.id===p.id||r.query===p.query));
 const history=available(earlier);
 for(const f of frames)f.context.user_ref=owner;
 const observed_at=frames.at(-1).available_at;
 assert(history.every(h=>h.verified_at<observed_at));
 const input_hash=createHash('sha256').update(JSON.stringify(frames)).digest('hex');
 const key=planTarget(view,p.label);
 const actual=tapFact(view,key);
 assert.equal(view.input.id,frames.at(-1).current_view.id);
 const shared=await paired(frames,history);
 const ctx=prepare(frames,history),adaptive=refineAdaptive(ctx,shared.raw,history);
 const patch=follow?{online:refineOnline(ctx,shared.raw,history)}:{};
 const predicted_at=ts(),pending=new URL('predictions/',root);
 mkdirSync(pending,{recursive:true});
 const {id,group,query,phase}=p;
 const prediction={...shared,adaptive,...patch};
 writeFileSync(new URL(id+'-'+view.input.id+'.json',pending),JSON.stringify({input_hash,predicted_at,...prediction})+'\n',{flag:'wx'});
 await sleep(120);
 assert(performance.now()-view.o.stamp<12000,'观测过期');
 const tap_at=ts(),receipt=await d.act('tap',{target:view.nodes[key].ref});
 let after=await d.observe(delay),proof=verify(after);
 if(!proof){after=await d.observe(1050);proof=verify(after)}
 const verified_at=ts(),audit={input_hash,predicted_at,tap_at,verified_at,receipt_id:receipt.id,execution_status:receipt.execution_status,
  lead_ms:Date.parse(tap_at)-Date.parse(predicted_at),tree_ms:view.o.elapsed,verified:!!proof,proof:proof||'待核实'};
 const scores=Object.fromEntries(['base','personal','adaptive',...Object.keys(patch)].map(mode=>[mode,grade(group,ctx,actual,prediction[mode])]));
 const row={id,group,query,phase,frames,history_size:history.length,observed_at,...prediction,actual,audit,scores};
 writeFileSync(new URL(id+'.json',follow?extra:directory),JSON.stringify(row,null,2)+'\n',{flag:'wx'});
 const updated=available([...earlier,row]);
 writeFileSync(new URL('memory.json',root),JSON.stringify(updated,null,2)+'\n');
 console.log(id,query,'实际',actual.label,'前三排名',Object.values(scores).map(s=>s.rank),'新版首选',adaptive.next_actions[0]?.label,adaptive.basis.action,'核验',!!proof);
 if(!proof)throw Error('未确认后续界面');
 return after;
}
