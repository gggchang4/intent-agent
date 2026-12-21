import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { predict,prepare } from '../demo/engine.mjs';
import { refine } from '../demo/refine.mjs';
import { labels } from '../demo/model.mjs';
import { cleanVideoFrames } from './video-cards.mjs';
import { isCurrent } from '../replay/chain.mjs';

const root=new URL('results/',import.meta.url);
const saved=new URL('v2/',import.meta.url);
export function check(row,frames,output){
  const expected=row.gold.action;
  const ctx=prepare(frames);
  const target=ctx.options.find(c=>c.target_id===expected.target_id&&c.type===expected.type);
  const bound=target && output && isCurrent(output,ctx.last);
  const rank=bound ? output.next_actions.findIndex(a=>a.type===expected.type&&a.target_id===target.target_id&&
    a.object_id===target.object_id&&a.operation===target.operation)+1 : 0;
  // 仅给点击后确实发生独立任务切换的截点打分，终点未知不作负例。
  const transition=row.gold.next_task_type;
  const match=t=>!!t && t.task_type===transition && t.transition==='new' &&
    t.app_id===ctx.v.app_id && t.object_id===target.object_id &&
    output.next_actions.some(a=>a.id===t.via_action_id&&a.target_id===target.target_id&&a.type===expected.type);
  const ood=ctx.last.context.foreground_app_id==='com.huawei.hmos.clock';
  return {task:ood?null:output?.current_task?.task_type===row.gold.task_type,
    intent:ood?null:output?.user_intents?.[0]?.intent_type===row.gold.intent,
    action:rank===1,action_top3:rank>0&&rank<=3,
    next_task:transition?Boolean(bound&&match(output.next_tasks[0])):null};
}

async function run(){
  const rows=[];
  for(const file of (await readdir(root)).filter(f=>f.endsWith('.json')).sort()){
    const row=JSON.parse(await readFile(new URL(file,root),'utf8'));
    if(!row.audit.verified)throw Error('未核验的原始记录');
    rows.push(row);
  }
  const proof=JSON.parse(await readFile(new URL('evidence.json',import.meta.url),'utf8'));
  const cases=[];
  for(const r of rows){
    const frames=cleanVideoFrames(r.frames);
    const start=performance.now();
    let run;
    try { run=await predict(frames,[]); }
    catch(e){run={output:null,error:e.message,latency_ms:Math.round(performance.now()-start)};}
    const fixed=refine(prepare(r.frames),r.output);
    const evidence=proof.find(p=>p.receipt_id===r.audit.receipt_id);
    if(!evidence)throw Error('缺少原始回执');
    const gold={...r.gold};
    const next=rows.find(row=>row.frames.at(-1).session===r.frames.at(-1).session &&
       row.frames.at(-1).seq===r.frames.at(-1).seq+1 && row.frames.at(-1).action?.target_id===gold.action.target_id);
    if(next&&next.gold.task_type!==gold.task_type && /驾车方案|公共交通方案/.test(evidence.postcondition)){
      gold.next_task_type=next.gold.task_type;gold.transition='new';
    }
    const item={id:r.id,title:r.title,frames,memory:[],gold,...run};
    const baseline=check(item,r.frames,r.output);
    const frozen=check(item,r.frames,fixed);
    const scores=check(item,frames,run.output);
    cases.push({...item,scores,baseline,frozen,
      original:{action:r.output.next_actions[0]?.label??null,latency_ms:r.latency_ms,controls:r.audit.candidate_count}});
    console.log(r.id,run.error??run.model,run.latency_ms,run.output?.next_actions[0]?.label,JSON.stringify(scores));
  }
  const report={generated_at:new Date().toISOString(),model:'Agent 1 v2 · 真机轨迹回放',
    labels:{...labels,place_lookup:'查找地点',clock_browse:'浏览时钟',explore_clock:'探索时钟功能'},cases};
  await mkdir(saved,{recursive:true});
  const failed=cases.some(c=>!!c.error);
  await writeFile(new URL(failed?'incomplete.json':'replay.json',saved),JSON.stringify(report,null,2)+'\n');
  if(failed)process.exitCode=1;
}
if(process.argv[1] && (await import('node:url')).pathToFileURL(process.argv[1]).href===import.meta.url)await run();
