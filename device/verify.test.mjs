import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {prepare} from '../demo/engine.mjs';

const read=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
const proof=read('evidence.json');
const results=readdirSync(new URL('results/',import.meta.url)).filter(f=>f.endsWith('.json')).sort()
  .map(file=>read('results/'+file));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

test('真机记录和已核验的点击回执一一对应',()=>{
  assert.equal(proof.length,12);
  assert.equal(new Set(proof.map(p=>p.receipt_id)).size,proof.length);
  assert.deepEqual(results.map(r=>r.id),proof.map(p=>p.id));
});
for(const [index,r] of results.entries()){
  test(r.title,()=>{
    const p=proof[index],view=r.frames.at(-1).current_view;
    assert.equal(hash(r.frames),p.frame_sha256);
    assert.equal(p.receipt_id,r.audit.receipt_id);
    assert.equal(p.target_id,r.gold.action.target_id);
    assert.ok(p.postcondition && r.audit.verified && !r.error);
    assert.equal(r.audit.execution_status,'succeeded');
    assert.ok(r.frames.every(f=>Date.parse(f.available_at)<=Date.parse(r.started_at)));
    assert.ok(Date.parse(r.started_at)<Date.parse(r.audit.tap_at));
    assert.ok(Math.abs(r.gold.observed_delay_ms-r.latency_ms-r.audit.lead_ms)<=1);
    const {payload,options}=prepare(r.frames,r.memory);
    assert.ok(!('gold' in payload));
    assert.deepEqual(payload.memory,[]);
    assert.equal(r.output.observed.foreground_app_id,view.app_id);
    assert.equal(r.output.observed.view,view.window+':'+view.id);
    const choice=options.find(c=>c.target_id===p.target_id);
    assert.ok(choice);
    const rank=r.output.next_actions.findIndex(c=>c.type==='tap' && c.target_id===choice.target_id &&
      c.object_id===choice.object_id)+1;
    assert.equal(r.audit.rank,rank||null);
    assert.deepEqual(r.scores,{
      task:r.output.current_task.task_type===r.gold.task_type,
      intent:r.output.user_intents[0]?.intent_type===r.gold.intent,
      action:rank===1,action_top3:rank>0&&rank<=3,on_time:rank===1&&r.audit.lead_ms>0
    });
    if(r.gold.action.label==='路线'){
      assert.ok(payload.branches.some(b=>b.via===choice.key&&b.type==='route_planning'));
    }
  });
}
