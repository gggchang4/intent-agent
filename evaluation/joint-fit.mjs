import {ids,setup,replaySix,measure,names} from './joint-benchmark.mjs';
import {evaluateDev,userFolds} from './selection.mjs';
import {publishDevelopment} from './artifacts.mjs';
import reference from './archive/joint/joint-reference.json' with {type:'json'};

export {userFolds};

const score=d=>10*d.top1+5*d.current+d.top3;
function validate(folds,config){
  const totals={n:0,current:0,top1:0,top3:0,discounted:0};
  for(const fold of folds){
    const part=evaluateDev(fold,config);
    for(const k of Object.keys(totals))totals[k]+=part[k];
  }
  return totals;
}
const stable=(a,b)=>a.top1>=b.top1&&a.current>=b.current&&score(a)>=score(b);
const improvement=(a,b)=>(score(a)-score(b))/a.n;

// First select the current recognizer. Next evaluate the entire feedback loop
// without teacher forcing. No test metrics enter either selection criterion.
export function fitDev(env){
  if(!Object.hasOwn(reference,env.id))throw Error('Missing reference policy: '+env.id);
  const local=[];
  for(const appStrength of [1,5,15])for(const localCount of [0,12,60])
    local.push(evaluateDev(env,{appStrength,local:localCount},'recognition'));
  local.sort((a,b)=>b.current-a.current||b.current3-a.current3);
  const original=reference[env.id],base=evaluateDev(env,original);
  const search=[base],folds=userFolds(env.train);
  base.cv=validate(folds,original);
  for(const width of [4,8])for(const coverage of [.25,.5,1])
    for(const power of [0,.55,1,1.5])for(const strength of [original.strength,original.strength/2]){
      const config={...original,...local[0].config,width,coverage,power,strength};
      search.push(evaluateDev(env,config));
    }
  search.sort((a,b)=>score(b)-score(a));
  // Recheck finalists on training users only, each scored out of fold. A gain
  // on a single split cannot replace the frozen policy.
  const shortlist=search.filter(d=>d!==base&&stable(d,base));
  for(const candidate of shortlist)candidate.cv=validate(folds,candidate.config);
  const candidates=[base,...shortlist.filter(d=>stable(d.cv,base.cv))];
  const floor=d=>Math.min(improvement(d,base),improvement(d.cv,base.cv));
  candidates.sort((a,b)=>floor(b)-floor(a));
  const best=candidates[0].config;
  const {rows}=replaySix(env,best);
  const modes=Object.fromEntries(names.map(k=>[k,measure(rows,k)]));
  return {id:env.id,selected:best,reference:base,local,search,modes};
}
if(import.meta.main){
  const development=ids.map(id=>{
    const report=fitDev(setup(id,'dev'));
    console.log(id,report.search.find(c=>c.config===report.selected));
    return report;
  });
  publishDevelopment('joint',development);
}
