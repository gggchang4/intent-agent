import { isCurrent } from '../replay/chain.mjs';
import { availablePrefix, prepareInput } from './observation.mjs';

// 合成标注只给动作类型和控件，操作与对象由同一截点的候选集合确定。
function matchesAction(action, expected) {
  return !!expected && action?.type===expected.type && action.target_id===expected.target_id &&
    action.operation===expected.operation && action.object_id===expected.object_id;
}

function matchesTransition(o,g,ctx,expected) {
  if(g.next_task_type===null)return o.next_tasks.length===0;
  const next=o.next_tasks[0];
  if(!next || next.task_type!==g.next_task_type || next.transition!==g.transition)return false;
  if(g.action){
    if(!next.via_action_id)return false;
    const via=o.next_actions.find(a=>a?.id===next.via_action_id);
    if(!matchesAction(via,expected) || (expected.object_id!=null && next.object_id!==expected.object_id))return false;
  }
  const paths=ctx.payload.branches.filter(b=>b.type===next.task_type && b.transition===next.transition &&
    (!expected || b.via===expected.key));
  // 支付和通话等新任务的目标应用可能尚未确定。
  if(next.transition==='new')return next.resume_task_id===null &&
    (!paths.length || paths.some(b=>b.app_id==null || b.app_id===next.app_id));

  if(next.transition!=='resume' || !next.resume_task_id || !Array.isArray(o.suspended_tasks))return false;
  const prior=o.suspended_tasks.find(t=>t?.id===next.resume_task_id);
  if(!prior || prior.task_type!==next.task_type || prior.app_id!==next.app_id ||
     !Array.isArray(prior.evidence))return false;
  return paths.some(b=>{
    const source=ctx.events.find(e=>e.seq===b.seq);
    return source && b.app_id===prior.app_id && prior.evidence.includes(b.seq) &&
      (!source.conversation_ref || source.conversation_ref===prior.conversation_ref);
  });
}

// 旧版本的整份预测不参加命中或空答判断。
export function score(row) {
  const {output:o,gold:g,latency_ms:ms}=row;
  const last=availablePrefix(row.frames)?.at(-1);
  if(!isCurrent(o,last) || !Array.isArray(o.next_actions) || !Array.isArray(o.next_tasks) ||
     !Array.isArray(o.user_intents) ||
     o.prediction_status!==(o.next_actions.length || o.next_tasks.length ? 'ranked' : 'abstained')){
    return {task:false,stage:false,intent:false,action:false,action_top3:false,next_task:false,
      on_time:g.observed_delay_ms==null ? null : false};
  }
  const ctx=prepareInput(row.frames);
  const expected=g.action && ctx.options.find(a=>a.type===g.action.type && a.target_id===g.action.target_id);
  const exact=k=>g.action===null ? o.next_actions.length===0 :
    o.next_actions.slice(0,k).some(a=>matchesAction(a,expected));
  const action=exact(1);
  return {
    task:(o.current_task?.task_type??null)===g.task_type,
    stage:(o.current_task?.stage??null)===g.stage,
    intent:(o.user_intents[0]?.intent_type??null)===g.intent,
    action,action_top3:exact(3),
    next_task:matchesTransition(o,g,ctx,expected),
    on_time:g.observed_delay_ms==null ? null : action&&Number.isFinite(ms)&&ms>=0&&ms<g.observed_delay_ms
  };
}

export function summarize(rows){
  const positive=rows.filter(r=>r.gold.action);
  const transitions=rows.filter(r=>r.gold.next_task_type);
  const scored=(set,key)=>[set.filter(r=>r.scores[key]).length,set.length];
  const times=rows.filter(r=>r.output && !r.error).map(r=>r.latency_ms).sort((a,b)=>a-b);
  const q=p=>times[Math.ceil(times.length*p)-1]??null;
  return {n:rows.length, failed:rows.length-times.length,
    task:scored(rows,'task'),stage:scored(rows,'stage'),intent:scored(rows,'intent'),
    action:scored(positive,'action'),action_top3:scored(positive,'action_top3'),
    abstention:scored(rows.filter(r=>!r.gold.action),'action'),
    next_task:scored(transitions,'next_task'), next_task_abstention:scored(rows.filter(r=>!r.gold.next_task_type),'next_task'),
    on_time:scored(positive,'on_time'),p50_ms:q(.5),p95_ms:q(.95),
    tokens:rows.reduce((s,r)=>s+(r.tokens?.input??0)+(r.tokens?.output??0),0)};
}
