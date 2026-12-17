import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {assemble, forecast, prepare} from './engine.mjs';
import {eligibleHistory} from './habits.mjs';
import {canUseBehavior,canUsePrediction,isCurrent} from '../replay/chain.mjs';
import {behaviorLabels,category,hierarchicalPrediction,learnTrajectory,phasePrediction} from './hierarchy.mjs';

const root=new URL('../device/hierarchy/',import.meta.url);
const read=path=>JSON.parse(readFileSync(new URL(path+'.json',root),'utf8'));
const sample=id=>read('records/'+id);
const records=readdirSync(new URL('records/',root)).filter(f=>f.endsWith('.json')).map(f=>sample(f.slice(0,-5)));
const initial=read('memory'), history=read('validation/memory');
const routes=history.filter(r=>r.prior?.behavior.selected==='plan_route');
const video=history.filter(r=>r.prior?.behavior.selected==='search');
const infer=({frames,raw},h=history,fn=phasePrediction)=>fn(prepare(frames,h),raw);

test('快速预判与无首选动作的完整预测共用页面、截点和行为判断', () => {
  const seen = new Set();
  for (const {id,frames} of records) {
    for (const {available_at:asOf} of frames) {
      const ctx = prepare(frames, [], {asOf});
      const full = assemble(ctx, {task:null, intent:null, actions:[]});
      const quick = forecast(frames, {asOf});
      assert.equal(isCurrent(quick, ctx.last), true, id);
      assert.equal(quick.observed.view, full.observed.view, id);
      assert.deepEqual(quick.next_behavior, full.next_behavior, id);
      assert.deepEqual(quick.next_actions, [], id);
      seen.add(quick.next_behavior?.type);
    }
  }
  for (const type of ['input','tab',undefined]) assert.ok(seen.has(type));
});

test('类别层和按钮层使用同一时效及视图校验，类别空答不会生成可执行的控件',()=>{
  const gate={enabled:true,nowMs:12,deadlineMs:15};
  for(const id of ['hn-1','hc-2','hm-3-1','hv-1-open']){
    const r=sample(id),out=infer(r),last=r.frames.at(-1);
    assert.equal(canUseBehavior(out,last,gate),true);
    assert.equal(canUsePrediction(out,last,gate),out.next_actions.length>0);
    assert.equal(canUseBehavior(out,last,{...gate,nowMs:15}),false);
    assert.equal(canUseBehavior(out,last,{...gate,enabled:false}),false);
    assert.equal(canUseBehavior(out,{...last,revision:last.revision+1},gate),false);
    out.next_behavior.action_ids=['stale'];
    assert.equal(canUseBehavior(out,last,gate),false);
  }
});

function checkLinks(ctx,out){
  const actions=out.next_actions, b=out.next_behavior;
  assert.ok(actions.length<=3);
  assert.equal(new Set(actions.map(a=>a.id)).size,actions.length);
  assert.equal(new Set(actions.map(a=>a.type+'@'+a.target_id)).size,actions.length);
  if(b){
    assert.equal(b.label,behaviorLabels[b.type]);
    assert.deepEqual(b.action_ids,actions.filter(a=>category(a)===b.type).map(a=>a.id));
    if(actions.length)assert.equal(b.type,category(actions[0]));
  }else assert.equal(actions.length,0);
  for(const [idx,a] of actions.entries()){
    assert.equal(a.rank,idx+1);
    assert.equal(a.behavior_type,category(a));
    assert.ok(ctx.options.some(c=>['target_id','object_id','operation','type','label'].every(k=>c[k]===a[k])));
    for(const id of a.intent_ids)assert.ok(out.user_intents.some(i=>i.id===id));
    for(const id of a.memory_refs)assert.ok(out.memory_evidence.some(m=>m.id===id&&m.label===a.label));
  }
  for(const t of [...out.next_tasks,...out.conditional_tasks]){
    const via=actions.find(a=>a.id===t.via_action_id);
    assert.ok(via);
    assert.equal(via.object_id,t.object_id);
    if(t.intent_id)assert.ok(via.intent_ids.includes(t.intent_id));
  }
}

function checkTop(out){
  const [a,...rest]=out.next_actions,[i]=out.user_intents;
  assert.deepEqual(a.intent_ids,[i.id]);
  assert.equal(i.object_id,a.object_id);
  assert.equal(out.current_task.object.id,a.object_id);
  assert.ok(rest.every(c=>!c.intent_ids.includes(i.id)));
}

test('分层回放只读取实时前缀、冻结历史和同一份原始模型输出',()=>{
  const snapshot=structuredClone(history);
  assert.equal(records.length,29);
  for(const r of records){
    const {frames,raw}=structuredClone(r);
    const ctx=prepare(frames,history);
    assert.deepEqual(ctx.payload,prepare(frames,[]).payload,r.id);
    assert.ok(!('user_ref' in ctx.payload.context));
    const first=infer({frames,raw},initial,hierarchicalPrediction);
    assert.deepEqual(first,r.after,r.id);
    checkLinks(ctx,first);
    const phase=phasePrediction(ctx,raw);
    checkLinks(ctx,phase);
    assert.deepEqual(infer({frames,raw},[...history].reverse()),phase,r.id);
    assert.deepEqual(frames,r.frames);
    assert.deepEqual(raw,r.raw);
  }
  assert.deepEqual(history,snapshot);
});

test('独立补测按冻结的验证历史逐条还原阶段预测与引用',()=>{
  const names=readdirSync(new URL('validation/records/',root)).filter(f=>f.endsWith('.json'));
  assert.ok(names.length>0);
  for(const f of names){
    const {frames,raw,after,observed_at}=read('validation/records/'+f.slice(0,-5));
    assert.ok(history.every(m=>Date.parse(m.verified_at)<Date.parse(observed_at)));
    const ctx=prepare(frames,history),result=phasePrediction(ctx,raw);
    assert.deepEqual(result,after,f);
    checkLinks(ctx,result);
  }
});

test('一条核验轨迹只带一条前置转移，未核验、跨窗口和缺少点击凭据时不推断前置记忆',()=>{
  const {frames,actual,audit}=sample('hm-3-2');
  const row=learnTrajectory(frames,actual,audit);
  assert.equal(row.behavior.selected,'filter');
  assert.equal(row.prior.behavior.selected,'plan_route');
  assert.equal(row.prior.scene,routes[0].prior.scene);
  assert.equal(learnTrajectory(frames,actual,{...audit,verified:false}),null);
  for(const mutate of [
    fs=>{fs[0].current_view.window='other'},
    fs=>{fs[1].action.view='old'},
    fs=>{fs[1].action.match='unverified'},
    fs=>{fs[1].action.region='另一个地点'},
    fs=>{fs[1].action.label='错误入口'}
  ]){
    const fs=structuredClone(frames);
    mutate(fs);
    assert.equal(learnTrajectory(fs,actual,audit)?.prior,undefined);
  }
  const archived=JSON.stringify(row);
  for(const value of [actual.region,frames[0].context.user_ref,frames[0].session,audit.receipt_id])
    assert.ok(!archived.includes(value));
});

test('时钟、计算器可仅预测类别，缺少入口证据时不猜测控件',()=>{
  for(const [id,type] of [['hc-2','tab'],['hn-1','input']]){
    const r=sample(id),out=infer(r);
    assert.equal(infer(r,initial,hierarchicalPrediction).next_behavior,null);
    assert.equal(out.next_behavior.type,type);
    assert.equal(out.next_behavior.specificity,'behavior_only');
    assert.deepEqual(out.next_behavior.action_ids,[]);
    assert.deepEqual(out.next_actions,[]);
    assert.deepEqual(out.next_tasks,[]);
    r.frames.at(-1).context.explicit_action={type:'back'};
    assert.equal(infer(r).next_behavior,null);
  }
  const clock=sample('hc-2');
  clock.frames.at(-1).action.view='stale';
  assert.equal(infer(clock).next_behavior,null);
  const calc=sample('hn-1'), targets=calc.frames.at(-1).current_view.targets;
  delete targets[Object.keys(targets).find(k=>targets[k].operation==='digit')];
  assert.equal(infer(calc).next_behavior,null);
});

test('重复排序只有在同词、同页、列表确实变化且模型召回视频时才降级',()=>{
  const r=sample('hv-1-open'),out=infer(r);
  const original=infer(r,initial,hierarchicalPrediction);
  assert.equal(original.next_actions[0].label,r.frames.at(-1).action.label);
  assert.equal(out.next_behavior.basis,'post_filter');
  assert.equal(out.next_behavior.type,'open_media');
  assert.equal(out.next_actions.at(-1).target_id,original.next_actions[0].target_id);
  assert.ok(r.raw.next_actions.some(a=>a.target_id===out.next_actions[0].target_id&&a.operation==='open_video'));
  checkTop(out);
  for(const change of [
    (a,prev)=>{prev.window='other'},
    a=>{a.region='另一次搜索'},
    (a,prev)=>{prev.page='另一个页面'},
    (a,prev,current)=>{prev.visible_order.slice(0,3).forEach((k,i)=>{
      prev.targets[k].label=current.targets[current.visible_order[i]].label;
    })},
    (a,prev,current,raw)=>{raw.next_actions=raw.next_actions.slice(0,1)}
  ]){
    const x=structuredClone(r);
    change(x.frames.at(-1).action,x.frames.at(-2).current_view,x.frames.at(-1).current_view,x.raw);
    assert.equal(infer(x).next_actions[0].target_id,original.next_actions[0].target_id);
  }
});

test('模型召回的视频没有标题时，不据此替换首选操作',()=>{
  const r=sample('hv-1-open');
  assert.equal(infer(r).next_behavior.basis,'post_filter');
  const v=r.frames.at(-1).current_view;
  const videos=r.raw.next_actions.filter(a=>a.operation==='open_video');
  assert.ok(videos.length);
  for(const label of [undefined,null,7]){
    for(const c of videos)v.targets[c.target_id].label=label;
    assert.equal(infer(r).next_actions[0].target_id,r.raw.next_actions[0].target_id);
  }
});

test('视频多种排序可共同支持筛选类别，类别票数不得作为某个按钮的支持票数',()=>{
  const r=sample('hv-1-sort'), subset=video.slice(0,11);
  const out=infer(r,subset);
  assert.equal(infer(r,[]).next_behavior.type,'open_media');
  assert.equal(out.next_behavior.type,'filter');
  assert.equal(out.next_behavior.basis,'family_history');
  assert.equal(out.next_behavior.evidence.support,subset.length);
  const [ref]=out.next_actions[0].memory_refs;
  const hit=out.memory_evidence.find(m=>m.id===ref);
  assert.ok(hit.support>0&&hit.support<subset.length);
  assert.equal(hit.label,out.next_actions[0].label);
  assert.equal(out.next_actions[1].target_id,r.raw.next_actions[0].target_id);
  checkTop(out);
});

test('轨迹偏好能将路线从条件候选提到首选，绑定对应意图和任务',()=>{
  const r=sample('hm-3-1'),cold=infer(r,initial),out=infer(r);
  assert.equal(cold.next_actions[0].operation,'open_place');
  assert.equal(cold.next_tasks.length,0);
  assert.equal(cold.conditional_tasks[0].task_type,'route_planning');
  assert.equal(out.next_behavior.basis,'trajectory_history');
  assert.equal(out.next_behavior.evidence.support,routes.length);
  assert.equal(out.next_actions[0].operation,'view_routes');
  assert.equal(out.next_tasks[0].via_action_id,out.next_actions[0].id);
  assert.equal(out.next_tasks[0].intent_id,out.user_intents[0].id);
  assert.equal(out.next_tasks[0].task_type,'route_planning');
  assert.equal(out.conditional_tasks.length,0);
  checkTop(out);
  const targets=r.frames[0].current_view.targets;
  targets.duplicate=structuredClone(targets[out.next_actions[0].target_id]);
  assert.equal(infer(r).next_behavior.type,'browse');
});

test('路线至少需四个独立会话，近期相反选择比远期相反选择影响更大',()=>{
  const r=sample('hm-3-1');
  const few=routes.slice(0,3);
  assert.equal(infer(r,[...few,...few]).next_behavior.type,'browse');
  assert.equal(infer(r,routes.map(m=>({...m,session:few[0].session}))).next_behavior.type,'browse');
  assert.equal(infer(r,routes.slice(0,4)).next_behavior.type,'plan_route');
  const rows=structuredClone(routes.slice(0,10)).sort((a,b)=>a.observed_at.localeCompare(b.observed_at));
  for(const m of rows.slice(0,3))m.prior.behavior.selected='browse';
  const early=infer(r,rows).next_behavior;
  assert.equal(early.type,'plan_route');
  assert.equal(early.evidence.support,7);
  assert.ok(early.evidence.recent_share>0.7);
  rows.forEach((m,i)=>m.prior.behavior.selected=i<7?'plan_route':'browse');
  assert.equal(infer(r,rows).next_behavior.type,'browse');
});

test('当前会话、错用户、过期和未来回执均不能为路线或筛选加票',()=>{
  for(const [id,rows] of [['hm-3-1',routes],['hv-1-sort',video]]){
    const r=sample(id),ctx=prepare(r.frames),cold=infer(r,[]);
    const {session}=eligibleHistory(ctx,[]).s;
    assert.notEqual(infer(r,rows).next_behavior.type,cold.next_behavior.type);
    for(const delta of [
      {session},{owner:'someone-else'},{verified_at:ctx.last.available_at},
      {verified_at:new Date(Date.parse(ctx.last.available_at)+2000).toISOString()},
      {observed_at:new Date(Date.parse(ctx.last.available_at)-31*86400000).toISOString()}
    ]){
      const invalid=rows.map(m=>({...m,...delta}));
      assert.deepEqual(infer(r,invalid),cold);
    }
    for(const frame of r.frames)frame.context.personalization=false;
    assert.deepEqual(infer(r,rows),infer(r,[]));
  }
});
