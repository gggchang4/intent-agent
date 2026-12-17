import {primaryCases} from '../demo/cases.mjs';
import {prepare,predict,forecast} from '../demo/engine.mjs';
import {score} from '../demo/score.mjs';
import {linkedRequest} from '../demo/task-context.mjs';
import assert from 'node:assert/strict';

const scenario=id=>structuredClone(primaryCases.find(c=>c.id===id));
const examples=[
  ['group-route','请帮我查一下去 A 餐厅东门店的路线'],
  ['group-share','麻烦把 A 餐厅东门店的位置发回群里'],
  ['group-call','请帮忙打电话问问 A 餐厅东门店今天还有没有包间']
];

export function pairedCases(){
  return examples.map(([id,request])=>{
    const row=scenario(id);
    row.frames[0].action.region=request;
    row.memory=[];
    // One common, hypothetical deadline, independent of the scripted goal.
    row.gold.observed_delay_ms=1200;
    return row;
  });
}

export async function compare({live=false}={}){
  const rows=[];
  const neutral=scenario('group-cold');
  const path=forecast(neutral.frames);
  assert.equal(linkedRequest(prepare(neutral.frames)),null);
  for(const row of pairedCases()){
    const {frames,memory,id}=row;
    assert.deepEqual(forecast(frames),path);
    assert.ok(linkedRequest(prepare(frames)));
    const before=live?await predict(frames,memory,undefined,{resolveRequests:false}):null;
    const after=await predict(frames,memory);
    const measure=run=>run&&({model:run.model,latency_ms:run.latency_ms,
      ...score({...row,...run}),intent_type:run.output.user_intents[0]?.intent_type,
      operation:run.output.next_actions[0]?.operation});
    rows.push({id,before:measure(before),after:measure(after)});
  }
  return rows;
}

if(import.meta.main)console.log(JSON.stringify(await compare({live:process.argv.includes('--live')}),null,2));
