import {test} from 'node:test';
import assert from 'node:assert/strict';
import {extract,genericPrefix,genericView} from './real-controls.mjs';
import {cacheKey} from './real-model.mjs';
import {partition,replayPerson} from './real-replay.mjs';

test('焦点与前台必须匹配，只允许固定词表的原子操作进入通用模板',()=>{
  const node=(attributes,children=[])=>({attributes,children,_omitted:3});
  const tree=[node({bundleName:'secret-app',focused:'true',id:'secret-id'},
    [node({clickable:'true',text:'搜索',description:'secret title'}),
      node({visible:'false',clickable:'true',text:'发送'}),
      node({enabled:'false',clickable:'true',text:'支付'}),
      node({clickable:'true'},[node({text:'分享'})]),
      node({clickable:'true',text:'请发送给某人',id:'secret-id'})])];
  assert.equal(extract(tree,'wrong'),null);
  assert.equal(extract([...tree,...tree],'secret-app'),null);
  const labels=extract(tree,'secret-app');
  assert.deepEqual(labels,['分享','搜索']);
  const request=JSON.stringify(genericPrefix(labels));
  assert.doesNotMatch(request,/secret|请发送|支付|发送/);
  assert.throws(()=>genericPrefix(['搜索','profile-name']));
  assert.throws(()=>genericView(['搜索','分享给张三'],'demo'));
});

function fixture(){
  const session=(j,actual='a',labels=['搜索'])=>['a','b',actual].map((app,i)=>{
    const t=Date.UTC(2026,0,1)+j*40000+i*8000;
    return {app,t,last:t+5000,ui:i===1?{labels,at:t+2000}:null};
  });
  const person={user:'u',blocks:[
    {sessions:Array.from({length:12},(_,j)=>session(j,j%2?'a':'c',j%2?['搜索']:['播放']))},
    {sessions:[session(12,'a',['分享','搜索']),session(13,'c',['分享','搜索'])]}
  ]};
  const outputs=new Map([['搜索'],['播放'],['分享','搜索']].map((labels,i)=>[cacheKey(labels),{
    model:'fixture',ms:900,proposal:{task:i===1?'video_watch':'place_lookup',
      stage:'details',intent:i===1?'watch_video':'check_route',actions:[]}}]));
  return {person,outputs};
}

test('真人回放按记录分割，固定历史，重复留出界面不充当学习数据',async()=>{
  const {person,outputs}=fixture();
  assert.deepEqual(partition(person.blocks),{cut:12,total:14});
  assert.deepEqual(partition(person.blocks.slice(0,1)),{cut:7,total:12});
  const a=await replayPerson(person,outputs);
  for(const s of person.blocks[1].sessions)s[2].app=s[2].app==='a'?'c':'a';
  const b=await replayPerson(person,outputs);
  assert.deepEqual(a.map(r=>r.picks),b.map(r=>r.picks));
  const held=a.filter(r=>r.hasUI);
  assert.deepEqual(held.map(r=>r.firstTest),[true,false]);
  assert.ok(held.every(r=>r.slice==='new_controls' && !r.repeated && r.supported));
  assert.ok(held.some(r=>r.applied));
});

test('保守时限失效则保留先验，缺少已冻结的模型记录直接报错',async()=>{
  const {person,outputs}=fixture();
  for(const v of outputs.values())v.ms=3000;
  const rows=await replayPerson(person,outputs,{timed:true});
  for(const r of rows)assert.deepEqual(r.picks.adaptive,r.picks.prior);
  await assert.rejects(replayPerson(person,new Map()),/Missing frozen/);
});

test('首个应用和无树访问参与计分，桌面只保留在原始前缀及回执中',async()=>{
  const {person,outputs}=fixture();
  for(const {sessions} of person.blocks)for(const s of sessions){
    const [a,b]=s;
    const home={app:'home',t:a.t+6000};
    s.splice(1,0,home);
    s.splice(3,0,{...home,t:b.t+6000},{app:'b',t:b.t+7000});
    s.push({...home,t:s.at(-1).t+6000});
  }
  const rows=await replayPerson(person,outputs);
  assert.deepEqual(rows.map(r=>[r.app,r.y,r.picks.back]),[
    ['a','b',[]],['b','a',['a']],['a','b',[]],['b','c',['a']]
  ]);
  assert.ok(rows.every(r=>r.viaHome&&!Object.values(r.picks).flat().includes('home')));
  assert.ok(rows.filter(r=>r.hasUI).some(r=>r.applied));
});
