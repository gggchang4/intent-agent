import test from 'node:test';
import assert from 'node:assert/strict';
import { predict, forecast } from './engine.mjs';
import { toAgent2, readAgent2 } from './agent2.mjs';
import { cases } from '../evaluation/dependency-cases.mjs';
import { allFeatures } from './semantic-options.mjs';
import { score, summarize } from './score.mjs';
import { primaryCases } from './cases.mjs';

const { frames, installedApps, appProfiles } = cases()[0];
const modes = [undefined, false, 'dependency', 'shadow', 'llm_final', 'grounded'];
const result = {
  model: 'fixture',
  proposal: {
    task: 'message_review',
    intent: 'check_messages',
    evidence: [frames.at(-1).seq],
    task_support: 'supported',
    intent_support: 'inferred',
    actions: []
  }
};
const gate = { enabled: true, nowMs: 1, deadlineMs: 10 };

test('隔离适配器协议错误和编程错误，拒绝旧会话、旧截点及错账号的预组装包', async () => {
  const snapshot = (await predict(frames, [], async () => result)).output;
  const invalid = [
    {},
    { ...snapshot, session: 'other' },
    { ...snapshot, as_of: 'stale' },
    { ...snapshot, observed: { ...snapshot.observed, user_ref: 'other' } },
    { ...snapshot, next_actions: [null] },
    { ...snapshot, current_task: { evidence: [-100] } }
  ];
  for (const output of invalid) {
    const run = await predict(frames, [], async () => ({ model: 'fixture', output }));
    assert.equal(run.error, 'malformed');
    assert.deepEqual(run.output, forecast(frames));
  }
  const bug = new ReferenceError('missing binding');
  await assert.rejects(
    predict(frames, [], async () => {
      throw bug;
    }),
    bug
  );
  await assert.rejects(predict(frames, [], null), /适配器/);
});

test('增强语义可独立使用统计排名，旧 grounded 与显式组合等价', async () => {
  const params = { installedApps, appProfiles, semanticMode: 'enhanced' };
  const requests = [];
  const call = async (payload, features) => {
    requests.push({ payload, features });
    return {
      ...result,
      proposal: { ...result.proposal, destination: { order: payload.app_choices?.slice(0, 3).map(c => c.id) } }
    };
  };
  for (const semanticFusion of [undefined, false]) {
    const run = await predict(frames, [], call, { ...params, semanticFusion });
    assert.equal(run.ranking, undefined);
    assert.equal(requests.at(-1).payload.app_prior, undefined);
    assert.equal(requests.at(-1).payload.app_choices, undefined);
    assert.deepEqual(requests.at(-1).features, allFeatures);
    assert.deepEqual(run.output.foreground_forecast, forecast(frames, params).foreground_forecast);
    assert.equal(toAgent2(run.output).semantic.recognition.task.status, 'supported');
  }
  const a = await predict(frames, [], call, { ...params, semanticFusion: 'llm_final' });
  const b = await predict(frames, [], call, { installedApps, appProfiles, semanticFusion: 'grounded' });
  assert.deepEqual(requests.at(-1), requests.at(-2));
  assert.deepEqual(a.output, b.output);
  assert.deepEqual(a.ranking, b.ranking);
  assert.equal(requests.length, 4);
});

test('所有策略在无、单个和多个候选下统一处理超时与连接故障，保持可用的本地快照', async () => {
  for (const semanticFusion of modes) {
    for (const apps of [[], ['single'], installedApps]) {
      const opts = { semanticFusion, installedApps: apps };
      const prior = forecast(frames, opts);
      for (const [failure, expected] of [
        [new DOMException('late', 'TimeoutError'), 'timeout'],
        [new TypeError('private data'), 'unavailable']
      ]) {
        let calls = 0;
        const run = await predict(
          frames,
          [],
          async () => {
            calls++;
            throw failure;
          },
          opts
        );
        assert.equal(calls, 1);
        assert.equal(run.error, expected);
        assert.equal(run.retryable, true);
        assert.equal(run.model, null);
        assert.doesNotMatch(JSON.stringify(run), /private data/);
        assert.deepEqual(toAgent2(run.output).semantic, toAgent2(prior).semantic);
        assert.deepEqual(run.output.foreground_forecast?.destinations, prior.foreground_forecast?.destinations);
        if (run.dependency) assert.equal(run.dependency.reason, expected);
      }
    }
  }
});

test('局部成功可保留合法应用顺序，整体坏回复回退，输入错误不走回退', async t => {
  const broken = t.mock.fn(async () => ({ model: 'fixture', proposal: { bad: true } }));
  for (const semanticFusion of modes) {
    const run = await predict(frames, [], broken, { semanticFusion, installedApps });
    assert.equal(run.error, 'malformed');
    assert.equal(run.retryable, false);
    assert.equal(run.output.foreground_forecast.candidate_count, installedApps.length - 1);
  }
  for (const invalid of [
    { timeoutMs: 0 },
    { timeoutMs: '1' },
    { semanticMode: 'surprise' },
    { semanticFusion: 'mistake' }
  ]) {
    await assert.rejects(predict(frames, [], broken, invalid));
  }
  await assert.rejects(predict([], [], broken), /轨迹/);
  assert.equal(broken.mock.callCount(), modes.length);
});

test('本地结果先交付一次，调用方修改原始轨迹、配置和初始结果不能改写最终结果', async () => {
  for (const semanticFusion of modes) {
    const log = structuredClone(frames);
    const pending = Promise.withResolvers();
    const order = [];
    const opts = {
      installedApps,
      semanticFusion,
      onForecast(packet) {
        order.push('local');
        assert.deepEqual(packet, forecast(frames, { installedApps }));
        packet.foreground_forecast.destinations.length = 0;
      }
    };
    const final = predict(
      log,
      [],
      () => {
        order.push('model');
        return pending.promise;
      },
      opts
    );
    assert.deepEqual(order, ['local', 'model']);
    log.at(-1).current_view.id = 'late';
    log.at(-1).revision++;
    opts.semanticFusion = 'shadow';
    pending.resolve(result);
    const run = await final;
    assert.equal(run.output.revision, frames.at(-1).revision);
    assert.ok(run.output.foreground_forecast.destinations.length);
    assert.equal(
      run.dependency?.mode,
      ['dependency', 'shadow'].includes(semanticFusion) ? semanticFusion : undefined
    );
    assert.equal(readAgent2(toAgent2(run.output), log.at(-1), gate), null);
    assert.ok(readAgent2(toAgent2(run.output), frames.at(-1), gate));
  }
});

test('截止时主动中止模型，忽略未响应取消的适配器，晚到回复不覆盖输出', async () => {
  let signal;
  const late = Promise.withResolvers();
  const run = await predict(
    frames,
    [],
    (_, __, s) => {
      signal = s;
      return late.promise;
    },
    { timeoutMs: 50 }
  );
  assert.equal(signal.aborted, true);
  assert.equal(run.error, 'timeout');
  const snapshot = structuredClone(run.output);
  late.resolve(result);
  await Promise.resolve();
  assert.deepEqual(run.output, snapshot);
  assert.deepEqual(run.output, forecast(frames));
});

test('取消前后均不再交付模型结果，取消不触发自动重试', async t => {
  const controller = new AbortController();
  const signal = controller.signal;
  const call = t.mock.fn(() => new Promise(() => {}));
  const pending = predict(frames, [], call, { signal });
  controller.abort();
  for (const run of [await pending, await predict(frames, [], call, { signal })]) {
    assert.equal(run.error, 'cancelled');
    assert.equal(run.retryable, false);
    assert.deepEqual(run.output, forecast(frames));
  }
  assert.equal(call.mock.callCount(), 1);
});

test('模型不可用但得到统计结果的请求仍计入语义评测失败', async () => {
  const row = primaryCases[0];
  const run = await predict(row.frames, row.memory, async () => {
    throw new TypeError('offline');
  });
  const sample = { ...row, ...run };
  sample.scores = score(sample);
  assert.equal(sample.scores.task, false);
  assert.equal(summarize([sample]).failed, 1);
});
