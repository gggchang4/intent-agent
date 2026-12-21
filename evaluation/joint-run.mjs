import assert from 'node:assert/strict';
import {ids,names,setup,json,measure,change,replaySix,scored} from './joint-benchmark.mjs';
import {publishReport,recognitionPolicies} from './artifacts.mjs';
import {selectionFor} from './selection.mjs';
import {renderJoint} from './joint-render.mjs';
import reference from './archive/joint/joint-reference.json' with {type:'json'};
import {intentSession} from '../demo/sequence-engine.mjs';

const pairs={
  current:['oracle','teacher'],history:['teacher','hard'],upgrade:['hard','joint'],
  jointCurrent:['jointOracle','jointTeacher'],jointHistory:['jointTeacher','joint'],
  jointRetrieval:['frozen','joint'],jointRecognition:['jointTeacher','frozen'],
  recognitionUpgrade:['hard','joint','current'],feedback:['independent','joint'],
  recognitionHistory:['jointTeacher','joint','current'],overall:['jointOracle','joint'],
  personal:['noMemory','joint'],revision:['previous','joint'],
  currentRevision:['previous','joint','current'],
  retrievalFirst:['jointTeacher','reversed'],recognitionLast:['reversed','joint']
};
function comparePrevious(env,rows){
  const config=reference[env.id];
  let i=0;
  for(const {user,events} of env.users){
    const session=intentSession(env.model,config).user;
    for(const [j,{app,t,s}] of events.entries()){
      const p=session.advance({app,t,s});
      if(!scored(events,j))continue;
      const row=rows[i++];
      assert.equal(row.user,user);
      assert.equal(row.i,j);
      row.previous={current:p.current.slice(0,3).map(c=>c.label),next:p.next.map(c=>c.label)};
    }
  }
  assert.equal(i,rows.length);
}
export function jointReport(){
  const dev=json('archive/joint/joint-dev.json');
  const {policies,policyHash}=recognitionPolicies();
  const report={protocol:'应用已可见时，按应用标识、时段、上个应用及已发生间隔识别当前记录。V5 写入单一标签，联合推理按多个候选的权重检索转移。开发集筛选后在训练用户上做五折验证，再用上轮相同的留出用户回放。变化按相同截点配对，以用户为单位重采样 5,000 次。',
    policyHash,datasets:[]};
  for(const id of ids){
    const {fit}=selectionFor(dev,id,policies,'config');
    assert.deepEqual(reference[id],fit.reference.config);
    const policy=policies[id],env=setup(id,'test');
    const {rows,depth,impulse}=replaySix(env,policy,{withDepth:true});
    comparePrevious(env,rows);
    const modes=Object.fromEntries([...names,'frozen','independent','noMemory','reversed','previous'].map(k=>[k,measure(rows,k)]));
    assert.equal(rows.length,env.saved.n);
    for(const k of ['top1','top3','macro'])assert.equal(modes.oracle[k],env.saved.modes.adaptive[k]);
    for(const r of rows){
      assert.deepEqual(r.hard.current,r.teacher.current);
      assert.deepEqual(r.hard.current,r.independent.current);
      assert.deepEqual(r.joint.current,r.frozen.current);
      assert.deepEqual(r.jointTeacher.current,r.reversed.current);
    }
    const delta=Object.fromEntries(Object.entries(pairs).map(([k,v])=>[k,change(rows,...v)]));
    const n=rows.length;
    const item={id,title:env.saved.title,target:env.saved.target,n,users:env.saved.users,
      splitHash:env.saved.splitHash,sourceHash:env.saved.sourceHash,
      note:id==='fingertip'?'用任务应用标识近似已打开的应用，未使用用户填写的意图描述和地点。预测目标为下一条采样意图。':
        '沿用 RR 的 10 位 OOD 用户，预测目标为下一条事件类别。未使用 Wi-Fi 状态、操作描述或任务全文。',
      modes,delta,depth,impulse,policy};
    report.datasets.push(item);
    console.log(id,n);
    for(const [name,m] of Object.entries(modes))console.log(name,m.current,m.top1,m.top3,
      ...[m.current/n,m.top1/n,m.top3/n,m.macro].map(x=>(100*x).toFixed(2)));
    console.log('depth',depth.map(d=>[d.k,d.n,d.hard,d.joint]));
  }
  return report;
}
if(import.meta.main){
  const report=jointReport();
  publishReport('joint',report,renderJoint(report));
}
