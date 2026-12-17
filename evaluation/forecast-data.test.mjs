import test from 'node:test';
import assert from 'node:assert/strict';
import {forecastData} from './forecast-data.mjs';
import {assign,hash} from './benchmark.mjs';

function cache(id,text,sha256 = hash(text)) {
  return url => {
    if (url.pathname.endsWith('/manifest.json')) return JSON.stringify({datasets:{[id]:{sha256}}});
    assert.ok(url.pathname.endsWith('/'+id+'.jsonl'));
    return Buffer.from(text);
  };
}

test('只解析训练与指定划分的轨迹，保持用户顺序与 Act2 的 OOD 边界',() => {
  for (const id of ['lsapp','fingertip','act2']) {
    const rows = Array.from({length:10},(_,i) => ({
      user:'用户'+i,split:id==='act2' && i===5 ? 'ood' : null,events:[{app:'应用'+i,t:i}]
    }));
    const plan = assign(id,rows);
    for (const split of ['dev','test']) {
      const sample = key => rows.filter(r => plan.get(r.user) === key);
      const hidden = split === 'dev' ? 'test' : 'dev';
      assert.ok(sample(hidden).length);
      const text = rows.map(r => plan.get(r.user) !== hidden ? JSON.stringify(r) :
        JSON.stringify(r).replace(/"events":.*/,'"events":UNREADABLE}')).join('\r\n');
      const data = forecastData(id,split,cache(id,text));
      assert.equal(data.sourceHash,hash(text));
      assert.deepEqual(data.train,sample('train'));
      assert.deepEqual(data.users,sample(split));
      if (id === 'act2') assert.equal(data.users.some(r => r.split === 'ood'),split === 'test');
    }
  }
});

test('缓存摘要校验覆盖末尾换行，先于载入轨迹',() => {
  const line = '{"user":"u","events":[]}';
  assert.throws(() => forecastData('lsapp','dev',cache('lsapp',line+'\n',hash(line))),/Dataset changed/);
  assert.throws(() => forecastData('lsapp','dev',cache('lsapp','{}')),/Missing event list/);
  assert.throws(() => forecastData('lsapp','dev',cache('lsapp',line+'\n'+line)),/duplicate user/);
  assert.throws(() => forecastData('lsapp','train'),/split/);
  assert.throws(() => forecastData('../lsapp','dev'),/task/);
});
