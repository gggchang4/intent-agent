import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {apps,connect,sleep} from '../bridge.mjs';
import {tapFact,planTarget,ts} from '../probe.mjs';
import {forecast,learnForegroundTransition} from '../../demo/engine.mjs';
import {requireClockPage as page,clockView} from './clock.mjs';
import {withDevice} from './capture.mjs';

const owner='paired-device';
// The protocol deliberately includes two departures from learned habits.
// The next destination is given only to the driver, after both predictions.
const world='世界时钟',stopwatch='秒表';
const training=[[world,'home'],[stopwatch,'calc'],[world,'home'],[stopwatch,'calc'],[world,'home'],[stopwatch,'calc']];
const evaluation=[[world,'home'],[stopwatch,'calc'],[world,'calc'],[stopwatch,'calc'],
  [stopwatch,'home'],[world,'home'],[stopwatch,'calc'],[world,'home']];

function sample(session,seq,app,event_at,view=null,action=null){
  return {schema_version:1,session,seq,revision:0,kind:action?'user_action':'state_change',
    event_at,available_at:ts(),action,current_view:view,context:{user_ref:owner,foreground_app_id:app},
    system_actions:['back','switch_app']};
}

function observed(f){
  return {user_ref:owner,s:f.session,t:Date.parse(f.event_at),app:f.context.foreground_app_id};
}

export function learnRow({frames,next,audit}){
  const row=learnForegroundTransition(frames,next,audit);
  // A desktop → clock trial has no source application. Keep the verified
  // observations even when it cannot produce a path-specific receipt.
  assert.ok(audit.verified&&audit.receipt_id&&next.session===frames[0].session,'未通过学习核验');
  return [observed(frames[0]),observed(frames[1]),row??observed(next)];
}

export function predictPair(frames,history){
  const run=foregroundHistory=>{
    const start=performance.now();
    const f=forecast(frames,{foregroundHistory}).foreground_forecast;
    return {top:f.destinations[0]?.app_id??null,evidence:f.transition_evidence??null,ms:+(performance.now()-start).toFixed(3)};
  };
  return {path:run(history.map(({transition,...row})=>row)),semantic:run(history)};
}

export async function collectPairs(d,save){
  const history=[];
  let o,initial;
  async function move(tool,args={},delay=700){
    const receipt=await d.act(tool,args);
    o=await d.observe(delay);
    return receipt;
  }
  async function launchClock(){
    assert.equal(o.app,apps.home);
    const at=ts();
    await move('launch_app',{bundle:apps.clock},950);
    initial??=page(o);
    return at;
  }
  async function tap(label){
    const from=clockView(o),key=planTarget(from,label);
    assert.notEqual(from.input.page,label);
    const action=tapFact(from,key),at=ts();
    await move('tap',{target:from.nodes[key].ref},620);
    assert.equal(page(o),label);
    return {action,at};
  }
  async function trial(i,label,target,learn){
    const session='pair-'+String(i).padStart(2,'0');
    const frames=[sample(session,1,apps.home,ts())];
    await sleep(20);
    const launch=await launchClock();
    if(page(o)===label)await tap('闹钟');
    const source=clockView(o);
    frames.push(sample(session,2,apps.clock,launch,source.input));
    await sleep(20);
    const {action,at}=await tap(label);
    frames.push(sample(session,3,apps.clock,at,clockView(o).input,action));
    const prediction=predictPair(frames,history);
    await sleep(300);
    const eventAt=ts();
    const receipt=target==='home'?await move('home'):await move('launch_app',{bundle:apps.calc},920);
    assert.equal(o.app,apps[target]);
    const next=sample(session,4,o.app,eventAt);
    const audit={verified:receipt.execution_status==='succeeded',receipt_id:receipt.id};
    const row={learn,frames,prediction,next,audit};
    if(learn)history.push(...learnRow(row));
    await save(session,row);
    console.log(i,learn?'learn':'test',label,target,prediction.path.top===o.app,prediction.semantic.top===o.app);
    if(o.app===apps.calc)await move('home');
    assert.equal(o.app,apps.home);
  }
  async function restore(){
    try{
      o=await d.observe();
      if(o.app===apps.calc)await move('home');
      if(initial&&o.app===apps.home)await launchClock();
      if(initial&&o.app===apps.clock&&page(o)!==initial)await tap(initial);
    }finally{
      if(o?.app===apps.clock)await d.act('home');
    }
  }
  try{
    o=await d.observe();
    assert.equal(o.app,apps.home,'请从桌面开始');
    let index=0;
    for(const [label,target] of training)await trial(++index,label,target,true);
    assert.equal(history.length,18);
    for(const [label,target] of evaluation)await trial(++index,label,target,false);
  }finally{
    await restore();
  }
}

if(import.meta.main){
  const root=fileURLToPath(new URL('shadow-runs/',import.meta.url));
  await mkdir(root,{recursive:true});
  const dir=await mkdtemp(join(root,'paired-'));
  console.log(dir);
  const save=(session,row)=>writeFile(join(dir,session+'.json'),JSON.stringify(row),{flag:'wx'});
  await withDevice(connect(),d=>collectPairs(d,save));
}
