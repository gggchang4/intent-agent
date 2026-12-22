import assert from 'node:assert/strict';
import test from 'node:test';
import { goals } from '../evaluation/metrics.mjs';
import { cut } from '../evaluation/screens.mjs';
import { prepare } from '../demo/engine.mjs';

test('多可接受终点按样本分配权重，错答、拒答和失败分别计数', () => {
  const data = [
    { goals: ['read', 'browse'], verb: 'browse' },
    { goals: ['read'], verb: 'adjust' },
    { goals: ['browse'] },
    { goals: ['read'], verb: 'read', error: 'malformed' }
  ];
  const { perVerb, ...scores } = goals(data);
  assert.deepEqual(scores, { n: 4, answers: 2, correct: 1, wrong: 1, abstain: 1, errors: 1,
    precision: 50, coverage: 50, macro: 26.67, macro_set: 33.33 });
  assert.equal(perVerb.reduce((s, t) => s + t.weight, 0), data.length);
  assert.equal(perVerb.reduce((s, t) => s + t.weighted_hits, 0), scores.correct);
  assert.equal(perVerb.reduce((s, t) => s + t.predicted, 0), scores.answers);
  assert.equal(perVerb.find(t => t.verb === 'adjust').n, 0);
  data[0].goals.reverse();
  assert.equal(goals(data).macro, scores.macro);
});

test('评测截点不泄漏未来坐标，坐标命中不会被升级为旧控件回执', () => {
  const tap = { tag: 'box', l: 0, t: 0, r: 90, b: 90, actions: ['tap'] };
  const editor = { ...tap, r: 50, tag: 'field', actions: ['edit'] };
  const view = { app: 'opaque', controls: [editor, tap] };
  const click = { type: 'click', x: 40, y: 20 };
  const data = { actions: [click, click, click], views: [view, view, view, view] };
  const a = cut(data, 2);
  assert.equal(a.gold.control, 'n2');
  assert.equal(a.frames.at(-1).action.target_id, 'n2');
  assert.equal(prepare(a.frames).state.facts.get(2).hit, null);
  data.actions[2] = { ...click, x: 1000 };
  data.views[3] = { app: 'future', controls: [] };
  const b = cut(data, 2);
  assert.equal(b.gold.control, null);
  assert.deepEqual(a.frames, b.frames);
  data.actions[2] = click;
  data.views[2] = { app: 'opaque', controls: [tap, { ...tap }] };
  assert.equal(cut(data, 2).gold.control, null);
});
