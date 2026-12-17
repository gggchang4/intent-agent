import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {records} from '../device/hierarchy/audit.mjs';
import {prepare,learnVerifiedMemory} from '../demo/engine.mjs';
import {category,phasePrediction} from '../demo/hierarchy.mjs';
import {contextualPrediction} from '../demo/contextual.mjs';
import {isCurrent} from '../replay/chain.mjs';

export function phoneHistory() {
  const initial=JSON.parse(readFileSync(new URL('../device/hierarchy/validation/memory.json',import.meta.url),'utf8'));
  const dev=records().filter(r=>r.audit.verified);
  const added=dev.map(r=>learnVerifiedMemory(r.frames,r.actual,r.audit));
  assert.equal(added.filter(Boolean).length,28);
  const full=[...initial,...added];
  assert.equal(new Set(full.map(r=>r.receipt)).size,64);
  return {initial,full};
}
const keys=['type','target_id','operation','label','object_id'];

function checkRouteGoal(previous,out) {
  const top=out.next_actions[0],intent=out.user_intents[0],task=out.current_task;
  if(previous.next_actions[0]?.operation!=='open_place'||top?.operation!=='view_routes'||
     previous.user_intents[0]?.intent_type!=='other'||!['verified_habit','recent_habit'].includes(out.basis.action))return false;
  // A preference can rank a route button, but it cannot confirm a new navigation goal.
  assert.equal(intent.intent_type,'other');
  assert.equal(task.task_type,'place_lookup');
  assert.ok(task.object?.name && top.object_id===task.object.id && intent.object_id===top.object_id);
  assert.ok(top.intent_ids.includes(intent.id));
  assert.equal(task.goal,out.scene.micro_scene);
  assert.ok(intent.goal.includes(task.object.name));
  assert.doesNotMatch(intent.goal.replace(task.object.name,''),/最可能|预计|下一步|查看详情/);
  assert.equal(out.next_tasks.length,0);
  assert.ok(out.conditional_tasks.some(t=>t.task_type==='route_planning' &&
    t.via_action_id===top.id && t.object_id===top.object_id && t.intent_id===null));
  return true;
}

export function phoneScores(){
  const {initial,full}=phoneHistory();
  const tests=records('validation/records/').filter(r=>r.audit.verified);
  assert.equal(tests.length,27);
  const behavior=[],button=[],details=[],routeChecks=[];
  for(const r of tests){
    assert.ok(full.every(m=>Date.parse(m.verified_at)<Date.parse(r.frames.at(-1).available_at)));
    const ctx=prepare(r.frames,full),old=prepare(r.frames,initial),blank=prepare(r.frames,[]);
    assert.deepEqual(ctx.payload,blank.payload);
    const outputs={
      base:phasePrediction(blank,r.raw,[]),
      archived:phasePrediction(old,r.raw,initial),
      fixed:phasePrediction(ctx,r.raw,full),
      adaptive:contextualPrediction(ctx,r.raw,full)
    };
    assert.deepEqual(outputs.archived,r.after);
    if(checkRouteGoal(r.raw,outputs.adaptive))routeChecks.push(r.id);
    const actual=ctx.options.find(o=>o.type===r.actual.type&&o.target_id===r.actual.target_id);
    assert.ok(actual&&actual.label===r.actual.label&&category(actual)===r.gold_behavior);
    const b={user:'device',y:r.gold_behavior},a={user:'device',y:actual.key};
    for(const [name,p] of Object.entries(outputs)){
      assert.ok(isCurrent(p,ctx.last));
      b[name]=p.next_behavior?[p.next_behavior.type]:[];
      a[name]=p.next_actions.map(c=>{
        const match=ctx.options.find(o=>keys.every(k=>c[k]===o[k]));
        assert.ok(match,'missing visible candidate '+r.id);
        return match.key;
      });
      assert.ok(a[name].length<=3&&new Set(a[name]).size===a[name].length);
    }
    behavior.push(b);button.push(a);
    details.push({id:r.id,gate:outputs.adaptive.basis.memory_gate??null,
      before:b.fixed[0]??null,after:b.adaptive[0]??null,actual:b.y,
      rankBefore:a.fixed.indexOf(a.y)+1||null,rankAfter:a.adaptive.indexOf(a.y)+1||null});
  }
  return {behavior,button,details,routeChecks};
}
