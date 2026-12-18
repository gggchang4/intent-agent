import assert from 'node:assert/strict';
import test from 'node:test';
import {fitSwitchTime, switchGaps} from './switch-time.mjs';
import {evaluateSwitchTime} from '../evaluation/switch-time.mjs';

const open = (app, t, s = 0) => ({app, t, s});
const user = (user, ...pairs) => ({
  user, events:pairs.flatMap(([app,seconds],s) => [
    open(app,s*100000,s), open('exit',s*100000 + seconds*1000,s)
  ])
});
const close = (actual, expected) => assert.ok(Math.abs(actual-expected) < 1e-12);

test('switch intervals use the first opening and never bridge a user or session boundary', () => {
  const events = [
    open('x',0), open('x',0), open('x',5), open('y',9), open('x',11),
    open('y',12,1), open('z',20,2)
  ];
  assert.deepEqual([...switchGaps(events)], [{app:'x',gapMs:9},{app:'y',gapMs:2}]);
  assert.equal(fitSwitchTime([{events:[open('x',0)]},{events:[open('y',8)]}]).predictGlobal(), null);
  assert.throws(() => [...switchGaps([open('x',5),open('y',5)])], /Unordered/);
  assert.throws(() => [...switchGaps([open('x',1),open('x',5),open('y',4)])], /Unordered/);
  assert.throws(() => [...switchGaps([{app:'x',t:1}])], /Invalid/);
  const max = Number.MAX_SAFE_INTEGER;
  assert.throws(() => [...switchGaps([open('x',-max),open('y',max)])], /Invalid switch interval/);
  for (const s of [' ',1.5]) {
    assert.deepEqual([...switchGaps([open('x',1,s),open('y',2,s)])], [{app:'x',gapMs:1}]);
  }
});

test('切换时间包含桌面等待，锁屏、熄屏、长浮层与会话末尾没有跨段真值',()=>{
  const events=[open('home',0),open('A',1),open('home',2),open('A',4000),open('B',7000),
    open('system_overlay',8000),open('C',13000),open('home',13001),open('locked',13002),
    open('D',13003),open('screen_off',13004),open('E',13005),open('system',13006),
    open('system_overlay',17000),open('F',18007),open('home',18008),open('G',18009,2)];
  assert.deepEqual([...switchGaps(events)],[{app:'A',gapMs:6999},{app:'B',gapMs:6000}]);
  const model=fitSwitchTime([{events}]);
  assert.equal(model.predict({app:'home'}),null);
  assert.equal(model.predict({app:'A',ageMs:6000}).median_remaining_ms,999);
});

test('conditional CDF excludes completed gaps, includes the right endpoint, and conditions the same smoothed distribution', () => {
  const model = fitSwitchTime([user('train',['x',5],['x',15],['y',10],['y',30])], {priorStrength:2});
  const start = model.predict({app:'x'});
  assert.deepEqual(start, {
    given_next_in_session:true, age_ms:0, app_support:2, global_support:4,
    cdf:[{seconds:5,probability:.375},{seconds:15,probability:.875},
      {seconds:30,probability:1},{seconds:60,probability:1}],
    median_remaining_ms:10000
  });
  const later = model.predict({app:'x',ageMs:5000,horizonsSec:[5,10,25]});
  assert.equal(later.app_support, 1);
  assert.equal(later.global_support, 3);
  assert.equal(later.median_remaining_ms, 10000);
  assert.deepEqual(later.cdf.map(row => row.probability), [.2,.8,1]);
  const [f5,f15] = start.cdf.map(row => row.probability);
  close(later.cdf[1].probability, (f15-f5)/(1-f5));
  assert.deepEqual(model.predict({app:'unseen'}), model.predictGlobal());
  assert.deepEqual(model.predict({app:'x',ageMs:15000}), model.predictGlobal({ageMs:15000}));
  assert.equal(model.predict({app:'y',ageMs:30000}), null);
  assert.equal(fitSwitchTime([]).predict({app:'x'}), null);
});

test('forecast options are validated and the fitted distribution is immutable across calls', () => {
  const horizonsSec = [2,4], train = [user('train',['x',4])];
  const model = fitSwitchTime(train, {horizonsSec});
  horizonsSec[0] = 1;
  train[0].events[1].t = 10;
  model.predictGlobal().cdf[0].probability = 1;
  assert.deepEqual(model.predict({app:'x'}).cdf, [{seconds:2,probability:0},{seconds:4,probability:1}]);
  assert.throws(() => model.predict({app:''}), /app/);
  for (const ageMs of [-1, NaN, 1.5]) assert.throws(() => model.predictGlobal({ageMs}), /ageMs/);
  for (const invalid of [[],[0],[5,5],[10,2],['2'],[Infinity]]) {
    assert.throws(() => model.predictGlobal({horizonsSec:invalid}), /horizons/);
  }
  assert.throws(() => fitSwitchTime([], {priorStrength:0}), /strength/);
});

test('held-out Brier and MAE compare the same eligible switches and include fallback forecasts', () => {
  const groups = {
    train:[user('train',['x',5],['y',15],['y',30])],
    dev:[user('dev',['x',30])],
    test:[user('test',['x',5],['y',30],['new',15]), {user:'last',events:[open('x',7)]}]
  };
  const options = {priorStrength:3,agesMs:[0,15000]};
  const {dev,test:[initial,later]} = evaluateSwitchTime(groups, options);
  assert.equal(initial.n, 3);
  assert.equal(initial.users, 1);
  assert.equal(initial.coverage, 1);
  assert.equal(initial.app_supported, 2);
  assert.equal(initial.mae_ms.global, 25000/3);
  assert.equal(initial.mae_ms.by_app, 5000);
  close(initial.brier[0].global, 2/9);
  close(initial.brier[0].by_app, (.25+.04+1/9)/3);
  assert.equal(later.n, 1);
  assert.equal(later.mae_ms.by_app, 0);
  assert.equal(dev[1].app_supported, 0);
  assert.deepEqual(evaluateSwitchTime({...groups,dev:[]}, options).test, [initial,later]);
  assert.throws(() => evaluateSwitchTime({...groups,test:groups.train}), /duplicate user/);
});

test('no supported training gap means zero coverage, never a zero-loss or a negative example', () => {
  const {test:[unsupported,none]} = evaluateSwitchTime({
    train:[user('train',['x',5])], dev:[], test:[user('test',['x',20])]
  }, {agesMs:[5000,20000]});
  assert.equal(unsupported.n, 1);
  assert.equal(unsupported.coverage, 0);
  assert.equal(unsupported.mae_ms, null);
  assert.deepEqual(unsupported.brier, []);
  assert.equal(none.n, 0);
  assert.equal(none.coverage, null);
});

test('personal replay needs a known entry time and 20 completed gaps from earlier sessions of this user', () => {
  const earlier = Array.from({length:21}, (_,i) =>
    open(i%2 ? 'y' : 'x', Math.floor(i/2)*15000 + i%2*5000));
  const current = [open('x',200000,5000),open('y',205000,5000),open('x',215000,5000)];
  const score = test => evaluateSwitchTime({train:[],dev:[],test}).personal.test;
  const result = score([{user:'ready',events:[...earlier,...current]},
    {user:'cold',events:[...earlier.slice(1),...current]}]);
  assert.equal(result.n, 43);
  assert.equal(result.known_age, 39);
  assert.equal(result.covered_users, 1);
  assert.equal(result.covered, 1);
  assert.equal(result.coverage, 1/43);
  assert.equal(result.coverage_known_age, 1/39);
  close(result.brier[0].global, .25);
  close(result.brier[0].by_app, 1/9);
  assert.equal(result.mae_ms.by_app, 0);
  const expired = Array.from({length:4096}, (_,i) => open('x',160000+i,i+1));
  assert.equal(score([{user:'stale',events:[...earlier,...expired,...current]}]).covered, 0);
});
