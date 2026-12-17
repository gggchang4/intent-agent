import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {fitRecognizer,jointStream,observe} from '../demo/joint.mjs';
import {population} from '../demo/sequence.mjs';
import {pairs,hash} from './benchmark.mjs';

const id='fingertip';
const sample=(seed,n=28)=>({user:'u'+seed,events:Array.from({length:n},(_,i)=>({
  t:1000+i*120000,s:1,app:'app'+((i*3+seed)%5),y:'y'+((i*7+((i+seed)%6)**2)%11)
}))});
const config={appStrength:3,local:6,width:4,power:.55,confidence:0,anchor:.5,strength:1,decay:1};

test('没有联合策略或旧评测结果也能加载旧版评测，在合成开发集选参并回放',async t=>{
  const bytes=Buffer.from(Array.from({length:10},(_,i)=>JSON.stringify(sample(i,10))).join('\n')+'\n');
  const unavailable=p=>/(?:^|[\\/])(?:joint-policy|results)\.json$/.test(String(p));
  const hooks=registerHooks({resolve(path,context,next){
    assert.ok(!unavailable(path),'unexpected import '+path);
    return next(path,context);
  }});
  const read=fs.readFileSync;
  t.mock.method(fs,'readFileSync',(path,...args)=>{
    assert.ok(!unavailable(path),'unexpected read '+path);
    if(String(path).endsWith('/cache/fingertip.jsonl'))return bytes;
    if(String(path).endsWith('/cache/manifest.json'))return JSON.stringify({datasets:{[id]:{sha256:hash(bytes)}}});
    return read(path,...args);
  });
  syncBuiltinESMExports();
  try {
    await import('./run.mjs');
    const {fitDev}=await import('./joint-fit.mjs');
    const {setup,replaySix}=await import('./joint-benchmark.mjs');
    const {intentEngine}=await import('../demo/sequence-engine.mjs');
    const env=setup(id,'dev');
    assert.equal(env.train.length,6);
    assert.equal(env.users.length,2);
    const {selected}=fitDev(env);
    assert.ok(selected);
    const {rows}=replaySix(env,selected);
    assert.equal(rows.length,18);
    const first=intentEngine(id,env.train,selected).openUser().advance(env.users[0].events[0]);
    assert.deepEqual(first.next.map(x=>x.label),rows[0].joint.next);
  } finally {
    hooks.deregister();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

const labels=prediction=>({
  current:prediction.current.slice(0,3).map(x=>x.label),next:prediction.next.map(x=>x.label)
});

for(const width of [4,8])test('显式参数贯穿在线、无记忆和反向对照，固定完整 '+width+' 项后验',async()=>{
  const {intentEngine}=await import('../demo/sequence-engine.mjs');
  const {replaySix}=await import('./joint-benchmark.mjs');
  const cfg={...config,width},train=[sample(1,90),sample(2,90)],user=sample(3);
  const model=fitRecognizer(train),prior=population(train.flatMap(u=>[...pairs(id,u.events)]));
  const {rows}=replaySix({id,users:[user],model,prior},cfg);
  const service=intentEngine(id,train,cfg).openUser();
  const gold=jointStream(model,cfg),live=jointStream(model,cfg);
  const independent=jointStream(model,{...cfg,personal:false});
  let affectedByTruncation=false,affectedByMemory=false;
  for(const row of rows){
    const event=user.events[row.i],o=observe(event);
    const {current}=gold.fork().advance(o);
    assert.equal(current.length,width);
    const full=labels(live.fork().holdCurrent(o,current));
    const truncated=labels(live.fork().holdCurrent(o,current.slice(0,3)));
    assert.deepEqual(row.reversed,full);
    assert.deepEqual(row.reversed.current,row.jointTeacher.current);
    assert.deepEqual(row.joint,labels(live.advance(o)));
    assert.deepEqual(row.joint,labels(service.advance(o)));
    assert.deepEqual(row.noMemory,labels(independent.advance(o)));
    affectedByTruncation ||= full.next.join()!==truncated.next.join();
    affectedByMemory ||= row.joint.next.join()!==row.noMemory.next.join();
    gold.confirm(o,event.y);
  }
  assert.ok(affectedByTruncation&&affectedByMemory);
});
