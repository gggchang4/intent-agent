import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {review} from './paired-device.mjs';
import {forecast} from '../demo/engine.mjs';

test('冻结真机历史后独立复测，改变验证目标不能改变任何一步预判',()=>{
  const rows=JSON.parse(readFileSync(new URL('paired-device.json',import.meta.url)));
  const result=review(rows);
  assert.equal(result.n,4);
  assert.equal(result.unscorable,4);
  assert.deepEqual(result.replay,{path:4,semantic:4,gain:0,loss:0});
  assert.equal(result.beforeTap,4);
  for(const row of rows)if(!row.learn)row.after=row.after==='home'?'calc':'home';
  assert.deepEqual(review(rows).trials.map(t=>t.replay),result.trials.map(t=>t.replay));
  assert.ok(result.trials.every(t=>!t.matched&&t.replay.every(x=>x==='calc')));
});

test('归档中桌面来源的旧标签不能投票或生成桌面候选',()=>{
  const body=JSON.parse(readFileSync(new URL('../doc/agent1-transition.example.json',import.meta.url)));
  assert.deepEqual(Object.keys(body).sort(),['foregroundHistory','frames','memory']);
  const {frames,foregroundHistory}=body;
  const pred=forecast(frames,body).foreground_forecast;
  const untagged=foregroundHistory.map(({transition,...row})=>row);
  const base=forecast(frames,{foregroundHistory:untagged}).foreground_forecast;
  assert.equal(pred.transition_evidence,undefined);
  assert.equal(pred.candidate_count,1);
  assert.deepEqual(pred.destinations,base.destinations);
  assert.deepEqual(pred.recent_app_ids,base.recent_app_ids);
});
