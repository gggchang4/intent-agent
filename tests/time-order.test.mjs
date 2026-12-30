import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, observation } from './fixtures/observation.mjs';
import { primaryCases } from './fixtures/cases.mjs';
import { learnVerifiedMemory } from '../demo/forecast/learning.mjs';
import { prepare } from '../demo/runtime/prepare.mjs';
import { predict } from '../demo/runtime/predict.mjs';
import { eligibleHistory, learnHabit } from '../demo/forecast/habits.mjs';

const rows = ['video', 'map'].map((app, index) => {
  const day = index + 1;
  const { frame, actual, meta } = observation(day, index ? '公共交通' : '播放多', app);
  const prior = { ...frame, seq: 0, event_at: at(day, -1), available_at: at(day, -1) };
  return { id: app, frames: [prior, frame], actual, audit: { ...meta, tap_at: at(day, 1) } };
});
const shift = (stamp, ms) => new Date(Date.parse(stamp) + ms).toISOString();

test('已核验轨迹保持原绑定，拒绝过早、过迟及格式无效的点击时间', () => {
  for (const { id, frames, actual, audit } of rows) {
    const before = frames.at(-1).available_at,
      after = audit.verified_at;
    const expected = learnVerifiedMemory(frames, actual, audit);
    assert.ok(expected, id);
    assert.equal(expected.observed_at, before, id);
    const { tap_at, ...legacy } = audit;
    assert.ok(Date.parse(before) < Date.parse(tap_at) && Date.parse(tap_at) < Date.parse(after));
    assert.deepEqual(learnVerifiedMemory(frames, actual, legacy), expected, id);
    for (const stamp of [before, shift(before, -1), after, shift(after, 1), null, undefined, '', 'invalid', 0]) {
      const invalid = { ...audit, tap_at: stamp };
      assert.equal(learnHabit(frames, actual, invalid), null, id);
      assert.equal(learnVerifiedMemory(frames, actual, invalid), null, id);
    }
  }
});

test('观测上界选触发帧，先剔除迟到的低序号修订，再按版本合并', () => {
  for (const { frames, id, actual, audit } of rows) {
    const first = frames[0],
      last = frames.at(-1);
    const late = {
      ...first,
      seq: Math.min(first.seq, last.seq - 1),
      revision: first.revision + 1,
      context: { ...first.context, personalization: false },
      available_at: shift(last.available_at, 1)
    };
    const future = {
      ...last,
      revision: last.revision + 1,
      current_view: null,
      available_at: shift(last.available_at, 3)
    };
    const next = { ...future, seq: last.seq + 1, revision: 0, available_at: shift(last.available_at, 4) };
    const opts = { asOf: shift(last.available_at, 2) };
    const mixed = [future, late, next, ...frames.toReversed()];
    const expected = prepare(frames);
    assert.deepEqual(prepare([late, ...frames]), expected, id);
    const repeated = { ...last, available_at: opts.asOf };
    assert.deepEqual(prepare([repeated, late, ...frames]), expected, id);
    assert.deepEqual(prepare(mixed, [], opts), expected, id);
    assert.deepEqual(learnHabit(mixed, actual, audit, opts), learnHabit(frames, actual, audit), id);
    assert.deepEqual(
      learnVerifiedMemory(mixed, actual, audit, opts),
      learnVerifiedMemory(frames, actual, audit),
      id
    );
  }
});

test('预测请求和输出只包含截点已可见的控件与版本', async () => {
  const { frames } = primaryCases.find(c => c.id === 'revised');
  const initial = prepare(frames.slice(0, -1)),
    latest = prepare(frames);
  const opts = { asOf: initial.last.available_at };
  const call = async payload => {
    assert.deepEqual(payload, initial.payload);
    return { model: 'offline', proposal: { task: 'place_lookup', intent: 'check_route', actions: ['r1'] } };
  };
  const { output } = await predict(frames, [], call, opts);
  assert.equal(output.as_of, initial.last.available_at);
  assert.equal(output.revision, initial.last.revision);
  assert.equal(output.next_actions[0].target_id, 'r1');
  assert.ok(latest.last.revision > initial.last.revision);
  assert.deepEqual(prepare(frames.toReversed(), [], { asOf: latest.last.available_at }), latest);
  for (const asOf of [null, 'invalid', shift(frames[0].available_at, -1)])
    assert.throws(() => prepare(frames, [], { asOf }), /截点/);
});

test('回读带点击时间的历史也拒绝非法日期和越界记录', () => {
  const { frames, actual, audit } = rows[0];
  const sample = learnVerifiedMemory(frames, actual, audit);
  const current = prepare(
    frames.map(f => ({
      ...f,
      session: 'later',
      event_at: shift(f.event_at, 86400000),
      available_at: shift(f.available_at, 86400000)
    }))
  );
  const read = tap_at => eligibleHistory(current, [{ ...sample, tap_at }]).records.length;
  assert.equal(read(audit.tap_at), 1);
  assert.equal(read(sample.observed_at), 0);
  assert.equal(read(sample.verified_at), 0);
  const opportunity = [
    { ...frames.at(-1), event_at: '2026-03-01T00:00:00Z', available_at: '2026-03-01T00:00:00Z' }
  ];
  const receipt = { ...audit, tap_at: '2026-02-29T00:00:01Z', verified_at: '2026-03-01T00:00:02Z' };
  assert.equal(learnHabit(opportunity, actual, receipt), null);
});
