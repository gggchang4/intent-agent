import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {classify,fitRecognizer,jointStream,observe} from '../demo/joint.mjs';
import {hash,scored} from './benchmark.mjs';

// Assign whole users, with the same fold membership and training order in both searches.
export function userFolds(users) {
  const ordered=users.map(u=>[hash('review/'+u.user),u]).sort(([a],[b])=>a.localeCompare(b)).map(([,u])=>u);
  const count=5;
  return Array.from({length:count},(_,i)=>({
    users:ordered.filter((_,k)=>k%count===i),
    model:fitRecognizer(ordered.filter((_,k)=>k%count!==i))
  }));
}

// Advance even at a segment boundary. Only same-segment pairs contribute to the scores.
export function evaluateDev({model,users},config,mode='joint') {
  const localOnly=mode==='recognition';
  let n=0,current=0,current3=0,top1=0,top3=0,discounted=0;
  for(const {events} of users){
    let prev;
    const stream=localOnly?null:jointStream(model,config);
    for(const [i,event] of events.entries()){
      const o=observe(event);
      const guess=localOnly?{current:classify(model,config,o,prev)}:stream.advance(o);
      prev=o;
      if(!scored(events,i))continue;
      n++;
      if(mode!=='next'){
        current+=guess.current[0].label===event.y;
        current3+=guess.current.slice(0,3).some(c=>c.label===event.y);
      }
      if(localOnly)continue;
      discounted+=guess.memory_weight<1;
      const target=events[i+1].y;
      top1+=guess.next[0].label===target;
      top3+=guess.next.some(c=>c.label===target);
    }
  }
  return mode==='next'?{n,top1,top3}:{config,n,current,current3,top1,top3,discounted};
}

// A null next policy is a valid winner. An absent policy or an untried winner is not.
export function selectionFor(development,id,policies,field) {
  const entries=development.filter(d=>d.id===id);
  assert.equal(entries.length,1,id+' expected one development record');
  const fit=entries[0];
  assert.ok(Object.hasOwn(policies,id),id+' missing policy');
  assert.deepEqual(fit.selected,policies[id],id+' policy differs from development selection');
  const selected=fit.search.find(candidate=>isDeepStrictEqual(candidate[field],fit.selected));
  assert.ok(selected,id+' selected policy missing from search');
  return {fit,selected};
}
