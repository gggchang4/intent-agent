import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fitResidual} from './conditional-rank.mjs';

const candidate=(offset,...x)=>({offset,x});
const row=(chosen,...candidates)=>({chosen,candidates});
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);

test('固定先验不参与拟合，解析最优点随样本总数和 L2 等比例缩放保持一致',()=>{
  const item=row(0,candidate(-Math.LN2,1),candidate(0,0));
  // At w = log(2), p(chosen) = 1/2 and lambda*w = 1/2.
  const l2=.5/Math.LN2;
  close(fitResidual([item],{l2})[0],Math.LN2);
  close(fitResidual(Array(20).fill(item),{l2:20*l2})[0],Math.LN2);
  assert.ok(fitResidual([item],{l2:10})[0]<Math.LN2);
});

test('多项条件模型的一阶条件满足，重复拟合一致且不修改输入',()=>{
  const examples=[
    row(1,candidate(-1,1,0,1),candidate(-2,0,1,1),candidate(-3,.5,1,1)),
    row(0,candidate(-2,.1,.4,0),candidate(-1,-1,1,0)),
    row(2,candidate(-1,.2,-1,0),candidate(-2,1,.9,0),candidate(-1,.3,-1,0))
  ];
  const original=structuredClone(examples);
  const l2=.05,w=fitResidual(examples,{l2});
  const gradient=w.map(v=>l2*v);
  for(const {chosen,candidates} of examples){
    const mass=candidates.map(c=>Math.exp(c.offset+c.x.reduce((s,v,j)=>s+w[j]*v,0)));
    const sum=mass.reduce((a,b)=>a+b);
    candidates.forEach(({x},i)=>x.forEach((v,j)=>gradient[j]+=(mass[i]/sum-Number(i===chosen))*v));
  }
  gradient.forEach(v=>close(v,0));
  close(w[2],0);
  assert.deepEqual(fitResidual(examples,{l2}),w);
  assert.deepEqual(examples,original);
});

test('极端偏置与共线特征可稳定拟合，共同偏置不影响解',()=>{
  const fit=(a,b)=>fitResidual([row(1,candidate(a,0,0),candidate(b,1,1))]);
  assert.deepEqual(fit(1e300,1e300),fit(0,0));
  for(const v of fit(1e300,-1e300))close(v,.2);
  for(const v of fit(-10000,10000))close(v,0);
});

test('单候选不提供训练信号，非法标签、偏置、特征和正则参数均报错',()=>{
  const single=row(0,candidate(0,1,1));
  const pair=row(0,candidate(1,0,0),candidate(2,1,1));
  assert.deepEqual(fitResidual([]),[]);
  assert.deepEqual(fitResidual([single]),[0,0]);
  assert.deepEqual(fitResidual([single,pair]),fitResidual([pair]));
  for(const l2 of [-1,0,Infinity,NaN])assert.throws(()=>fitResidual([pair],{l2}),/l2/);
  for(const chosen of [-1,.5,2])assert.throws(()=>fitResidual([{...pair,chosen}]),/chosen/);
  assert.throws(()=>fitResidual([row(0)]),/chosen/);
  assert.throws(()=>fitResidual([row(0,candidate(Infinity,1))]),/candidate/);
  assert.throws(()=>fitResidual([row(0,candidate(1,NaN))]),/feature/);
  assert.throws(()=>fitResidual([pair,row(0,candidate(1,1))]),/dimensions/);
});
