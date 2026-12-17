import test from 'node:test';
import assert from 'node:assert/strict';
import {intentEngine} from '../demo/sequence-engine.mjs';
import {userSequence,population} from '../demo/sequence.mjs';
import {fitRecognizer,jointStream,observe} from '../demo/joint.mjs';
import policies from '../demo/joint-policy.json' with {type:'json'};
import {pairs} from './benchmark.mjs';
import {replaySix,names,measure} from './joint-benchmark.mjs';

const config=policies.fingertip;
const build=(n=100,user='u')=>({user,events:Array.from({length:n},(_,i)=>({
  t:i*120000+100, s:1, app:['e','x','z','e'][i%4],y:['food','read','walk','read','food','read'][i%6]}))});
const train=[build(),build(70,'v')],model=fitRecognizer(train);
const makeEnv=users=>({id:'fingertip',users,model,
  prior:population(train.flatMap(u=>[...pairs('fingertip',u.events)]))});
const run=(...users)=>replaySix(makeEnv(users),config).rows;

test('在线分支完全忽略标签和事后上下文，确认与替换接口不向调用方开放',()=>{
  const svc=intentEngine('fingertip',train),a=svc.openUser(),b=svc.openUser();
  assert.deepEqual(Object.keys(a).sort(),['advance','reset']);
  for(const event of build(40).events){
    assert.deepEqual(a.advance(event),b.advance({...observe(event),
      get y(){throw Error('leaked target')},get context(){throw Error('leaked context')}}));
  }
  a.reset();
  const first=build().events[0];
  assert.deepEqual(a.advance(first),svc.openUser().advance(first));
  assert.throws(()=>a.advance(first),/ordered/);
  assert.throws(()=>a.advance({app:'x',s:1,t:NaN}));
  assert.throws(()=>intentEngine('lsapp',train));
});
test('后续的应用、时间及意图不能影响当前和下一步候选',()=>{
  const u=build(15),v=structuredClone(u);
  for(const r of v.events.slice(8)){r.t+=1e7;r.y='unseen';r.app='app-new'}
  const a=run(u),b=run(v);
  for(let i=0;i<8;i++)for(const mode of names)assert.deepEqual(a[i][mode],b[i][mode]);
});
test('打乱所有真值，两个闭环预测不变，真值对照发生改变',()=>{
  const u=build(30),v=structuredClone(u);
  for(const r of v.events)r.y='altered';
  const a=run(u),b=run(v);
  for(let i=0;i<a.length;i++)for(const k of ['hard','joint','independent'])
    assert.deepEqual(a[i][k],b[i][k]);
  assert.notDeepEqual(a[4].oracle,b[4].oracle);
  assert.deepEqual(a[0].jointTeacher,a[0].joint);
  assert.deepEqual(a[0].teacher,a[0].hard);
});
test('当前真值不进入只知道过去的分支，当前分布固定时仍可隔离检索变化',()=>{
  const u=build(25),v=structuredClone(u);
  v.events[11].y='changed';
  const a=run(u),b=run(v);
  for(const mode of ['teacher','jointTeacher','frozen','joint'])assert.deepEqual(a[11][mode],b[11][mode]);
  assert.notDeepEqual(a[11].oracle,b[11].oracle);
  for(const r of a)assert.deepEqual(r.frozen.current,r.joint.current);
});
test('在线用户逐人隔离，断开会话时不跨段连边',()=>{
  const u=build(9),v=build(21,'user2');
  for(const e of v.events.slice(9))e.s=2;
  assert.deepEqual(run(u,v).slice(8),run(v));
  assert.equal(run(v).length,19);
  assert.deepEqual(run(v)[8].joint.current,run({user:'q',events:v.events.slice(9)})[0].joint.current);
});
test('历史分叉不串写，固定后验与原始分支一致，分数有效',()=>{
  const stream=jointStream(model,config);
  for(const e of build(18).events){
    const prior=stream.fork(),current=stream.advance(e);
    assert.deepEqual(current,prior.fork().holdCurrent(e,current.current));
    prior.fork().confirm(e,'future-branch');
    assert.deepEqual(prior.advance(e),current);
    for(const list of [current.current,current.next]){
      assert.ok(list.every(x=>x.score>0&&x.score<=1));
      assert.equal(new Set(list.map(x=>x.label)).size,list.length);
      assert.ok(list.reduce((s,v)=>s+v.score,0)<=1+1e-8);
    }
  }
  const s=userSequence(makeEnv([]).prior);
  s.observe({key:'a'},'x');
  const clone=s.fork();
  clone.observe({key:'a'},'y');
  assert.equal(s.propose({key:'a'}).evidence.total,1);
  assert.equal(clone.propose({key:'a'}).evidence.total,2);
});
test('深度实验固定分母，恰有 50 条历史时替换 50 条等于完整闭环',()=>{
  const {rows,depth,impulse}=replaySix(makeEnv([build(52)]),config,{withDepth:true});
  assert.deepEqual(depth.map(d=>d.k),[0,1,5,20,50,'all']);
  assert.ok(depth.every(d=>d.n===1));
  for(const k of ['hard','joint'])assert.equal(depth[4][k],depth[5][k]);
  assert.equal(depth[0].joint,measure(rows.slice(50),'jointTeacher').top1);
  assert.equal(depth[0].hard,measure(rows.slice(50),'teacher').top1);
  assert.deepEqual(impulse.map(r=>r.h),[1,5,20,50]);
});
test('孤立误判使用同一批错例，各后续截点独立观察',()=>{
  const u=build(62);
  for(const e of u.events)e.y='novel';
  const {impulse}=replaySix(makeEnv([u]),config,{withDepth:true});
  assert.equal(impulse[0].n,11);
  for(const p of impulse){
    assert.equal(p.n,11);
    for(const mode of ['hard','joint'])assert.ok(p[mode].gain+p[mode].loss<=p[mode].changed&&p[mode].changed<=p.n);
  }
});

test('无区分度的候选不会在连续 300 次观察中把平票首选写成习惯',()=>{
  const uniform=fitRecognizer(Array.from({length:40},(_,i)=>({
    events:[{app:'training',t:1,s:i,y:String(i)}]
  })));
  for(const cfg of Object.values(policies)){
    const user=jointStream(uniform,cfg);
    for(let i=1;i<=300;i++){
      const p=user.advance({app:'unseen',s:0,t:i});
      assert.equal(p.memory_weight,0);
      assert.ok(Math.abs(p.next[0].score-1/40)<1e-10);
    }
  }
});

test('分布接近均匀时按覆盖率减重，确认事件保持满权',()=>{
  const u=jointStream(model,{...config,coverage:.5});
  const input={app:'e',s:0,t:10};
  const weak=u.holdCurrent(input,[{label:'food',score:.4},{label:'read',score:.3},{label:'walk',score:.3}]);
  assert.ok(weak.memory_weight>0&&weak.memory_weight<1);
  assert.equal(u.confirm({...input,t:20},'read').memory_weight,1);
});

test('缓存和省略中间排名均不改变后续预测，跨识别参数隔离',()=>{
  const cached=fitRecognizer(train,{cacheSize:3}),cold=fitRecognizer(train,{cacheSize:0});
  for(const local of [0,12,60]){
    const cfg={...config,local},a=jointStream(cached,cfg),b=jointStream(cold,cfg);
    for(const [i,x] of build(65).events.entries()){
      const r=b.advance(x);
      if(i%4===0)assert.deepEqual(a.advance(x),r);
      else a.roll(x);
    }
    const sample=build(1).events[0];
    cached.emission(sample,null,cfg).clear();
    assert.deepEqual(cached.emission(sample,null,cfg),cold.emission(sample,null,cfg));
  }
});

test('共享回放前缀的 4 个替换长度均与独立重建严格一致',()=>{
  const user=build(74),env=makeEnv([user]);
  const {depth}=replaySix(env,config,{withDepth:true});
  for(const {k,n,joint} of depth){
    let hits=0,count=0;
    for(let i=50;i<user.events.length-1;i++){
      const stream=jointStream(model,config);
      let p;
      for(let j=0;j<=i;j++){
        const e=user.events[j];
        p=k!=='all'&&j<i-k?stream.confirm(e,e.y):stream.advance(e);
      }
      hits+=p.next[0].label===user.events[i+1].y;
      count++;
    }
    assert.equal(count,n);
    assert.equal(hits,joint);
  }
});
