import assert from 'node:assert/strict';
import {setup,json,scored,measure,change,label} from './joint-benchmark.mjs';
import {publishReport,recognitionPolicies} from './artifacts.mjs';
import {selectionFor} from './selection.mjs';
import {intentEngine} from '../demo/sequence-engine.mjs';
import {jointStream,observe} from '../demo/joint.mjs';
import reference from './archive/joint/joint-reference.json' with {type:'json'};
import {renderNext} from './next-render.mjs';

const pack=p=>({current:p.current.slice(0,3).map(label),next:p.next.map(label)});
function replay(env,policy,next){
  const engine=intentEngine(env.id,env.train,{...policy,next});
  const rows=[];
  for(const {user,events} of env.users){
    const old=jointStream(env.model,reference[env.id]),before=jointStream(env.model,policy),after=engine.openUser();
    const recent=jointStream(env.model,{...policy,next:next&&{...next,app:0}});
    const app=jointStream(env.model,{...policy,next:next&&{...next,recent:0}});
    for(const [i,event] of events.entries()){
      const o=observe(event);
      const a=before.advance(o),b=after.advance(o);
      assert.deepEqual(a.current,b.current);
      assert.equal(a.memory_weight,b.memory_weight);
      const branches={before:pack(a),after:pack(b),recent:pack(recent.advance(o)),app:pack(app.advance(o))};
      if(env.id==='act2'){
        // Keep the prior history and smoothing fixed. Replace the current scores only.
        const swapped=old.fork().holdCurrent(o,a.current);
        const previous=old.advance(o);
        branches.previous=pack(previous);
        branches.swap=pack(swapped);
      }
      if(scored(events,i))rows.push({user,truth:event.y,y:events[i+1].y,...branches});
    }
  }
  return rows;
}

function slice(rows,from,to){
  let before=0,after=0,changed=0,gain=0,loss=0;
  for(const r of rows){
    const a=r[from].next[0],b=r[to].next[0];
    before+=a===r.y;
    after+=b===r.y;
    changed+=a!==b;
    gain+=a!==r.y&&b===r.y;
    loss+=a===r.y&&b!==r.y;
  }
  return {n:rows.length,before,after,changed,gain,loss};
}

function transitions(rows,from,to){
  return {stay:slice(rows.filter(r=>r.truth===r.y),from,to),
    switch:slice(rows.filter(r=>r.truth!==r.y),from,to)};
}

export function diagnose(rows){
  const group=(key,label,a,b)=>({key,label,...slice(rows.filter(r=>
    (r.previous.current[0]===r.truth)===a&&(r.before.current[0]===r.truth)===b),'previous','before')});
  const groups=[group('corrected','纠正',false,true),group('broken','误改',true,false),
    group('same','始终正确',true,true),group('wrong','始终错误',false,false)];
  const prev=measure(rows,'previous'),base=measure(rows,'before');
  return {n:rows.length,groups,oldCurrent:prev.current,current:base.current,oldNext:prev.top1,next:base.top1,
    oldTop3:prev.top3,top3:base.top3,currentOnly:slice(rows,'previous','swap'),
    transitions:transitions(rows,'previous','before')};
}

export function nextReport(){
  const baseline=json('archive/joint/joint-results.json'),dev=json('archive/next/next-dev.json'),next=json('../demo/next-policy.json');
  const {policies,policyHash}=recognitionPolicies();
  assert.equal(baseline.policyHash,policyHash,'Joint report and recognition policy differ');
  const report={protocol:'沿用上轮留出用户和截点进行配对复评。模型只接收已观察的应用、记录时间和会话，逐步识别当前与历史。权重由开发集和训练用户五折验证选定。95% 区间按用户重采样 5,000 次。',datasets:[]};
  for(const id of ['act2','fingertip']){
    const {fit,selected}=selectionFor(dev,id,next,'next');
    const previous=baseline.datasets.find(d=>d.id===id);
    assert.ok(previous,id+' missing from joint report');
    assert.deepEqual(previous.policy,policies[id]);
    assert.deepEqual(fit.recognition,policies[id]);
    assert.equal(fit.search[0].next,null,id+' missing reference candidate');
    const {title,target,n,users,sourceHash,splitHash}=previous;
    const env=setup(id,'test');
    for(const x of [fit,env.saved]){
      assert.equal(x.sourceHash,sourceHash);
      assert.equal(x.splitHash,splitHash);
    }
    const check=k=>({n:selected[k].n,before:fit.search[0][k].top1,after:selected[k].top1});
    const rows=replay(env,policies[id],next[id]);
    assert.equal(rows.length,n);
    assert.equal(env.users.length,users);
    const modes=Object.fromEntries(['before','after','app','recent'].map(k=>[k,measure(rows,k)]));
    assert.deepEqual(modes.before,previous.modes.joint);
    if(id==='act2'){
      assert.deepEqual(measure(rows,'previous'),previous.modes.previous);
      report.diagnosis=diagnose(rows);
    }
    const delta=change(rows,'before','after');
    assert.equal(delta.gain-delta.loss,modes.after.top1-modes.before.top1);
    const policy=next[id];
    const note=policy?'近期分布'+(policy.hourRadius===null?'汇总所有时段':'只取与当前钟点相距不超过 '+policy.hourRadius+' 小时的历史和当前记录')+
      '。原转移、近期分布、应用转移的相对权重为 1 ∶ '+policy.recent+' ∶ '+policy.app+'。':'沿用原转移预测。';
    report.datasets.push({id,title,target,n,users,sourceHash,splitHash,policy,note,modes,delta,
      dev:check('dev'),cv:check('cv'),transitions:transitions(rows,'before','after')});
  }
  return report;
}

if(import.meta.main){
  const report=nextReport();
  publishReport('next',report,renderNext(report));
  for(const d of report.datasets)console.log(d.id,d.n,d.modes,d.delta,d.transitions);
  console.log(report.diagnosis);
}
