import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {connect,apps} from '../bridge.mjs';
import {forecast} from '../../demo/engine.mjs';

// Smoke test only. No gestures inside apps. Neither the script nor the next
// launch is available to forecast(). Nothing from the accessibility tree is saved.
const steps=['clock','calc','clock','home','calc','clock','home'];
const names=new Map(['home','clock','calc'].map(k=>[apps[k],k]));
const device=connect();
const frames=[];
let current;
function sample(observation){
  current=names.get(observation.app);
  const time=new Date().toISOString();
  frames.push({schema_version:1,session:'foreground-smoke',seq:frames.length+1,revision:0,
    event_at:time,available_at:time,kind:'state_change',action:null,current_view:null,
    context:{foreground_app_id:current},system_actions:[]});
}
try{
  sample(await device.observe());
  assert.equal(current,'home','需从桌面开始');
  for(const target of steps){
    const start=performance.now();
    const {task_context,foreground_forecast}=forecast(frames);
    const latency=performance.now()-start;
    const predicted=foreground_forecast.destinations[0]?.app_id??null;
    const before=current;
    if(target==='home'){
      await device.act('home');
      sample(await device.observe(900));
    }else sample(await device.launch(target,1100));
    assert.equal(current,target,'未到预期前台');
    console.log(JSON.stringify({before,predicted,actual:current,
      candidates:foreground_forecast.candidate_count,hit:current===predicted,
      prior_state:task_context?.return_state??null,ms:+latency.toFixed(3)}));
  }
}finally{
  try{if(current==='clock'||current==='calc')await device.act('home');}
  finally{device.close();}
}
