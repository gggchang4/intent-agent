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

test('训练与回放按首次访问给目标，先断会话，保留未命中和首次访问',()=>{
  const apps=['A','home','A','system','B','home','C','screen_off','A','home','B','home','A'];
  const events=apps.map((app,t)=>({app,t,s:t<10?1:2,get y(){throw Error('label leak')}}));
  const opened=[];
  const rows=[...appSwitches([{user:'u',events}],()=>({app,t})=>{opened.push(t);return app;})];
  assert.deepEqual(opened,[0,4,6,8,10,12]);
  assert.deepEqual(rows.map(r=>[r.context,r.y,r.group]),[
    ['A','B','start'],['B','C','third'],['B','A','start']]);
  const projected=opened.map(t=>({app:apps[t],t,s:t<8?1:t<10?2:3}));
  const run=events=>[...v6Switches([{events}],[{user:'u',events}])];
  assert.deepEqual(run(events),run(projected));
});
