import {readFileSync,existsSync,mkdirSync,appendFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {decision} from '../demo/destination.mjs';
import {invoke,systemPrompt,model} from '../demo/model.mjs';
import {digest} from './real-controls.mjs';
import {traces,request} from './dependency-traces.mjs';

const cache=new URL('./cache/destination-apps-v3.jsonl',import.meta.url);
export const fingerprint=payload=>digest([model,systemPrompt(payload.destination_mode),payload]);
export function loadAnswers(){
  if(!existsSync(cache))return new Map();
  return new Map(readFileSync(cache,'utf8').trim().split(/\r?\n/).filter(Boolean)
    .map(l=>{const r=JSON.parse(l);return [r.key,r]}));
}
export const asDirect=p=>({...p,destination_mode:'direct'});
export function requests(rows){
  const jobs=new Map();
  for(const row of rows){
    if(row.y===null)continue;
    for(const screen of [false,true])for(const prefixOnly of [false,true]){
      const payload=request(row,screen,prefixOnly);
      if(payload.app_choices.length>=2)jobs.set(fingerprint(payload),payload);
    }
  }
  return jobs;
}

async function answer(key,payload){
  const t=performance.now();
  for(let i=0;;i++){
    try{
      const result=await invoke(payload);
      const d=decision(payload,result.proposal?.destination);
      const {task,stage,intent,actions,branch,entity,prior,start,evidence}=result.proposal??{};
      const proposal={task,stage,intent,actions,branch,entity,prior,start,evidence};
      return {key,proposal,mode:payload.destination_mode,model:result.model,ms:Math.ceil(performance.now()-t),
        answer:d,tokens:result.tokens};
    }catch(error){
      if(/HTTP 4(?!29)|配置/.test(error.message))throw error;
      if(i===2)return {key,mode:payload.destination_mode,model,ms:Math.ceil(performance.now()-t),
        answer:{order:[],reason:'failed'}};
      await wait(1200*(i+1));
    }
  }
}
if(import.meta.main){
  if(process.argv[2]!=='--capture'||!process.argv[3])throw Error('Pass --capture <local root> to send model inputs');
  if(!process.env.DEEPSEEK_API_KEY)throw Error('DeepSeek key not configured');
  mkdirSync(new URL('./cache/',import.meta.url),{recursive:true});
  const old=loadAnswers(),jobs=requests(traces(process.argv[3]));
  const missing=[...jobs.entries()].filter(([k])=>!old.has(k));
  console.log('Distinct requests',jobs.size,'pending',missing.length);
  const queue=missing.values();
  let completed=0,failed=0;
  async function worker(){
    for(const [key,payload] of queue){
      const r=await answer(key,payload);
      if(r.answer.reason==='failed'&&++failed>5)throw Error('Repeated upstream failures');
      appendFileSync(cache,JSON.stringify(r)+'\n');
      if(++completed%80===0||completed===1)console.log(completed,r.mode,r.answer.reason,r.ms,'ms');
    }
  }
  await Promise.all(Array.from({length:10},worker));
  console.log({completed,failed});
}
