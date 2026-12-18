import {test} from 'node:test';
import assert from 'node:assert/strict';
import {summarize} from './dependency-metrics.mjs';

const row=(user,session,y,v7,task)=>({user,session,y,from:'home',picks:{v7,task}});
const rows=[
  row('first-user',1,'home',['home','x'],['x','home']),
  row('first-user',1,'b',['home','b'],['b','home']),
  row('first-user',2,'c',['d','c','home'],['a','home','d','c']),
  row('first-user',3,'d',['d','home'],[]),
  row('second-user',1,'c',['home','x','f','c'],['c','home']),
  row('second-user',1,'b',[],['home','b'])
];

test('配对计分区分桌面误报、猜错应用和空答，按用户等权计算宏平均',()=>{
  const before=structuredClone(rows);
  assert.deepEqual(summarize(rows),{
    n:6,users:2,sessions:4,home:1,apps:5,baseline:'v7',
    methods:{
      v7:{top1:2,top3:4,gain:0,loss:0,appPicks:2,appHits:1,falseApp:0,falseHome:2,
        firstAppHits:2,macroTop1:25,macroTop3:50},
      task:{top1:2,top3:4,gain:2,loss:2,appPicks:4,appHits:2,falseApp:1,falseHome:1,
        firstAppHits:3,macroTop1:37.5,macroTop3:75}
    }
  });
  assert.deepEqual(rows,before);
});

test('更换基线后改对和误改互换，宏平均按百分数保留两位',()=>{
  const slice=rows.slice(0,3).concat(rows[4]);
  const {v7,task}=summarize(slice,'task').methods;
  assert.equal(v7.gain,1);
  assert.equal(v7.loss,2);
  assert.equal(v7.macroTop1,16.67);
  assert.equal(task.gain+task.loss,0);
  assert.equal(task.top1-v7.top1,v7.loss-v7.gain);
});

test('空切片可序列化，方法缺失或错误返回值不能默认为空答',()=>{
  assert.deepEqual(summarize([]),{n:0,users:0,sessions:0,home:0,apps:0,baseline:'v7',methods:{}});
  assert.throws(()=>summarize(rows,'missing'),/baseline/);
  assert.throws(()=>summarize([rows[0],{...rows[1],picks:{v7:[]}}]),/ranking/);
  assert.throws(()=>summarize([row('u',1,'app',[],[null])]),/ranking/);
  assert.throws(()=>summarize([row('u',1,null,[],[])]),/destination/);
});
