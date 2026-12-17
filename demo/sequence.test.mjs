import test from 'node:test';
import assert from 'node:assert/strict';
import {intentEngine} from './sequence-engine.mjs';
import {fitRecognizer, jointStream} from './joint.mjs';
import {population} from './sequence.mjs';
import policies from './joint-policy.json' with {type:'json'};
import ranking from './next-policy.json' with {type:'json'};

const events = Array.from({length:24}, (_, i) => ({
  app: 'app@' + (i % 3), t: i * 60_000, s: Math.floor(i / 12), y: 'topic@' + (i % 4)
}));
const training = [{events}];
const config = {...policies.act2, next: ranking.act2};

test('调用方修改原参数或返回候选，不影响当前会话、新用户和重置结果', () => {
  const options = structuredClone(config);
  const service = intentEngine('act2', training, options);
  const first = service.openUser();
  const expected = intentEngine('act2', training, config).openUser();
  options.width = 1;
  options.next.recent = 0;
  const second = service.openUser();
  for (const event of events) {
    const output = first.advance(event);
    assert.deepEqual(output, expected.advance(event));
    assert.deepEqual(second.advance(event), output);
    output.current[0].score = NaN;
    output.next.length = 0;
  }
  first.reset();
  expected.reset();
  for (const event of events) assert.deepEqual(first.advance(event), expected.advance(event));
});

test('拒绝异常观测、重复时点和无效固定分布后，仍能从原截点继续', () => {
  const stream = jointStream(fitRecognizer(training), config);
  stream.advance(events[0]);
  const clean = stream.fork();
  for (const event of [null, events[0], ...[{s:NaN}, {s:Infinity}, {t:NaN}, {app:' '}]
    .map(changes => ({...events[1], ...changes}))]) {
    assert.throws(() => stream.advance(event), /Expected an app|ordered observation/);
  }
  const entry = {label:events[0].y, score:.3};
  for (const scores of [[null], [entry, entry], [{...entry, score:NaN}], [{...entry, label:'unknown'}]]) {
    assert.throws(() => stream.holdCurrent(events[1], scores), /invalid estimate|invalid mass/);
  }
  for (const event of events.slice(1)) assert.deepEqual(stream.advance(event), clean.advance(event));
});

test('无效宽度、衰减和权重在创建会话前报出具体字段', () => {
  for (const [key, value] of [['width',0], ['width',2.5], ['decay',NaN], ['anchor',1.5]]) {
    assert.throws(() => intentEngine('act2', training, {...config, [key]:value}), new RegExp(key));
  }
  for (const [key, value] of [['halfLife',0], ['recent',Infinity], ['hourRadius',-1]]) {
    const next = {...config.next, [key]:value};
    assert.throws(() => intentEngine('act2', training, {...config,next}), new RegExp(key));
  }
});

test('未知上下文共用群体回退，但排除项和返回数组逐次独立', () => {
  const prior = population(['a', 'b', 'c', 'd', 'a'].map(y => ({key:'known', y})));
  const first = prior({key:'unknown1', exclude:'a'});
  assert.deepEqual(first.top, ['b','c','d']);
  first.top.length = 0;
  assert.deepEqual(prior({key:'unknown2', exclude:'b'}).top, ['a','c','d']);
  assert.deepEqual(prior({key:'unknown1'}).top, ['a','b','c']);
});
