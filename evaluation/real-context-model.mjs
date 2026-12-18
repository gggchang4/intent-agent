import {appendFileSync,readFileSync,existsSync,mkdirSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {prepare,assembleBase} from '../demo/engine.mjs';
import {invokeLegacy} from '../demo/model.mjs';
import {isCurrent} from '../replay/chain.mjs';
import {requests,contextPeople} from './real-context.mjs';

const cache=new URL('./cache/real-context-v1.jsonl',import.meta.url);
export function frozen(){
  const data=existsSync(cache)?readFileSync(cache,'utf8').split(/\r?\n/).filter(Boolean):[];
  return new Map(data.map(line=>{const r=JSON.parse(line);return [r.key,r]}));
}
function slots(p){
  return [p.current_task?.task_type??null,p.current_task?.stage??null,
    p.user_intents[0]?.intent_type??null,p.next_actions.map(a=>[a.type,a.target_id,a.operation]),
    p.next_tasks.map(b=>b.id)];
}
export async function capture({key,input},call=invokeLegacy){
  const ctx=prepare(input),start=performance.now();
  const {output:p,model,tokens}=await call(input,[]);
  const ms=Math.round(performance.now()-start);
  assert.ok(isCurrent(p,ctx.last)&&p.as_of===ctx.last.available_at&&!p.basis&&model==='deepseek-flash');
  const [task,stage,intent]=slots(p);
  const actions=p.next_actions.map(a=>ctx.options.find(c=>c.target_id===a.target_id &&
    c.operation===a.operation && c.type===a.type)?.key);
  assert.ok(actions.every(Boolean));
  const proposal={task,stage,intent,actions,branch:p.next_tasks[0]?.id??null,
    entity:Object.keys(ctx.objects).find(k=>ctx.objects[k]===p.current_task?.object?.id)};
  assert.deepEqual(slots(assembleBase(ctx,proposal)),slots(p));
  return {key,model,ms,proposal,inputTokens:tokens?.input,outputTokens:tokens?.output};
}

if(import.meta.main){
  if(process.argv[2]!=='--capture-context'||!process.argv[3])throw Error('Expected --capture-context <local root>');
  mkdirSync(new URL('./cache/',import.meta.url),{recursive:true});
  const existing=frozen();
  const jobs=[...requests(contextPeople(process.argv[3]))].filter(r=>!existing.has(r.key));
  console.log('Pending',jobs.length);
  let count=0,failures=0;
  for(const job of jobs){
    for(let i=0;;i++){
      try{
        const row=await capture(job);
        appendFileSync(cache,JSON.stringify(row)+'\n');
        if(++count%25===0||count===1)console.log('Captured',count,'latest ms',row.ms);
        break;
      }catch(e){
        if(i===0)console.log('Retry',count,e.name,/(连接|未返回|HTTP|重试|超时|429|候选)/.exec(e.message)?.[1]??'validation');
        if(i>=2){
          if(/候选/.test(e.message)){
            appendFileSync(cache,JSON.stringify({key:job.key,rejected:'invalid_candidate'})+'\n');
            failures++;
            break;
          }
          if(++failures>=3)throw Error('Paused after repeated failures');
          break;
        }
        await pause(1400*(i+1));
      }
    }
  }
  console.log('Completed',count,'failed',failures);
}
