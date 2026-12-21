import {readFileSync} from 'node:fs';
import {publishFile} from './artifacts.mjs';
import assert from 'node:assert/strict';
import {batches,divide,read,replay,metrics,hash,interval} from './benchmark.mjs';
import {selectSequence} from '../demo/sequence-engine.mjs';
import {phoneScores} from './phone.mjs';
import {render} from './render.mjs';

const file=p=>new URL(p,import.meta.url);
const json=p=>JSON.parse(readFileSync(file(p),'utf8'));
const digest=p=>hash(readFileSync(file(p)));
const compare=(samples,id)=>samples.map(s=>({user:s.user,y:s.y,...selectSequence(s,id)}));
const pct=(n,total)=>(n*100/total).toFixed(2)+'%';

export {interval};
function scores(rows,device=false){
  const modes={};
  for(const k of device?['base','fixed','adaptive']:['base','fixed','adaptive','always']){
    modes[k]=metrics(rows,k);
    assert.equal(modes[k].top1,modes.base.top1+modes[k].gain-modes[k].loss);
  }
  const {gain,loss,changed}=metrics(rows,'adaptive','fixed');
  const result={n:rows.length,users:new Set(rows.map(s=>s.user)).size,modes,delta:{gain,loss,changed,ci:interval(rows)}};
  if(!device){
    const {gain,loss,changed}=metrics(rows,'adaptive','always');
    result.vsAlways={gain,loss,changed,ci:interval(rows,'always')};
    const diffs=new Map();
    for(const r of rows){
      const d=Number(r.adaptive[0]===r.y)-Number(r.fixed[0]===r.y);
      diffs.set(r.user,(diffs.get(r.user)??0)+d);
    }
    const values=[...diffs.values()];
    result.usersDelta={up:values.filter(d=>d>0).length,flat:values.filter(d=>d===0).length,
      down:values.filter(d=>d<0).length};
  }
  return result;
}
function classify(rows,mode) {
  const counts={tp:0,fp:0,fn:0,tn:0};
  for(const r of rows)counts[r.y==='new'?(r[mode][0]==='new'?'tp':'fn'):(r[mode][0]==='new'?'fp':'tn')]++;
  const {tp,fp,fn}=counts;
  return {...counts,f1:2*tp/(2*tp+fp+fn||1)};
}
export function evaluate(){
  const meta=json('./cache/manifest.json').datasets;
  meta.androidintent=json('./cache/androidintent-meta.json');
  const development=json('./archive/sequence/development.json'),policy=json('../demo/sequence-policy.json');
  for(const {id,curve} of development){
    assert.equal(meta[id].sha256,digest('./cache/'+id+'.jsonl'),id+' cache hash');
    assert.deepEqual(policy[id],curve[0].rule,id+' development policy');
  }
  const report={protocol:'群体先验仅来自训练用户。开发集选门槛，留出集逐人按时间回放，先出预测再写真实结果。意图、事件与任务边界假定能获得真实历史标签。序列评测和真机控件评测分开报告。',public:[],device:[],
    policyHash:digest('../demo/sequence-policy.json')};
  for(const {id,samples,...info} of batches('test')){
    assert.equal(info.splitHash,development.find(d=>d.id===id).splitHash);
    const rows=compare(samples,id);
    const item={id,...info,...scores(rows),sourceHash:meta[id].sha256,
      classes:new Set(rows.map(s=>s.y)).size,cold:samples.filter(s=>!s.evidence).length};
    if(id==='task'){
      item.binary=Object.fromEntries(Object.keys(item.modes).map(k=>[k,classify(rows,k)]));
      item.note+=' 新任务 F1 为 '+item.binary.adaptive.f1.toFixed(3)+'。';
    }
    if(id==='androidintent'||id==='lsapp'){
      const {train,test}=divide(id,read(id));
      item.pastSessions=scores(compare(replay(id,train,test,{previousSessionsOnly:true}),id));
      assert.equal(item.pastSessions.n,rows.length);
      const m=item.pastSessions.modes;
      item.note+=' 仅使用已结束会话时，固定门槛与自适应的 Top 1 分别为 '+pct(m.fixed.top1,rows.length)+' 和 '+pct(m.adaptive.top1,rows.length)+'。';
    }
    if(id==='androidintent'){
      const s=item.active=scores(rows.filter(r=>!['wait','finished'].includes(r.y)));
      item.note+=' 排除等待和结束后的 '+s.n+' 步中，两者分别命中 '+s.modes.fixed.top1+' 和 '+s.modes.adaptive.top1+' 次。';
    }
    report.public.push(item);
  }
  const {behavior,button,details,routeChecks}=phoneScores();
  for(const [id,title,rows] of [['behavior','行为类别',behavior],['button','具体控件',button]]){
    const item={id,title,target:'单台测试机 · 脚本模拟用户',...scores(rows,true),archived:metrics(rows,'archived'),
      note:id==='behavior'?'同一份模型输出、同一批 64 条历史。含 36 条原始记忆和 28 条前期已核验点击。':'沿用同一页面的候选控件，未给出具体按钮也计入分母。'};
    if(id==='behavior'){
      for(const m of [...Object.values(item.modes),item.archived])delete m.top3;
      item.note+=' 变化来自一条地点检索。两次同类地点都先看详情，本次保留了模型首选，将路线留作备选。另有 '+routeChecks.length+' 次路线重排通过意图与动作一致性检查。';
    }
    report.device.push(item);
  }
  report.deviceCases=details;
  report.routeChecks=routeChecks;
  return report;
}
if(import.meta.main){
  const report=evaluate();
  for(const item of [...report.public,...report.device]){
    const {id,n,users,modes,delta}=item;
    console.log(id,n,users,Object.entries(modes).map(([k,m])=>k+' '+m.top1+' ('+pct(m.top1,n)+')').join(' | '),delta);
  }
  publishFile('archive/sequence/results.json',report);
  publishFile('report.html',render(report));
}
