import test from 'node:test';
import assert from 'node:assert/strict';
import {predict,learnForegroundTransition} from '../demo/engine.mjs';
import {replay} from './fusion.mjs';
import {phoneSamples} from './fusion-phone.mjs';
import {controlCheck} from './fusion-controls.mjs';

test('真机回放只计有下一应用的 8 条，结束在桌面的 6 条无目标',async()=>{
  const samples=phoneSamples();
  assert.equal(samples.length,26);
  for(const [i,r] of samples.entries()) assert.equal(r.phase,i<12?'learn':'test');
  const a=await replay(samples);
  assert.equal(a.length,8);
  assert.ok(a.every(r=>r.group==='initial'&&r.after.destinations.length===1));
  for(const {next} of samples.slice(12)){
    if(next.context.foreground_app_id===a[0].y)next.context.foreground_app_id='unseen-app';
  }
  const b=await replay(samples);
  assert.equal(b.length,a.length);
  for(const [i,r] of b.entries()){
    assert.notEqual(r.y,a[i].y);
    for(const key of ['prior','after','info','simple'])assert.deepEqual(r[key],a[i][key]);
  }
  assert.deepEqual(await controlCheck(),{n:4,unscorable:4,protectedRows:0,stats:4,adaptive:4});
});

test('合成应用路径只在页面与能力集合相同、精确阶段零样本时跨阶段匹配',async()=>{
  // This test needs two real candidate roles. Keep the archived trial intact.
  const samples=phoneSamples();
  for(const s of samples){
    const first=s.frames[0].context;
    if(s.next.context.foreground_app_id===first.foreground_app_id)
      s.next.context.foreground_app_id='test-source';
    first.foreground_app_id='test-source';
  }
  let body;
  await replay(samples.slice(0,13),{onPredict:({frames,foregroundHistory})=>{
    if(frames===samples[12].frames)body={frames,foregroundHistory};
  }});
  const proposal={task:'route_planning',stage:'results',intent:'check_route',actions:[]};
  const call=async()=>({model:'stub',proposal});
  const run=({frames,foregroundHistory})=>predict(frames,[],call,{foregroundHistory});
  const ok=await run(body);
  assert.ok(ok.fusion.stage_backoff && ok.fusion.top_changed);
  assert.equal(ok.fusion.matched,6);
  for(const change of [
    v=>v.page='新页面',
    v=>v.targets.k0.operation='new_operation',
    ()=>proposal.stage='loading',
    ()=>proposal.intent='call_store'
  ]){
    const c=structuredClone(body);
    proposal.stage='results';
    change(c.frames.at(-1).current_view);
    const r=await run(c);
    assert.equal(r.fusion.reason,'low_support');
    assert.deepEqual(r.output.foreground_forecast.destinations,ok.fusion.prior);
  }
  proposal.intent='check_route';
  const trial=samples[1];
  const prediction=await run(trial);
  const exact=learnForegroundTransition(trial.frames,trial.next,trial.audit,{prediction});
  const index=body.foregroundHistory.findIndex(r=>r.s===exact.s && r.t===exact.t);
  assert.ok(index>=0);
  body.foregroundHistory[index]=exact;
  const one=await run(body);
  assert.equal(one.fusion.reason,'low_support');
  assert.equal(one.fusion.matched,1);
  assert.ok(!one.fusion.stage_backoff);
});
