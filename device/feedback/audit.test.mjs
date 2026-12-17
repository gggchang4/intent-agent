import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepare} from '../../demo/engine.mjs';
import {refine,refineAdaptive} from '../../demo/refine.mjs';
import {records as priorRecords} from '../memory/audit.mjs';
import {plan} from './plan.mjs';
import {records,validateSnapshots,replay,mostFrequent} from './audit.mjs';

const archive=()=>JSON.parse(readFileSync(new URL('memory.json',import.meta.url),'utf8'));
const trial=rows=>rows.find(r=>r.raw&&r.audit.verified);

test('在线反馈 · 预存的三组预测不能在点击后替换',()=>{
  const rows=records(), r=trial(rows);
  validateSnapshots(rows);
  for(const key of ['base','personal','adaptive','raw']){
    const altered=structuredClone(r);
    altered[key].summary='事后改写';
    assert.throws(()=>validateSnapshots([altered]),/快照与归档不一致/);
  }
});

test('在线反馈 · 上轮种子加逐次核验反馈，重建三组输出和三组额外对照',()=>{
  const rows=records(), summary=replay(rows,archive());
  assert.deepEqual(rows.map(r=>r.id).sort(),plan.map(p=>p.id).sort());
  assert.equal(summary.initial,priorRecords().filter(r=>r.audit.verified).length);
  assert.equal(summary.tested,rows.filter(r=>r.audit.verified).length);
  assert.equal(summary.final,summary.initial+summary.tested);
  assert.equal(summary.improved-summary.regressed,summary.adaptive.top1-summary.personal.top1);
  assert.equal(summary.frequency.n,summary.tested);
  assert.equal(Object.keys(summary.controls).length,summary.tested);
  const first=trial(rows);
  assert.deepEqual(summary.controls[first.id].adaptive_frozen,first.scores.adaptive);
  for(const key of ['base','personal','adaptive','adaptive_empty','adaptive_frozen']){
    assert.ok(summary[key].top1<=summary[key].top3 && summary[key].top3<=summary.tested);
  }
});

test('在线反馈 · 未核验的未来记录与当前会话不能提前影响排序',()=>{
  const all=archive();
  for(const row of records().filter(r=>r.raw)){
    const future=all.filter(m=>Date.parse(m.verified_at)>=Date.parse(row.observed_at));
    const ctx=prepare(row.frames,all);
    assert.deepEqual(refine(ctx,row.raw,all),row.personal,row.id);
    assert.deepEqual(refineAdaptive(ctx,row.raw,all),row.adaptive,row.id);
    for(const policy of [refine,refineAdaptive]){
      assert.deepEqual(policy(prepare(row.frames,future),row.raw,future),
        policy(prepare(row.frames,[]),row.raw,[]),row.id);
    }
  }
});

test('在线反馈 · 归档越界、错误评分、提前学习、跨用户和篡改记录应被发现',()=>{
  const rows=records(), first=trial(rows), all=archive();
  assert.throws(()=>replay(rows,all.slice(1)),/记忆归档/);
  const change=(mutate,why)=>{
    const copy=structuredClone(rows);
    mutate(trial(copy),copy);
    assert.throws(()=>replay(copy,all),why);
  };
  change(r=>r.history_size++,/历史规模/);
  change(r=>r.frames[0].context.user_ref='other',/跨用户/);
  change(r=>r.audit.predicted_at=r.audit.tap_at,/时间矛盾/);
  change(r=>r.scores.adaptive.rank=r.scores.adaptive.rank===1?null:1,/评分错误/);
  change(r=>r.personal.summary='替换基准',/原记忆预测/);
  change(r=>r.adaptive.summary='替换新版',/新记忆预测/);
  change((_,rs)=>rs.at(-1).audit.receipt_id=first.audit.receipt_id,/重复/);
});

test('在线反馈 · 纯频率对照只看过去同用户、同页面且可唯一绑定的动作',()=>{
  const row=trial(records()), frames=row.frames, seed=priorRecords().find(r=>r.group===row.group&&r.audit.verified);
  const view=frames.at(-1).current_view;
  const key=mostFrequent([seed],frames);
  assert.ok(key);
  const copy=structuredClone(frames);
  copy.at(-1).current_view.targets.duplicate=view.targets[key];
  assert.equal(mostFrequent([seed],copy),null);
  for(const change of [
    r=>r.frames.at(-1).context.user_ref='other',
    r=>r.frames.at(-1).current_view.page='其他页面',
    r=>r.audit.verified=false,
    r=>r.audit.verified_at='',
    r=>r.audit.verified_at=row.observed_at
  ]){
    const altered=structuredClone(seed);
    change(altered);
    assert.equal(mostFrequent([altered],frames),null);
  }
  const alternative=priorRecords().find(r=>r.group===row.group&&r.actual.label!==seed.actual.label);
  assert.equal(mostFrequent([seed,alternative],frames),null);
});
