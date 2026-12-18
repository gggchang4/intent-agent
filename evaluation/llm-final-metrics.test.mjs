import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize} from './llm-final-metrics.mjs';

const base={user:'private-z',session:'private-1',from:'a',viaHome:false,n:0,hasTree:false,
  source:'model',reason:'valid',stats:['a','b','c'],baseline:['a','b','c'],
  v8ms:40,ms:50,v8tokens:null,tokens:null,baselineSemantic:['private-task','stage','intent'],
  finalSemantic:['private-task','stage','intent']};
const rows=[
  {...base,y:'a',baseline:['a','c','b'],final:['b','a','c'],v8ms:10,ms:60,
    tokens:{input:17,output:3},finalSemantic:['alternative','stage',null]},
  {...base,y:'private-app',n:2,baseline:['b','c','a'],final:['private-app','b','a'],viaHome:true,
    v8ms:30,ms:10,tokens:{input:5,output:4},baselineSemantic:[null,'stage',null]},
  {...base,session:'private-2',from:null,y:'e',n:1,final:['b','c','a'],hasTree:true,
    v8ms:20,ms:20,finalSemantic:['private-task',null,'intent']},
  {...base,user:'private-a',from:'d',y:'e',n:3,stats:['e','b','c'],baseline:['a','e','c'],
    source:'fallback',reason:'timeout',final:['e','b','c'],ms:1500,viaHome:true,
    baselineSemantic:[null,null,'intent'],finalSemantic:[null,null,'intent']},
  {...base,user:'private-a',from:'d',y:'d',n:4,stats:['d'],baseline:['d'],final:['d'],
    source:'single',reason:'no_choice',ms:0,v8ms:0,tokens:{input:0,output:0}},
  {...base,user:'private-a',session:'private-2',from:null,y:'d',stats:[],baseline:[],final:[],
    source:'none',reason:'no_choice',ms:0,v8ms:0}
];

test('分母保留空答，返回与非返回只计来源已知的切换，回退计入全量',()=>{
  const before=structuredClone(rows);
  const result=summarize(rows);
  const {all,model,byReason,bySource,byUser}=result;
  assert.deepEqual([all.n,all.users,all.sessions,all.nonReturn,all.returning],[6,2,4,2,2]);
  assert.deepEqual(all.methods.final,{top1:3,top3:4,hit1:50,hit3:66.67,nr:2,nonReturn:100,
    back:1,returning:50,empty:1});
  assert.equal(all.methods.stats.top1,3);
  assert.equal(all.methods.baseline.top1,2);
  assert.deepEqual(all.paired.finalVsStats,{changed:3,gain:1,loss:1,bothWrong:1,pp:0});
  assert.deepEqual(all.paired.finalVsBaseline,{changed:4,gain:2,loss:1,bothWrong:1,pp:16.67});
  assert.deepEqual([model.n,model.methods.final.top1,bySource.fallback.n,byReason.no_choice.n],[3,1,1,2]);
  assert.deepEqual(byUser.map(g=>[g.index,g.methods.final.top1]),[[1,1],[2,2]]);
  assert.deepEqual(['initial','returning','nonReturn','direct','viaHome','unseen','sparse','withTree','withoutTree']
    .map(k=>result[k].n),[2,2,2,4,2,2,4,1,5]);
  assert.deepEqual(rows,before);
  assert.doesNotMatch(JSON.stringify(result),/private-/);
});

test('锚定区分首选、集合与顺序，排除空数组，语义缺失单列',()=>{
  const {anchoring,semantic}=summarize(rows);
  assert.deepEqual(anchoring.model,{n:3,sameFirst:0,sameFirstPct:0,sameTop3:2,sameTop3Pct:66.67,
    sameOrder:0,sameOrderPct:0,outsideTop3:1,outsideTop3Pct:33.33,outsideHits:1});
  assert.equal(anchoring.final.n,5);
  assert.equal(anchoring.final.sameFirst,2);
  assert.equal(anchoring.baseline.sameOrder,2);
  assert.deepEqual(semantic.task,{comparable:2,changed:1,changedPct:50,baselineOnly:0,finalOnly:1,neither:1});
  assert.equal(semantic.intent.baselineOnly,1);
  assert.equal(semantic.stage.finalOnly,0);
});

test('时延使用最近秩，保留超时，令牌均值排除缺失计量和免调用样本',()=>{
  const {latency,tokens}=summarize(rows);
  assert.deepEqual(latency,{baseline:{n:4,p50:20,p95:40},final:{n:4,p50:20,p95:1500}});
  assert.deepEqual(tokens.final,{n:2,input:22,output:7,total:29,meanInput:11,meanOutput:3.5,meanTotal:14.5});
  assert.equal(tokens.baseline.meanTotal,null);
});

test('空切片没有百分比或时延，拒绝原文原因和不完整排序',()=>{
  const empty=summarize([]);
  assert.equal(empty.all.methods.final.hit1,null);
  assert.equal(empty.all.methods.baseline.nonReturn,null);
  assert.equal(empty.model.paired.finalVsStats.pp,null);
  assert.equal(empty.anchoring.model.sameFirstPct,null);
  assert.equal(empty.latency.final.p95,null);
  assert.equal(empty.semantic.intent.changedPct,null);
  assert.deepEqual(JSON.parse(JSON.stringify(empty)),empty);
  for(const patch of [{reason:'private-message'},{source:'private-source'},{stats:null},
    {final:['a','a']},{baseline:['home']},{y:null}]){
    assert.throws(()=>summarize([{...rows[0],...patch}]));
  }
});
