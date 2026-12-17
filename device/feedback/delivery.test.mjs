import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {predict} from '../../demo/engine.mjs';
import {load} from './experiment.mjs';
import {review} from './check-patch.mjs';

const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url),'utf8'));
const records=[...load(),...load(new URL('followup/records/',import.meta.url))];
const archive=read('followup/memory');
test('首轮、同批回放和新增补测的样本与结果独立复核',()=>{
  const {matched_receipts,saved_before_tap,...report}=read('followup/audit');
  assert.equal(matched_receipts,6);
  assert.equal(saved_before_tap,6);
  assert.deepEqual(review(),report);
  assert.equal(report.live.added,3);
  assert.equal(report.live.lost,0);
  assert.equal(report.live.top1,1);
});
test('面向 Agent 2 的输出在 22 个实测截点保持当前对象、意图和首选一致，不改候选排序',async()=>{
 assert.equal(records.length,22);
 for(const r of records){
   const h=archive.slice(0,r.history_size);
   const {output:o}=await predict(r.frames,h,async()=>({output:r.raw}));
   const first=o.next_actions[0], i=o.user_intents[0];
   assert.ok(o.summary.includes(first.label)&&o.summary.includes(r.query),r.id);
   assert.ok(i.goal.includes(r.query)&&!i.goal.includes('下一步'),r.id);
   assert.equal(o.current_task.object.id,first.object_id,r.id);
   assert.equal(i.object_id,first.object_id,r.id);
   assert.deepEqual(first.intent_ids,[i.id],r.id);
   assert.ok(o.next_actions.slice(1).every(a=>!a.intent_ids.includes(i.id)));
   if(first.operation==='filter')assert.ok(first.expected_result,r.id);
   assert.equal(o.scene.micro_scene,o.current_task.goal,r.id);
   assert.ok(!JSON.stringify(o).includes('undefined'),r.id);
   if(r.id==='f-video-7'){
     const {next_behavior,next_actions,...rest}=o;
     assert.equal(next_behavior.type,'filter');
     assert.deepEqual({...rest,next_actions:next_actions.map(({behavior_type,...a})=>a)},read('agent2-example'));
   }
   const before=r.online??r.adaptive;
   assert.equal(first.target_id,before.next_actions[0].target_id);
   if(r.online)assert.deepEqual(o.next_actions.map(a=>a.target_id),before.next_actions.map(a=>a.target_id));
 }
});
