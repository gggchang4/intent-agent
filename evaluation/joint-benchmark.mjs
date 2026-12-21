import {readFileSync} from 'node:fs';
import {divide,pairs,hash,metrics,pairedChanges,scored} from './benchmark.mjs';
import {population,userSequence} from '../demo/sequence.mjs';
import {selectSequence,intentSession,intentProfiles} from '../demo/sequence-engine.mjs';
import {classify,observe,fitRecognizer,jointStream} from '../demo/joint.mjs';

export const ids=intentProfiles;
export const names=['oracle','teacher','hard','jointOracle','jointTeacher','joint'];
export const json=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8'));
export function setup(id,split) {
  if(!ids.includes(id)||!['dev','test'].includes(split))throw Error('unknown task or split');
  const bytes=readFileSync(new URL('cache/'+id+'.jsonl',import.meta.url));
  const sourceHash=hash(bytes);
  if(sourceHash!==json('cache/manifest.json').datasets[id]?.sha256)throw Error('dataset changed: '+id);
  const groups=divide(id,bytes.toString('utf8').trim().split('\n').map(JSON.parse));
  const splitHash=hash(JSON.stringify(Object.entries(groups).map(([k,v])=>[k,v.map(u=>u.user).sort()])));
  // Only the held-out comparison needs the previous experiment's scores.
  const saved=split==='test'?json('archive/sequence/results.json').public.find(d=>d.id===id):{id,sourceHash,splitHash};
  if(sourceHash!==saved?.sourceHash||splitHash!==saved.splitHash)throw Error('dataset or split changed');
  const model=fitRecognizer(groups.train);
  const prior=population(groups.train.flatMap(u=>[...pairs(id,u.events)]));
  return {id,prior,model,train:groups.train,users:groups[split],saved};
}
export const label=entry=>entry.label;
function hardStream(env,config,history=userSequence(env.prior),previous=null){
  function step(input,truth,emit=true){
    const o=observe(input);
    const current=truth?[truth]:classify(env.model,config,o,previous?.o).map(label);
    if(previous&&o.s===previous.o.s)history.observe({key:previous.key},current[0]);
    previous={o,key:current[0]};
    if(!emit)return;
    const next=selectSequence(history.propose({key:current[0]}),env.id).adaptive;
    return {current,next};
  }
  return {advance:o=>step(o,null),confirm:(o,y)=>step(o,y),roll:(o,y)=>step(o,y,false),
    fork:()=>hardStream(env,config,history.fork(),previous)};
}
const unpack=result=>({current:result.current.slice(0,3).map(label),next:result.next.map(label)});
export {scored};

// Oracle branches alone have label access. teacher is a one-step fork made before
// the current label is disclosed. The two online systems never receive a label.
export function replaySix(env,config,{withDepth=false}={}){
  const rows=[],depth=[],pulse=[];
  const widths=[0,1,5,20,50,'all'];
  for(const {user,events} of env.users){
    const gold=hardStream(env,config),hard=hardStream(env,config);
    const jointGold=jointStream(env.model,config),joint=intentSession(env.model,config);
    const noFeedback=jointStream(env.model,{...config,power:0});
    const unpersonalized=jointStream(env.model,{...config,personal:false});
    const suffixes=[],obs=events.map(observe);
    for(const [i,o] of obs.entries()){
      const trialHard=gold.fork(),trialJoint=jointGold.fork();
      const teacher=trialHard.advance(o),jtRaw=trialJoint.advance(o),jt=unpack(jtRaw);
      // Swap the full posterior before truncating labels for Top 3 scoring.
      const reversed=unpack(joint.fork().holdCurrent(o,jtRaw.current));
      const estimated=hard.advance(o),online=joint.user.advance(o),live=unpack(online);
      const frozen=unpack(jointGold.fork().holdCurrent(o,online.current));
      const independent=unpack(noFeedback.advance(o));
      const noMemory=unpack(unpersonalized.advance(o));
      // Each possible split advances once per observation. Read all horizons
      // from that stream without reconstructing the same intervening suffix.
      if(withDepth){
        const hits={0:[teacher.next[0],jt.next[0]],all:[estimated.next[0],live.next[0]]};
        const evaluate=i>=50&&scored(events,i);
        for(const {start,a,b} of suffixes){
          const k=i-start;
          // The hard classifier is independent of past labels.
          if(evaluate&&widths.includes(k)){
            hits[k]=[a.confirm(o,estimated.current[0]).next[0],b.advance(o).next[0].label];
          }else{
            a.roll(o,estimated.current[0]);
            b.roll(o);
          }
        }
        if(evaluate)depth.push({user,y:events[i+1].y,hits});
        if(suffixes.length===50)suffixes.shift();
        suffixes.push({start:i,a:trialHard.fork(),b:trialJoint.fork()});
      }
      const oracle=gold.confirm(o,events[i].y),jo=unpack(jointGold.confirm(o,events[i].y));
      if(!scored(events,i))continue;
      const row={user,i,truth:events[i].y,y:events[i+1].y,oracle,teacher,hard:estimated,
        jointOracle:jo,jointTeacher:jt,joint:live,frozen,independent,noMemory,reversed};
      rows.push(row);
      // One shared recognition miss. Restore true observations in between probes,
      // and make the probe itself model-only. No probe can affect another.
      if(withDepth&&i+51<events.length&&events[i+51].s===o.s&&
          jt.current[0]!==row.truth&&teacher.current[0]!==row.truth){
        const probes={};
        for(let h=1;h<=50;h++){
          const next=obs[i+h];
          if([1,5,20,50].includes(h)){
            probes[h]=[trialHard.fork().advance(next).next[0],trialJoint.fork().advance(next).next[0].label];
          }
          trialHard.roll(next,events[i+h].y);
          trialJoint.confirm(next,events[i+h].y);
        }
        pulse.push({start:rows.length-1,probes});
      }
    }
  }
  const impulse=withDepth?[1,5,20,50].map(h=>{
    const result={h,n:pulse.length};
    for(const [idx,key] of ['teacher','jointTeacher'].entries()){
      const list=pulse.map(({start,probes})=>{
        const r=rows[start+h];
        if(r.user!==rows[start].user||r.i!==rows[start].i+h)throw Error('invalid probe');
        return {user:r.user,y:r.y,base:r[key].next,probe:[probes[h][idx]]};
      });
      const {changed,gain,loss}=metrics(list,'probe','base');
      result[idx?'joint':'hard']={changed,gain,loss};
    }
    return result;
  }):[];
  return {rows,impulse,depth:withDepth?widths.map(k=>({k,n:depth.length,users:new Set(depth.map(r=>r.user)).size,
    hard:depth.filter(r=>r.hits[k][0]===r.y).length,joint:depth.filter(r=>r.hits[k][1]===r.y).length})):[]};
}

export function measure(rows,mode){
  const list=rows.map(r=>({user:r.user,y:r.y,base:r[mode].next}));
  const {top1,top3,macro}=metrics(list,'base');
  return {current:rows.filter(r=>r.truth===r[mode].current[0]).length,
    current3:rows.filter(r=>r[mode].current.includes(r.truth)).length,top1,top3,macro};
}
export function change(rows,from,to,field='next'){
  const list=rows.map(r=>({user:r.user,y:field==='current'?r.truth:r.y,
    fixed:r[from][field],adaptive:r[to][field]}));
  const {gain,loss,changed}=metrics(list,'adaptive','fixed');
  return {gain,loss,changed,...pairedChanges(list)};
}
