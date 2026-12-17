import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {prepare} from '../../demo/engine.mjs';
import {refineAdaptive,refineOnline,finalizePrediction} from '../../demo/refine.mjs';
import {load as previous,historyOf} from '../memory/experiment.mjs';
import {load,available} from './experiment.mjs';
import {plan,followup} from './plan.mjs';
import {actualScore,verifyInput,verifyVotes,verifyPredictions,verifyHdc,saved,validateSnapshots,replay} from './audit.mjs';

const read=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
function checkPatch(r,history,live){
 const ctx=prepare(r.frames,history), before=refineAdaptive(ctx,r.raw,history);
 const after=refineOnline(ctx,r.raw,history);
 if(r.adaptive)assert.deepEqual(before,r.adaptive);
 assert.deepEqual(before.next_actions[0],after.next_actions[0]);
 assert.deepEqual(before.user_intents,after.user_intents);
 assert.deepEqual(before.current_task,after.current_task);
 const scores=[before,after].map(o=>actualScore(r,ctx,o));
 if(live){
  const {model,model_ms,raw,base,personal,adaptive,online,audit:{predicted_at,input_hash}}=r;
  assert.deepEqual(read(saved(r)),{input_hash,predicted_at,model,model_ms,raw,base,personal,adaptive,online});
  assert.deepEqual(after,online);
  assert.deepEqual(scores[1],r.scores.online);
 }
 return {id:r.id,query:r.query,actual:r.actual.label,verified:r.audit.verified,
   before:scores[0].rank,after:scores[1].rank,first:after.next_actions[0]?.label,
   options:after.next_actions.map(a=>a.label),changed:!!after.basis.alternatives};
}
function summarize(rows) {
 const ok=rows.filter(r=>r.verified);
 const count=fn=>ok.filter(fn).length;
 return {n:ok.length,top1:count(r=>r.before===1),before:count(r=>r.before>0),after:count(r=>r.after>0),
   added:count(r=>!r.before&&r.after),lost:count(r=>r.before&&!r.after),rows};
}
export function review({hdc=false,partial=false}={}){
 const first=previous(),main=load(),checks=load(new URL('followup/records/',import.meta.url));
 validateSnapshots(main);
 const audit=replay(main,read('memory.json'));
 assert.equal(audit.records,plan.length);
 // 第一批 8 次测试只读当时冻结的 6 条学习记录。
 const earlier=first.filter(r=>r.split==='test').map(r=>checkPatch(r,historyOf(first),false));
 const history=available(first), replayed=[];
 for(const row of main){
  assert.equal(history.length,row.history_size);
  replayed.push(checkPatch(row,history,false));
  history.push(...available([row]));
 }
 const known=[...first,...main].filter(r=>r.audit.verified);
 const seen=new Set(known.flatMap(r=>[r.id,r.frames.at(-1).session,r.actual.view,r.audit.receipt_id]));
 const frozen=history.slice(),live=[];
 for(const r of checks){
  assert(!known.some(t=>t.query===r.query));
  verifyInput(r,history,seen,followup);
  verifyPredictions(r,history,frozen);
  verifyVotes(r,known,['personal','adaptive','online']);
  live.push(checkPatch(r,history,true));
  if(r.audit.verified){known.push(r);history.push(...available([r]))}
 }
 if(!partial)assert.equal(checks.length,followup.length);
 if(checks.length)assert.deepEqual(history,read('followup/memory.json'));
 return {previous:summarize(earlier),replay:summarize(replayed),live:summarize(live),
   initial:frozen.length,final:history.length,...(hdc?verifyHdc(checks):{})};
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
 const partial=process.argv.includes('--check');
 const summary=review({hdc:true,partial});
 if(!partial){
  const example=load().find(r=>r.id==='f-video-7');
  const history=read('memory.json').slice(0,example.history_size);
  const output=finalizePrediction(prepare(example.frames,history),example.raw,history);
  writeFileSync(new URL('agent2-example.json',import.meta.url),JSON.stringify(output,null,2)+'\n');
  writeFileSync(new URL('followup/audit.json',import.meta.url),JSON.stringify(summary,null,2)+'\n');
 }
 for(const k of ['previous','replay','live']){
  const {rows,...metrics}=summary[k];
  console.log(k,metrics);
  for(const r of rows.filter(r=>r.changed||k==='live'))console.log(r.id,r.actual,r.before,'->',r.after,r.verified);
 }
 console.log('HDC',summary.matched_receipts,'memory',summary.final);
}
