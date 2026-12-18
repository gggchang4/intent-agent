import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepare} from '../demo/engine.mjs';
import {catalog,prefix} from './unseen-cases.mjs';
import {apps,outcome} from './unseen-profiles.mjs';
import {replies} from './unseen-model.mjs';
import {replayUser,splitAudit} from './unseen.mjs';

const saved=JSON.parse(readFileSync(new URL('./unseen-results.json',import.meta.url)));
const items=catalog(),frozen=replies();

test('模型输入逐条绑定，入口按控件操作隔离，页面与任务跨分区不重复',()=>{
  assert.deepEqual(splitAudit(items),saved.splits);
  assert.equal(items.length,136);
  assert.equal(items.length,frozen.size);
  assert.deepEqual(Object.values(saved.splits).map(r=>r.prefixes),[48,32,32,16,8]);
  const copy=structuredClone(items);
  copy.find(i=>i.split==='entry').subject=copy[0].subject;
  assert.throws(()=>splitAudit(copy));
  const second=structuredClone(items);
  second.find(i=>i.split==='task').task=second[0].task;
  assert.throws(()=>splitAudit(second));
});

test('同一商户界面对照共享末屏，场景标签、用户与模拟去向不构成模型字段',()=>{
  for(const split of ['page','entry']){
    const places=items.filter(i=>i.split===split&&i.service===0);
    for(const group of Object.values(Object.groupBy(places,i=>i.subject))){
      assert.equal(group.length,3);
      const inputs=group.map(item=>prepare(prefix(item)).payload);
      for(const input of inputs){
        assert.deepEqual(input.current_view,inputs[0].current_view);
        assert.deepEqual(input.candidates,inputs[0].candidates);
      }
      assert.equal(new Set(inputs.map(q=>q.trajectory[0].event.fact)).size,3);
    }
  }
  for(const i of items){
    const obs=p=>prepare(prefix(p)).payload;
    assert.deepEqual(obs(i),obs({...i,key:'different',goal:-1,intent:'other',task:'other'}));
    assert.deepEqual(obs(i),prepare(prefix(i,'another','unknown')).payload);
  }
});

test('调换全部留出去向，V7、四种匹配与重排决策逐项不变',async()=>{
  const alt=(u,regime,item)=>{
    const y=outcome(u,regime,item);
    return item.split==='learn'?y:apps[(apps.indexOf(y)+1)%apps.length];
  };
  const run=truth=>replayUser('isolation','mixed',items,frozen,truth);
  const [a,b]=await Promise.all([run(outcome),run(alt)]);
  assert.equal(a.length,88);
  for(const [i,r] of a.entries()){
    assert.notEqual(r.actual,b[i].actual);
    assert.deepEqual({...r,actual:null},{...b[i],actual:null});
    if(r.split==='path')assert.deepEqual(r.picks.v7,r.picks.adaptive);
  }
});

test('配对计数保留所有回退与误改，分层可加且每种对照使用相同分母',()=>{
  const {profiles:{mixed:r},primary:p}=saved;
  assert.equal(r.n,p.bySplit.entry.n+p.bySplit.page.n);
  assert.equal(r.n,Object.values(p.reasons).reduce((a,b)=>a+b,0));
  assert.equal(r.applied,p.reasons.applied);
  assert.equal(r.vsNearest.gain-r.vsNearest.loss,r.scores.adaptive.top1-r.scores.nearest.top1);
  const {applied,fallback}=p.diagnostics.all;
  assert.equal(r.vsNearest.net,applied.netVsNearest+fallback.netVsNearest);
  for(const m of Object.keys(r.scores)){
    assert.equal(p.bySplit.entry.scores[m].top1+p.bySplit.page.scores[m].top1,r.scores[m].top1);
    assert.ok(r.scores[m].top1<=r.scores[m].top3 && r.scores[m].top3<=r.n);
  }
});
