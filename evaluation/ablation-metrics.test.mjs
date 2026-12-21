import assert from 'node:assert/strict';
import test from 'node:test';
import {appMetrics} from './ablation-metrics.mjs';

function row(patch={},rank=()=>['x']){
  const arms={};
  for(let i=0;i<8;i++){
    const key=i.toString(2).padStart(3,'0');
    arms[key]={apps:rank(key),source:'model',ms:20,tokens:null,
      task:'private-task',stage:'other',intent:'other'};
  }
  return {user:'private-z',session:'private-session',y:'y',from:'x',hasTree:true,
    viaHome:false,n:0,stats:['x','private-app'],arms,...patch};
}

function fixture(){
  const cases=[
    row({},k=>k==='111'?['y']:['x']),
    row({from:null,n:1},k=>k==='111'?['x']:['y']),
    row({from:'y',n:2,hasTree:false},k=>k==='111'?['y']:['x','y']),
    row({user:'private-a',n:3,viaHome:true},k=>k==='111'?['x','y']:['y']),
    row({user:'private-a',n:4,stats:[]},k=>k==='111'?[]:['x']),
    row({user:'private-a',n:5,from:'y',stats:['y']},()=>['y'])
  ];
  const overrides=[
    {ms:10,tokens:{input:7,output:3},task:'other'},
    {ms:20,stage:'',intent:'private-intent'},
    {source:'fallback',ms:2000,task:null,stage:null,intent:null},
    {ms:40,tokens:{input:6,output:9}},
    {source:'none',ms:0,task:null,stage:null,intent:null},
    {source:'single',ms:0,tokens:{input:0,output:0}}
  ];
  cases.forEach((r,i)=>Object.assign(r.arms['111'],overrides[i]));
  return cases;
}

test('matched deltas keep empty answers and distinguish returns from initial switches',()=>{
  const rows=fixture(),before=structuredClone(rows);
  const result=appMetrics(rows),base=result.arms['000'],full=result.arms['111'];
  assert.deepEqual(full.all,{n:6,top1:3,top3:4,top1Pct:50,top3Pct:66.67,
    fixed:2,broken:2,deltaPP:0,fixed3:1,broken3:1,delta3PP:0,predictedReturn:1,emptyApps:1});
  assert.deepEqual(full.nonReturn,{n:3,top1:1,top3:2,top1Pct:33.33,top3Pct:66.67,
    fixed:1,broken:1,deltaPP:0,fixed3:1,broken3:0,delta3PP:33.33,predictedReturn:1,emptyApps:1});
  assert.equal(base.nonReturn.predictedReturn,2);
  assert.equal(result.stats.all.top1,1);
  assert.deepEqual(['returning','initial','unseen','sparse','hasTree','direct','viaHome'].map(k=>full[k].n),
    [2,1,1,3,5,5,1]);
  assert.deepEqual(full.users.map(g=>[g.index,g.n,g.top1]),[[1,3,2],[2,3,1]]);
  assert.deepEqual(rows,before);
  assert.doesNotMatch(JSON.stringify(result),/private-/);
});

test('separate other and missing fields, include attempted fallbacks but exclude non-calls from costs',()=>{
  const full=appMetrics(fixture()).arms['111'];
  assert.deepEqual(full.semantic,{task:{other:1,empty:2},stage:{other:3,empty:3},
    intent:{other:3,empty:2},bothOther:1});
  assert.deepEqual(full.source,{model:3,fallback:1,none:1,single:1,validPct:50,modelPctOfAttempts:75});
  assert.deepEqual(full.cost,{ms:{n:4,mean:517.5,median:20,p95:2000},
    tokens:{n:2,input:13,output:12,total:25,mean:12.5}});
});

test('main effects average four contrasts, including interactions, with distinct Top 1 and Top 3',()=>{
  // Top 1 requires I and V. R can add the target to Top 3 when Top 1 fails.
  const r=row({},k=>k.startsWith('11')?['y']:k.endsWith('1')?['x','y']:['x']);
  const {effects}=appMetrics([r]);
  for(const [key,one,three] of [['I',50,25],['V',50,25],['R',0,75],['111-000',100,100]]){
    const expected={top1:{pp:one,ci95:[one,one]},top3:{pp:three,ci95:[three,three]}};
    assert.deepEqual(effects[key].all,expected);
    assert.deepEqual(effects[key].nonReturn,expected);
  }
  const vOnly=row({},k=>k[1]==='1'?['x']:['y']);
  assert.equal(appMetrics([vOnly]).effects.V.all.top1.pp,-100);
});

test('bootstrap samples whole sessions within users and weights individual switches',()=>{
  const win=row({},k=>k==='111'?['y']:['x']);
  const loss=row({from:'y'},k=>k==='111'?['x']:['y']);
  const effect=rows=>appMetrics(rows).effects['111-000'];
  const together=effect([win,loss]);
  assert.deepEqual(together.all.top1,{pp:0,ci95:[0,0]});
  assert.deepEqual(together.nonReturn.top1,{pp:100,ci95:[100,100]});
  const separateUsers=effect([win,{...loss,user:'another',session:'unrelated'}]);
  assert.deepEqual(separateUsers,together);
  const rows=[win,win,win,{...loss,session:'another'}];
  const result=effect(rows);
  assert.deepEqual(effect(rows),result);
  assert.deepEqual(result.all.top1,{pp:50,ci95:[-100,100]});
  assert.deepEqual(result.nonReturn.top1,{pp:100,ci95:[100,100]});
});

test('empty slices stay null and malformed or unpaired rankings fail closed',()=>{
  const empty=appMetrics([]);
  assert.equal(empty.arms['000'].all.top1Pct,null);
  assert.equal(empty.arms['100'].source.validPct,null);
  assert.equal(empty.arms['110'].cost.ms.median,null);
  assert.deepEqual(empty.effects.I.nonReturn.top1,{pp:null,ci95:null});
  assert.deepEqual(JSON.parse(JSON.stringify(empty)),empty);
  assert.throws(()=>appMetrics([row({arms:{}})]),/ablation arm/);
  for(const patch of [{stats:['home']},{viaHome:null},{n:-1},{y:'locked'},{from:'home'}])
    assert.throws(()=>appMetrics([row(patch)]),/ablation observation/);
  for(const patch of [{apps:['x','x']},{apps:['x','y','z','w']},{apps:['home']},
    {source:'private-source'},{ms:-1},{tokens:{input:1,output:-1}}]){
    const r=row();
    Object.assign(r.arms['101'],patch);
    assert.throws(()=>appMetrics([r]),/ablation arm/);
  }
});

test('explicit null excludes uncaptured arms only, with a matched baseline and stable user indices',()=>{
  const rows=fixture();
  // Leave a failed call and an empty ranking. Neither is missing.
  for(const i of [0,1,3,5])rows[i].arms['111']=null;
  const before=structuredClone(rows);
  const {arms,contrasts,effects,completeN}=appMetrics(rows);
  const full=arms['111'];
  assert.equal(arms['000'].all.n,6);
  assert.equal(completeN,2);
  assert.equal(full.missing,4);
  assert.deepEqual([full.source.none,full.source.fallback,full.source.model],[1,1,0]);
  assert.deepEqual([full.all.n,full.all.top1,full.all.emptyApps],[2,1,1]);
  assert.equal(full.cost.ms.median,2000);
  assert.equal(full.semantic.intent.empty,2);
  assert.equal(full.matchedBase.all.top1,0);
  assert.equal(full.matchedBase.nonReturn.predictedReturn,1);
  const pair=contrasts['x111-000'];
  assert.deepEqual(pair.users.map(u=>[u.index,u.all.n,u.nonReturn.n]),[[1,1,0],[2,1,1]]);
  assert.equal(pair.nonReturn.on.predictedReturn,0);
  assert.equal(pair.nonReturn.off.predictedReturn,1);
  assert.equal(pair.all.deltaPP,50);
  assert.equal(effects['111-000'].all.top1.pp,pair.all.deltaPP);
  assert.deepEqual(rows,before);
  rows[0].arms['000']=null;
  assert.throws(()=>appMetrics(rows),/ablation arm/);
  rows[0].arms['000']=before[0].arms['000'];
  delete rows[0].arms['111'];
  assert.throws(()=>appMetrics(rows),/ablation arm/);
});

test('partial factorial estimates report the matched denominator for each contrast and background',()=>{
  const first=row({},k=>['100','101','010','011'].includes(k)?['y']:['x']);
  const second=row({user:'private-a'},k=>['000','010','011'].includes(k)?['y']:['x','y']);
  first.arms['110']=first.arms['111']=null;
  second.arms['100']=second.arms['101']=second.arms['110']=null;
  const result=appMetrics([first,second]);
  const {contrasts,effects}=result;
  assert.equal(result.completeN,0);
  assert.equal(effects.I.all.top1.pp,null);
  assert.equal(effects.V.nonReturn.top3.ci95,null);
  assert.deepEqual([effects.V0.n,effects.V0.all.top1.pp,effects.R0.nonReturn.top1.pp],[2,75,-25]);
  // Two wins for the first observation and one loss for the second, all paired.
  assert.deepEqual([effects.I_paired.method,effects.I_paired.n,effects.I_paired.nonReturnN],
    ['available_I_pairs',3,3]);
  assert.deepEqual(effects.I_paired.all.top1,{pp:33.33,ci95:[33.33,33.33]});
  assert.equal(effects['111-000'].n,1);
  assert.equal(effects['111-000'].nonReturn.top1.pp,-100);
  assert.equal(Object.keys(contrasts).length,14);
  assert.deepEqual(['x100-000','x101-001','x110-010','x111-011','x111-000','x011-000']
    .map(k=>contrasts[k].all.n),[1,1,0,1,1,2]);
  assert.equal(contrasts['x110-010'].all.ci95,null);
  const pair=contrasts['x111-011'];
  assert.deepEqual(pair.users.map(u=>[u.index,u.nonReturn.n]),[[1,0],[2,1]]);
  assert.deepEqual(pair.nonReturn,{n:1,off:{top1:1,top3:1,predictedReturn:0},
    on:{top1:0,top3:1,predictedReturn:1},fixed:0,broken:1,fixed3:0,broken3:0,
    deltaPP:-100,delta3PP:0,ci95:[-100,-100],ci95Top3:[0,0]});
  assert.doesNotMatch(JSON.stringify(result),/private-/);
});

test('complete I pairs equal the factorial mean and remain clustered across repeated backgrounds',()=>{
  const win=row({},k=>k[0]==='1'?['y']:['x']);
  const loss=row({},k=>k[0]==='0'?['y']:['x']);
  const {effects}=appMetrics([win,loss]);
  assert.equal(effects.I.n,2);
  assert.equal(effects.I_paired.n,8);
  assert.deepEqual(effects.I_paired.all,effects.I.all);
  assert.deepEqual(effects.I_paired.nonReturn.top1,{pp:0,ci95:[0,0]});
});
