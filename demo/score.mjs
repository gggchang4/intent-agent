// 只比较预测截点之后的标注。无指定下一步的测试用例单列空答结果。
export function score(row) {
  const {output:o,gold:g,latency_ms:ms}=row;
  const v=row.frames.at(-1).current_view;
  const expected=g.action;
  const exact = k => {
    if(!o) return false;
    if(!expected) return !o.next_actions.length;
    const ctrl=v?.targets[expected.target_id];
    if (!ctrl || o.observed.view !== v.window+':'+v.id || v.app_id!==o.observed.foreground_app_id) return false;
    return o.next_actions.slice(0,k).some(a=>a.type===expected.type && a.target_id===expected.target_id &&
      a.operation===ctrl.operation);
  };
  const next=o?.next_tasks[0];
  return {
    task:!!o && (o.current_task?.task_type??null)===g.task_type,
    stage:!!o && (o.current_task?.stage??null)===g.stage,
    intent:!!o && (o.user_intents[0]?.intent_type??null)===g.intent,
    action:exact(1),action_top3:exact(3),
    next_task:!!o && (next?.task_type??null)===g.next_task_type && (next?.transition??null)===g.transition,
    on_time:g.observed_delay_ms==null ? null : exact(1)&&ms<g.observed_delay_ms
  };
}

export function summarize(rows){
  const positive=rows.filter(r=>r.gold.action);
  const transitions=rows.filter(r=>r.gold.next_task_type);
  const scored=(set,key)=>[set.filter(r=>r.scores[key]).length,set.length];
  const times=rows.filter(r=>r.output).map(r=>r.latency_ms).sort((a,b)=>a-b);
  const q=p=>times[Math.ceil(times.length*p)-1]??null;
  return {n:rows.length, failed:rows.filter(r=>!r.output).length,
    task:scored(rows,'task'),stage:scored(rows,'stage'),intent:scored(rows,'intent'),
    action:scored(positive,'action'),action_top3:scored(positive,'action_top3'),
    abstention:scored(rows.filter(r=>!r.gold.action),'action'),
    next_task:scored(transitions,'next_task'), next_task_abstention:scored(rows.filter(r=>!r.gold.next_task_type),'next_task'),
    on_time:scored(positive,'on_time'),p50_ms:q(.5),p95_ms:q(.95),
    tokens:rows.reduce((s,r)=>s+(r.tokens?.input??0)+(r.tokens?.output??0),0)};
}
