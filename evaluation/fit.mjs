import {batches,comparisons,diagnostics,hash,metrics} from './benchmark.mjs';
import {applicable} from '../demo/memory-policy.mjs';
import {publishFile} from './artifacts.mjs';

export const candidates=[{mode:'off'},{mode:'fixed'}];
for(const min of [1,2,4])for(const strength of [1,4,12])for(const recency of [0,.25]){
  candidates.push({mode:'relative',min,strength,recency});
}
export function tune(samples){
  const conflicts=samples.filter(r=>r.personal[0]!==r.base[0]);
  return candidates.map(rule=>{
    const m=metrics(comparisons(conflicts,e=>applicable(e,rule)),'adaptive');
    return {rule,utility:m.gain-1.25*m.loss,gain:m.gain,loss:m.loss,changed:m.changed};
  }).sort((a,b)=>b.utility-a.utility||a.loss-b.loss||a.changed-b.changed);
}
export function fit(){
  const model={},development=[],baseline=[];
  for(const {id,split,splitHash,samples} of batches('dev')){
    const curve=tune(samples);
    const rule=curve[0].rule;
    model[id]=rule;
    const initial={id,split,splitHash,...diagnostics(samples)};
    baseline.push(initial);
    development.push({...initial,adaptive:metrics(comparisons(samples,e=>applicable(e,rule)),'adaptive'),curve});
  }
  return {'./archive/sequence/baseline-dev.json':baseline,'./archive/sequence/development.json':development,'../demo/sequence-policy.json':model};
}
if(import.meta.main){
  for(const [file,data] of Object.entries(fit())){
    const body=publishFile(file,data);
    console.log(file,hash(body).slice(0,16));
    if(file==='./archive/sequence/development.json')for(const d of data)
      console.log(d.id,d.n,d.fixed.top1,'=>',d.adaptive.top1,d.curve[0]);
  }
}
