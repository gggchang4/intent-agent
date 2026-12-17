import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replay, records, validateSnapshots } from './audit.mjs';
import { plan } from './plan.mjs';

const saved=()=>JSON.parse(readFileSync(new URL('memory.json',import.meta.url),'utf8'));
const trial=rows=>rows.find(r=>r.split==='test'&&r.audit.verified);

test('真机习惯实验 · 每个会话的预存预测不受事后打分影响',()=>{
  const rows=records();
  validateSnapshots(rows);
  const r=trial(rows);
  r.personal.summary='事后修改';
  assert.throws(()=>validateSnapshots(rows),/预先落盘/);
});

test('真机习惯实验 · 离线重建学习历史、无记忆与有记忆的两组快照和排名',()=>{
  const rows=records();
  assert.deepEqual(rows.map(r=>r.id).sort(),plan.map(p=>p.id).sort());
  const summary=replay(rows,saved());
  assert.equal(summary.learned,plan.filter(p=>p.split==='learn').length);
  assert.equal(summary.tested,rows.filter(r=>r.split==='test'&&r.audit.verified).length);
  for (const group of new Set(plan.map(p=>p.group))){
    const holdout=rows.filter(r=>r.split==='test'&&r.group===group&&r.audit.verified);
    assert.ok(holdout.some(r=>r.variant==='routine'));
    assert.ok(holdout.some(r=>r.variant==='exception'));
  }
});

test('真机习惯实验 · 排除用测试反馈补历史、串用会话或篡改预测排名',()=>{
  const rows=records(), r=trial(rows);
  assert.throws(()=>replay(rows,[...saved(),saved()[0]]),/归档记忆/);
  const n=r.history_size; r.history_size++;
  assert.throws(()=>replay(rows,saved()),/历史规模/);
  r.history_size=n;
  const score=r.scores.base;
  score.rank=score.rank===1?null:1;
  assert.throws(()=>replay(rows,saved()),/评分/);
  const duplicate=records();
  trial(duplicate).frames.at(-1).session=duplicate[0].frames.at(-1).session;
  assert.throws(()=>replay(duplicate,saved()),/重复/);
});

test('真机习惯实验 · 尚未核实的学习记录不能用于较早预测',()=>{
  const rows=records(), lastLearned=rows.findLast(r=>r.split==='learn');
  const firstTest=rows.find(r=>r.split==='test');
  lastLearned.audit.verified_at=firstTest.observed_at;
  assert.throws(()=>replay(rows,saved()),/历史规模或时间/);
});
