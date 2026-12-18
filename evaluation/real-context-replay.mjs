// Same users, chronological split, first focused tree, target and scorer as real-replay.
// Only the observation adapter and the cached proposals differ.
import assert from 'node:assert/strict';
import {digest} from './real-controls.mjs';
import {loadReplies} from './real-model.mjs';
import {checkReplay,heldout,replayPerson} from './real-replay.mjs';
import {contextPeople,historyEntry,requests,richPrefix,requestFrames} from './real-context.mjs';
import {frozen} from './real-context-model.mjs';
import {engineHash} from './unseen.mjs';

export const contextSource={
  prefix:richPrefix,completed:historyEntry,
  key:(frames,v)=>digest(requestFrames(frames,v)),
  // New text (for example the next chat message) alone must never define novelty.
  signature:({app,ui})=>digest([app,ui.page.replace(/[?#].*/,'').replace(/\d+/g,'#'),
    ui.labels,[...new Set(ui.ids.map(k=>k.replace(/\d+/g,'#')))].sort()])
};

const count=(rows,predicate)=>rows.filter(predicate).length;
const novel=r=>r.slice==='new_controls'&&r.knownApp;
const hit=(r,m)=>r.picks[m][0]===r.y;
const histogram=values=>Object.fromEntries(Object.entries(Object.groupBy(values,v=>v))
  .sort(([a],[b])=>a.localeCompare(b,'en')).map(([k,v])=>[k,v.length]));
const methods=['back','path','nearest','semantic','prior','adaptive'];

export function compare(rows){
  const top=n=>Object.fromEntries(methods.filter(m=>n===1||m!=='back')
    .map(m=>[m,count(rows,r=>r.picks[m].slice(0,n).includes(r.y))]));
  const pair=other=>({
    gain:count(rows,r=>hit(r,'adaptive')&&!hit(r,other)),
    loss:count(rows,r=>!hit(r,'adaptive')&&hit(r,other))
  });
  return {n:rows.length,users:new Set(rows.map(r=>r.user)).size,top1:top(1),top3:top(3),
    supported:count(rows,r=>r.supported),applied:count(rows,r=>r.applied),
    changed:count(rows,r=>r.picks.prior[0]!==r.picks.adaptive[0]),vsPrior:pair('prior'),vsNearest:pair('nearest')};
}

function coverage(rows){
  return {n:rows.length,withText:count(rows,r=>r.hasText),withClock:count(rows,r=>r.realClock),
    named:count(rows,r=>r.taskNamed),stage:count(rows,r=>r.hasStage),resolved:count(rows,r=>r.resolved),
    intent:count(rows,r=>r.intentType&&r.intentType!=='other'),
    historyMatch:count(rows,r=>r.matched>=3),comparison:count(rows,r=>r.matched>=3&&r.comparison>=3),
    applied:count(rows,r=>r.applied),reasons:histogram(rows.map(r=>r.reason))};
}
const users=rows=>[...new Set(rows.map(r=>r.user))].map(u=>compare(rows.filter(r=>r.user===u)));

export async function evaluate(people,outputs,generic){
  const rows=[],controls=[],timed=[];
  for(const person of people){
    const original=await replayPerson(person,generic);
    const full=await replayPerson(person,outputs,{source:contextSource});
    const deadline=await replayPerson(person,outputs,{source:contextSource,timed:true});
    assert.equal(original.length,full.length);
    assert.equal(deadline.length,full.length);
    for(const [i,r] of full.entries()){
      const old=original[i],limited=deadline[i];
      for(const row of [old,limited]){
        assert.equal(row.y,r.y);
        assert.equal(row.app,r.app);
        assert.deepEqual(row.picks.prior,r.picks.prior);
      }
      rows.push(r);
      controls.push(old);
      timed.push(limited);
    }
  }
  const trees=rows.filter(r=>r.hasUI),delivered=timed.filter(r=>r.hasUI);
  const same=(pred)=>rows.filter((r,i)=>pred(controls[i]));
  const oldSubset=controls.filter(r=>r.hasUI);
  const paired=same(r=>r.hasUI);
  const oldNovel=same(novel);
  assert.ok(paired.every(r=>r.hasUI));
  const durations=trees.map(r=>r.latency).filter(Number.isFinite).sort((a,b)=>a-b);
  const quantile=p=>durations[Math.ceil(p*durations.length)-1]??null;
  const gate=trees.filter(r=>r.resolved);
  return {
    all:compare(rows),focused:compare(trees),withoutNeighbors:compare(trees.filter(r=>!r.supported)),
    matched:compare(trees.filter(r=>r.supported)),byUser:users(trees),
    controls:{before:compare(oldSubset),after:compare(paired),coverageBefore:coverage(oldSubset),
      coverageAfter:coverage(paired),novelBefore:compare(controls.filter(novel)),novelAfter:compare(oldNovel),
      novelOnPath:compare(same(r=>r.hasUI&&r.hasPath&&!r.repeated)),novelCoverage:coverage(oldNovel),
      newPath:compare(same(r=>r.hasUI&&!r.hasPath))},
    structure:{novel:compare(trees.filter(novel)),novelCoverage:coverage(trees.filter(novel)),
      first:compare(trees.filter(r=>novel(r)&&r.firstTest)),
      onPath:compare(trees.filter(r=>r.hasPath&&!r.repeated)),newPath:compare(trees.filter(r=>!r.hasPath))},
    destination:{viaHome:compare(rows.filter(r=>r.viaHome)),
      direct:compare(rows.filter(r=>!r.viaHome)),outside:count(rows,r=>!r.inPool)},
    coverage:coverage(trees),resolved:compare(gate),applied:compare(trees.filter(r=>r.applied)),
    withText:coverage(trees.filter(r=>r.hasText)),withoutText:coverage(trees.filter(r=>!r.hasText)),
    withClock:coverage(trees.filter(r=>r.realClock)),
    adequate:compare(trees.filter(r=>r.priorSessions>=6)),
    support:histogram(gate.map(r=>[Math.min(3,r.matched??0),Math.min(3,r.comparison??0)].join('/'))),
    replayTime:{p50:quantile(.5),p90:quantile(.9),p95:quantile(.95),
      conservative:count(trees,r=>r.ready),optimistic:count(trees,r=>r.possible),
      timed:compare(delivered),coverage:coverage(delivered)}
  };
}

export async function report(root){
  const people=contextPeople(root),outputs=frozen(),generic=loadReplies();
  const jobs=[...requests(people)];
  const keys=new Set(jobs.map(q=>q.key));
  const rejected=jobs.filter(j=>outputs.get(j.key)?.rejected==='invalid_candidate');
  assert.equal(count(jobs,r=>outputs.get(r.key)?.model==='deepseek-flash')+rejected.length,jobs.length,
    'Missing full-context replies');
  const comparison=await evaluate(people,outputs,generic);
  assert.equal(comparison.focused.n,count(jobs,r=>!r.learning));
  return {engine:engineHash(),source:'next_different_app_offline_first_focused_tree',heldout:heldout(people),
    model:'deepseek-flash',requests:keys.size,training:count(jobs,r=>r.learning),test:count(jobs,r=>!r.learning),
    rejected:{training:count(rejected,r=>r.learning),test:count(rejected,r=>!r.learning)},...comparison};
}
if(import.meta.main){
  if(!process.argv[2])throw Error('Expected a local recording root');
  const result=await report(process.argv[2]);
  if(process.argv[3]==='--check')checkReplay(result,process.argv[4]);
  else console.log(JSON.stringify(result,null,2));
}
