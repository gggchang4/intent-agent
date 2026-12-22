import assert from 'node:assert/strict';
import test from 'node:test';
import { assembleBase, prepare } from '../demo/engine.mjs';
import { score, summarize } from '../scripts/compare.mjs';
import { primaryCases } from './fixtures/cases.mjs';
import { extraCases } from './fixtures/cases-extra.mjs';
import { holdoutCases } from './fixtures/holdout.mjs';

// Build a known-correct snapshot to test scoring only. No network calls.
function example({ frames, memory, gold }) {
  const ctx = prepare(frames, memory);
  const key = ctx.options.find(a => a.target_id === gold.action?.target_id && a.type === gold.action?.type)?.key;
  const branch = ctx.branches.find(b => b.via === key && b.type === gold.next_task_type);
  const output = assembleBase(ctx, {
    task: gold.task_type, stage: gold.stage, intent: gold.intent,
    actions: key ? [key] : [], branch: branch?.key, evidence: ctx.events.map(e => e.seq)
  });
  return { output, error: null, model: 'local', latency_ms: 1, tokens: { input: 0, output: 0 } };
}

test('评分分别统计动作、任务转移和空预测', () => {
  const rows = [...primaryCases, ...extraCases, ...holdoutCases].map(row => score(row, example(row)));
  const summary = summarize(rows);
  for (const [key, total] of Object.entries({
    task: 19, stage: 19, intent: 19, action: 17, action_top3: 17, on_time: 17,
    abstention: 2, next_task: 10, next_task_abstention: 9
  })) assert.deepEqual(summary[key], { hits: total, total }, key);
  assert.equal(summary.local, 19);
});

test('评分拒绝并列主意图、断开的恢复目标、迟到和错绑对象', () => {
  const row = primaryCases[0];
  const result = example(row);
  const { output } = result;
  result.latency_ms = row.gold.observed_delay_ms;
  output.user_intents.push({ ...output.user_intents[0], id: 'other', intent_type: 'check_route' });
  output.next_tasks[0].resume_task_id = 'wrong';
  const { scores } = score(row, result);
  assert.equal(scores.intent, false);
  assert.equal(scores.next_task, false);
  assert.equal(scores.action, true);
  assert.equal(scores.on_time, false);
  output.next_actions[0].object_id = 'wrong';
  assert.equal(score(row, result).scores.action, false);
});

test('超时和过期快照不能命中空标注，延迟和消耗缺失单独统计', () => {
  const row = extraCases.find(c => c.id === 'idle-refresh');
  const result = example(row);
  const timeout = score(row, { ...result, model: null, error: 'timeout', tokens: undefined });
  result.output.revision++;
  const stale = score(row, result);
  const summary = summarize([timeout, stale]);
  assert.equal(summary.failed, 2);
  assert.deepEqual(summary.abstention, { hits: 0, total: 2 });
  assert.equal(summary.intent.hits, 0);
  assert.equal(summary.p50_ms, null);
  assert.equal(summary.tokens.missing, 1);
});
