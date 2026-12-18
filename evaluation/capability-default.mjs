// Default V8 prompt at first foreground observation. Retain replies locally only.
import assert from 'node:assert/strict';
import {existsSync,readFileSync,appendFileSync} from 'node:fs';
import {traces} from './application-traces.mjs';
import {engineVersion,prepare} from '../demo/engine.mjs';
import {model,systemPrompt,invoke} from '../demo/model.mjs';
import {localProposal} from '../demo/refine.mjs';
import {digest} from './capability-midpoint.mjs';

const file=new URL('./cache/capability/entry-default.jsonl',import.meta.url);
export const signature=payload=>digest([engineVersion,model,systemPrompt(),payload]);
export function savedDefault(){
  const rows=existsSync(file)?readFileSync(file,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse):[];
  const map=new Map(rows.map(r=>[r.key,r]));
  assert.equal(map.size,rows.length);
  return map;
}
if(import.meta.main){
  const [root,flag]=process.argv.slice(2);
  assert.ok(root&&flag==='--capture'&&engineVersion===8&&process.env.DEEPSEEK_API_KEY);
  const cache=savedDefault(),jobs=new Map();
  for(const {learn,y,firstInput} of traces(root)){
    if(learn||!y)continue;
    const ctx=prepare(firstInput),{payload}=ctx;
    assert.ok(!ctx.request&&!localProposal(ctx)&&!payload.app_choices&&!payload.current_view);
    const key=signature(payload);
    if(!cache.has(key))jobs.set(key,payload);
  }
  const queue=jobs.entries();
  let done=0,errors=0;
  async function capture(){
    for(const [key,payload] of queue){
      let reply;
      try{reply=await invoke(payload);}
      catch(e){
        if(/HTTP 4(?!29)|配置/.test(e.message)||++errors>10)throw Error('Upstream error');
        reply={error:e.name};
      }
      appendFileSync(file,JSON.stringify({key,...reply})+'\n');
      if(++done%100===0||done===1)console.log({done,errors});
    }
  }
  console.log({unique:jobs.size});
  await Promise.all(Array.from({length:8},capture));
  console.log({done,errors});
}
