// Online capture is explicit. Replays only consume exact input + prompt matches.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,appendFileSync} from 'node:fs';
import {semanticInput} from '../demo/semantic-options.mjs';
import {model,invoke,systemPrompt} from '../demo/model.mjs';
import {prepare,engineVersion} from '../demo/engine.mjs';
import {traces} from './application-traces.mjs';
import {requests,stored,inputs} from './llm-final-data.mjs';
import {cohort,item,replies,digest} from './capability-midpoint.mjs';

export const arms=Array.from({length:8},(_,i)=>i.toString(2).padStart(3,'0'));
export const flags=id=>({input:id[0]==='1',vocabulary:id[1]==='1',reasoning:id[2]==='1'});
export const keyOf=(p,f)=>digest([engineVersion,model,systemPrompt(p.destination_mode,f),p]);
export const capturePath=new URL('./cache/semantic-ablation-v1.jsonl',import.meta.url);
export function captures(){
  const old=stored();
  for(const [key,r] of replies('finger'))old.set(key,r);
  if(existsSync(capturePath)){
    for(const line of readFileSync(capturePath,'utf8').split(/\r?\n/).filter(Boolean)){
      const row=JSON.parse(line);
      assert.ok(!old.has(row.key));
      old.set(row.key,row);
    }
  }
  return old;
}
export async function naturalRows(root,signals=true){
  const rows=traces(root).filter(r=>!r.learn&&r.y);
  assert.equal(rows.length,394);
  const extra=signals?(await import('./ablation-signals.mjs')).buildSignals(root,rows):[];
  if(signals)assert.equal(extra.length,rows.length);
  return rows.map((row,i)=>({row,signals:extra[i]}));
}
export async function jobsFor(root,phase){
  const jobs=new Map(),known=captures();
  function collect(p,prefix,signals,selected){
    for(const id of selected){
      const f=flags(id),payload=semanticInput(p,{prefix},f,signals),key=keyOf(payload,f);
      if(id==='000')assert.ok(known.has(key),'Baseline mismatch');
      if(!known.has(key))jobs.set(key,{payload,f});
    }
  }
  for(const r of cohort('finger')){
    const {frames}=item('finger',r);
    collect(prepare(frames).payload,frames,null,arms);
  }
  const extra=phase!=='base';
  const selected=arms.filter(a=>extra||!flags(a).input);
  for(const {row,signals} of await naturalRows(root,extra)){
    for(const screen of [false,true]){
      const p=requests(row,screen)[1];
      collect(p,inputs(row,screen),signals?.[screen?'view':'entry'],selected);
    }
  }
  return jobs;
}
if(import.meta.main){
  const [root,flag,phase='all']=process.argv.slice(2);
  assert.ok(process.env.DEEPSEEK_API_KEY&&model==='deepseek-flash'&&flag==='--capture'&&['base','all'].includes(phase));
  const jobs=await jobsFor(root,phase);
  const queue=[...jobs].sort(([a],[b])=>a.localeCompare(b)).values();
  let done=0,errors=0,stop=false;
  async function worker(){
    for(const [key,{payload,f}] of queue){
      if(stop)return;
      const start=performance.now();
      let result;
      try{result=await invoke(payload,f);}
      catch(e){
        if(/HTTP 4|配置/.test(e.message)||++errors>20){
          stop=true;
          throw Error('Capture interrupted: '+(e.message.match(/HTTP \d+/)?.[0]??e.name));
        }
        result={error:e.name,latency_ms:Math.round(performance.now()-start),model};
      }
      appendFileSync(capturePath,JSON.stringify({key,...result})+'\n');
      if(++done%250===0||done===1)console.log({done,errors});
    }
  }
  console.log({phase,pending:jobs.size});
  await Promise.all(Array.from({length:8},worker));
  console.log({done,errors});
}
