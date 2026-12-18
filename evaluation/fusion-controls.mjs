import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {forecast,predict,prepare} from '../demo/engine.mjs';
import {invokeLegacy} from '../demo/model.mjs';
import {isCurrent} from '../replay/chain.mjs';
import {learnRow} from '../device/hierarchy/paired.mjs';
import {restore} from './paired-device.mjs';

const load = file => JSON.parse(readFileSync(new URL(file,import.meta.url)));
const trials = load('./paired-device.json');

// Retrospective inference on the eight recorded test prefixes. These late
// predictions never supply semantic labels for the six learning sessions.
async function capture() {
  const proposals=[];
  for(const [i,trial] of trials.entries()){
    if(trial.learn)continue;
    const {frames}=restore(trial,i);
    const safe=frames.map(f=>({...f,context:{foreground_app_id:f.context.foreground_app_id}}));
    const {output,model}=await invokeLegacy(safe,[]);
    assert.ok(isCurrent(output,frames.at(-1)) && model==='deepseek-flash');
    const ctx=prepare(frames), task=output.current_task;
    const actions=output.next_actions.map(a=>ctx.options.find(c=>
      c.target_id===a.target_id && c.type===a.type && c.operation===a.operation)?.key);
    assert.ok(actions.every(Boolean) && !output.next_tasks.length);
    proposals.push({task:task?.task_type??null, stage:task?.stage??null,
      intent:output.user_intents[0]?.intent_type??null,actions});
  }
  return proposals;
}

export async function controlCheck(){
  const proposals=load('./fusion-controls.json');
  const foregroundHistory=[];
  let n=0,hits=0,protectedRows=0,unscorable=0;
  for(const [i,trial] of trials.entries()){
    const row=restore(trial,i);
    if(trial.learn){
      foregroundHistory.push(...learnRow(row));
      continue;
    }
    const {frames,next}=row;
    const proposal=proposals[n++];
    const before=forecast(frames,{foregroundHistory}).foreground_forecast;
    const after=await predict(frames,[],async()=>({model:'deepseek-flash',proposal}),{foregroundHistory});
    assert.deepEqual(after.output.foreground_forecast,before);
    if(trial.after==='home'){unscorable++;continue;}
    if(before.transition_evidence)protectedRows++;
    if(before.destinations[0].app_id===next.context.foreground_app_id)hits++;
  }
  assert.equal(n,proposals.length);
  return {n:n-unscorable,unscorable,protectedRows,stats:hits,adaptive:hits};
}

if(import.meta.main) console.log(JSON.stringify(
  process.argv.includes('--capture') ? await capture() : await controlCheck(),null,2));
