import assert from 'node:assert/strict';
import test from 'node:test';
import {auditDestinations,destinationAudit} from './destination-audit.mjs';

function trace(user,...sessions) {
  let t = 0;
  const events = sessions.flatMap((apps,s) => Array.from(apps,app => ({
    app,s,t:++t*1000,
    get y() { throw Error('Labels do not belong in app replay'); },
    get context() { throw Error('Unexpected side information'); }
  })));
  return {user,events};
}

const train = [trace('train','ABCDE')];

test('跨会话保留 MRU，首个切换不归为直接返回或第三款应用',() => {
  const result = auditDestinations(train,[trace('u','ABA','CAD','BAZ')]);
  assert.equal(result.all.n,6);
  assert.equal(result.nonReturn.n,2);
  assert.equal(result.first.n,3);
  assert.equal(result.first.mru.second,1);
  assert.equal(result.first.mru.third,1);
  assert.equal(result.first.mru.unseen,1);
  assert.deepEqual(result.first.modes.conditional,result.first.modes.v6);
  assert.equal(result.returning.n,1);
  assert.equal(result.returning.mru.second,1);
  assert.deepEqual(result.returning.modes.direct,{top1:1,top3:1});
  assert.deepEqual(result.returning.modes.conditional,{top1:0,top3:0});
  assert.equal(result.third.n,2);
  assert.equal(result.third.unseenPersonal,2);
  assert.equal(result.third.unseenTrain,1);
  assert.equal(result.third.outsideCatalog,1);
  assert.equal(result.third.modes.local.top3,0);
  assert.equal(result.third.modes.conditional.top3,1);
});

test('目标在揭晓前不计入个人候选，MRU 排名按不同应用去重，个人之间不共享',() => {
  const result = auditDestinations(train,[trace('u','ABCABC'),trace('v','ABC')]);
  assert.equal(result.third.n,5);
  assert.equal(result.thirdSeen.n,3);
  assert.equal(result.third.mru.third,3);
  assert.equal(result.third.mru.unseen,2);
  assert.equal(result.third.modes.localConditional.top1,3);
  assert.equal(result.conditional.local.hasAlternative,3);
  assert.equal(result.conditional.local.firstNovel,0);
  assert.equal(result.conditional.full.firstNovel,0);
});

test('条件首选在原 Top3 内，条件第三名增量按已有候选去重，成本包含真实返回',() => {
  const {first,third,returning,conditional} = auditDestinations(train,[
    trace('u','ABACDEABCDECAB','ACBABEDCA','AB')
  ]);
  assert.ok(first.n > 0 && third.n > 0 && returning.n > 0);
  for (const [key,baseline,alternative] of [
    ['full','v6','conditional'],['local','local','localConditional']
  ]) {
    const row = conditional[key];
    assert.equal(row.n,third.n+returning.n);
    assert.equal(row.firstNovel,0);
    for (const k of [1,3]) {
      const metric = 'top'+k;
      const delta = row['replaceTop'+k];
      assert.equal(delta.loss,returning.modes[baseline][metric]);
      assert.equal(delta.gain,third.modes[alternative][metric]-third.modes[baseline][metric]);
    }
    assert.equal(row.beyondTop3.hits,row.replaceTop3.gain);
    assert.ok(row.beyondTop3.added <= row.rankedATop3);
    for (const field of ['added','hits']) {
      assert.ok(row.beyondTop3OutsideRecent[field] <= row.beyondTop3Outside[field]);
      assert.ok(row.beyondTop3Outside[field] <= row.beyondTop3[field]);
    }
  }
  assert.equal(conditional.full.beyondTop3.added,conditional.full.rankedATop3);
});

test('审计合并重复访问，拒绝重复用户和未知划分',() => {
  assert.throws(() => auditDestinations(train,train),/duplicate user/);
  const repeated=trace('u',['A','home','A','A','B','C']);
  assert.equal(auditDestinations(train,[repeated]).all.n,2);
  assert.equal(auditDestinations(train,[trace('u','AA')]).all.n,0);
  assert.throws(() => destinationAudit('train'),/split/);
});
