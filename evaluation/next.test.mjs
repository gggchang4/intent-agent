import test from 'node:test';
import assert from 'node:assert/strict';
import {jointStream,fitRecognizer,observe} from '../demo/joint.mjs';
import {intentEngine} from '../demo/sequence-engine.mjs';
import {diagnose} from './next-run.mjs';
import policies from '../demo/joint-policy.json' with {type:'json'};
import ranking from '../demo/next-policy.json' with {type:'json'};

const hour=3600000;
const cfg=policies.act2;
const options={recent:1,app:0,hourRadius:2,halfLife:1,appStrength:6};
const model={
  prior:new Map([['a',.5],['b',.5]]),
  transition:()=>new Map([['a',.5],['b',.5]]),
  appTransition:()=>new Map([['a',.5],['b',.5]])
};
const trial=next=>jointStream(model,{...cfg,next});
const scores=p=>Object.fromEntries(p.next.map(({label,score})=>[label,score]));
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,a+' vs '+b);
const event=(t,s=t,app='pkg')=>({app,t:t*hour,s});

test('时段跨午夜，按记录衰减，时段以外的记录不参与归一化',()=>{
  const stream=trial(options);
  stream.confirm(event(12),'a');
  stream.confirm(event(23),'a');
  const result=scores(stream.confirm(event(25),'b'));
  close(result.a,(.5+1/3)/2);
  close(result.b,(.5+2/3)/2);
  const global=trial({...options,hourRadius:null});
  global.confirm(event(12),'a');
  global.confirm(event(23),'a');
  close(scores(global.confirm(event(25),'b')).a,(.5+3/7)/2);
});

test('应用转移在后继观测到达后更新，不跨会话连边',()=>{
  const stream=trial({...options,recent:0,app:1,appStrength:2});
  stream.confirm(event(1,1,'from'),'b');
  const other=stream.fork();
  stream.confirm(event(2,1,'to'),'a');
  other.confirm(event(2,2,'to'),'a');
  close(scores(stream.confirm(event(3,3,'from'),'a')).a,(.5+2/3)/2);
  close(scores(other.confirm(event(3,3,'from'),'a')).a,.5);
});

const build=u=>({user:String(u),events:Array.from({length:120},(_,i)=>({
  t:(i+1)*hour,s:Math.floor(i/30),app:'p'+(i+u)%5,y:'y'+(i+u+i%3)%7
}))});
const train=[build(0),build(1),build(2)];
for(const id of ['act2','fingertip'])test(id+' 默认重排只改变下一步，不使用真实标签或事后上下文',()=>{
  const {events}=build(4);
  const engine=intentEngine(id,train);
  const live=engine.openUser(),ref=intentEngine(id,train,policies[id]).openUser();
  const control=jointStream(fitRecognizer(train),{...policies[id],next:ranking[id]});
  let changed=0;
  for(const x of events){
    const o=observe(x),a=ref.advance(o),b=live.advance({...o,
      get y(){throw Error('label')},get context(){throw Error('context')}});
    assert.deepEqual(b,control.advance(o));
    assert.deepEqual(b.current,a.current);
    assert.equal(b.memory_weight,a.memory_weight);
    assert.ok(b.next.every((v,i)=>v.score>0&&(!i||v.score<=b.next[i-1].score)));
    assert.ok(b.next.reduce((n,v)=>n+v.score,0)<=1+1e-12);
    if(b.next[0].label!==a.next[0].label)changed++;
  }
  assert.ok(changed>0);
  live.reset();
  assert.deepEqual(live.advance(events[0]),engine.openUser().advance(events[0]));
});

test('跳过排名与独立推进结果一致，分叉和确认不污染主流，关闭个人记忆恢复原预测',()=>{
  const model=fitRecognizer(train),policy={...cfg,next:ranking.act2};
  const full=jointStream(model,policy),fast=jointStream(model,policy);
  const off=jointStream(model,{...policy,personal:false}),ref=jointStream(model,{...cfg,personal:false});
  for(const x of build(4).events){
    const o=observe(x);
    const check=fast.fork().advance(o);
    fast.fork().confirm(o,x.y);
    fast.roll(o);
    assert.deepEqual(full.advance(o),check);
    assert.deepEqual(off.advance(o),ref.advance(o));
  }
});

test('诊断按当前识别分组，首选改变与纠正、误改分别计数',()=>{
  const guess=(a,b)=>({current:[a],next:[b]});
  const rows=[['b','c','a','d'],['a','b','b','c'],['a','a','a','b'],['b','b','b','b']].map(
    ([a,b,c,d])=>({user:'u',truth:'a',y:'b',previous:guess(a,b),before:guess(c,d),swap:guess(c,b)}));
  const out=diagnose(rows);
  assert.deepEqual(out.groups.map(g=>[g.n,g.changed,g.gain,g.loss]),[[1,1,0,0],[1,1,0,1],[1,1,1,0],[1,0,0,0]]);
  assert.equal(out.currentOnly.changed,0);
  assert.equal(out.transitions.switch.n,4);
});
