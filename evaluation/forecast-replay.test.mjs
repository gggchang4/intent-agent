import assert from 'node:assert/strict';
import test from 'node:test';
import {appSwitches,v6Switches} from './forecast-replay.mjs';

const trace = (user,...sessions) => ({user,events:sessions.flatMap((apps,s) =>
  Array.from(apps,(app,i) => ({app,s,t:s*100+i,get y() { throw Error('label leak'); }})))});

test('LSApp 先给上一条预测计分，首个切换没有上一应用，跨会话保留个人历史',() => {
  const seen = [];
  const rows = appSwitches([trace('u','ABA','CD'),trace('v','ABC')],() => {
    let n = 0;
    return event => { seen.push(event.app); return ++n; };
  });
  const first = rows.next().value;
  assert.deepEqual(seen,['A']);
  assert.deepEqual([first,...rows].map(r => [r.user,r.context,r.from,r.y,r.group]),[
    ['u',1,null,'B','start'],['u',2,'A','A','returning'],['u',4,null,'D','start'],
    ['v',1,null,'B','start'],['v',2,'A','C','third']
  ]);
  assert.deepEqual(seen,[...'ABACDABC']);
});

test('V6 频率提名在最近三款之外按首次出现顺序打破平局，历史截点独立',() => {
  const users = [trace('u','ED','ABCX'),trace('v','YX')];
  const rows = [...v6Switches([],users)];
  const {context} = rows.find(row => row.y === 'X' && row.user === 'u');
  assert.deepEqual(context.mru,[...'CBADE']);
  assert.equal(context.frequency,'E');
  assert.equal(context.direct[0],'B');
  assert.deepEqual(rows.at(-1).context.mru,['Y']);
  assert.deepEqual(rows.at(-1).context.local.destinations,[]);
});
