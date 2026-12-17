import {ids,setup} from './joint-benchmark.mjs';
import {evaluateDev,userFolds} from './selection.mjs';
import {publishDevelopment,recognitionPolicies} from './artifacts.mjs';

function* candidates(){
  yield null;
  for(const recent of [0,.5,1,1.5,2]){
    for(const hourRadius of recent?[null,2]:[null]){
      for(const app of [0,.25,.5,1]){
        if(recent||app)yield {recent,app,hourRadius,halfLife:30,appStrength:6};
      }
    }
  }
}

export function fitNext(env,policies=recognitionPolicies().policies){
  if(!Object.hasOwn(policies,env.id) || !policies[env.id])throw Error('Missing recognition policy: '+env.id);
  const folds=userFolds(env.train);
  const search=[];
  for(const next of candidates()){
    const policy={...policies[env.id],next};
    const dev=evaluateDev(env,policy,'next');
    const parts=folds.map(f=>evaluateDev(f,policy,'next'));
    const sum=key=>parts.reduce((v,x)=>v+x[key],0);
    const cv={n:sum('n'),top1:sum('top1'),top3:sum('top3')};
    search.push({next,dev,cv,folds:parts.map(x=>x.top1)});
  }
  const base=search[0];
  let best=base,score=0;
  for(const item of search.slice(1)){
    if(item.folds.filter((hits,i)=>hits>base.folds[i]).length<4)continue;
    if(item.dev.top3<base.dev.top3||item.cv.top3<base.cv.top3)continue;
    const gain=Math.min((item.dev.top1-base.dev.top1)/base.dev.n,(item.cv.top1-base.cv.top1)/base.cv.n);
    if(gain>score){best=item;score=gain}
  }
  return {id:env.id,sourceHash:env.saved.sourceHash,splitHash:env.saved.splitHash,
    recognition:policies[env.id],selected:best.next,search};
}

if(import.meta.main){
  const {policies}=recognitionPolicies();
  const dev=ids.map(id=>{
    const result=fitNext(setup(id,'dev'),policies);
    console.log(id,result.search[0],result.search.find(x=>x.next===result.selected));
    return result;
  });
  publishDevelopment('next',dev);
}
