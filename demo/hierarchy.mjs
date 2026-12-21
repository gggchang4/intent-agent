import {learnHabit} from './habits.mjs';
import {finalizePrediction} from './refine.mjs';
import {draftAction} from './proposal.mjs';
import {behaviorLabels, category, familyHistory, pageBehavior} from './behavior.mjs';
import {routeEntry} from './scenes/navigation.mjs';
import {videoStage} from './scenes/video.mjs';

export {behaviorLabels, category, pageBehavior};

// 旧记忆保留按钮证据。仅用经核验的实际操作及其原始可见集合学习类别。
export function learnBehavior(frames,actual,meta){
  const row=learnHabit(frames,actual,meta);
  if(!row)return null;
  const v=frames.find(f=>f.current_view?.id===actual.view&&f.current_view.window===actual.window)?.current_view;
  const selected=category(v?.targets[actual.target_id]);
  const offered=[...new Set(Object.values(v?.targets??{}).filter(t=>t.actions.includes('tap')).map(category))];
  return selected&&offered.includes(selected)?{...row,behavior:{offered,selected}}:row;
}
// 中间步来自同一次真实轨迹的已落地状态转移。只编码进同一条记录，不增加会话票数。
export function learnTrajectory(frames,actual,meta){
  const row=learnBehavior(frames,actual,meta);
  if(!row || frames.length<2)return row;
  const f=frames.at(-1), prior=frames.at(-2), action=f.action, a=prior.current_view, b=f.current_view;
  if(!a||!b||a.id===b.id||a.app_id!==b.app_id||a.window!==b.window||
    a.app_build!==b.app_build||action?.type!=='tap'||a.id!==action.view||
    Date.parse(prior.available_at)>Date.parse(f.event_at)||action.match!=='hdc_tree')return row;
  const control=a.targets[action.target_id], selected=category(control);
  if(!['search','plan_route','browse'].includes(selected) || !action.region || control.label!==action.label ||
    !Object.values(b.entities).some(e=>e.name===action.region))return row;
  const nextOps=Object.values(b.targets).map(t=>t.operation);
  if(selected==='plan_route'&&!nextOps.includes('route_option'))return row;
  if(selected==='search'&&!nextOps.includes('open_video')&&!nextOps.includes('open_place'))return row;
  if(selected==='browse'&&(!nextOps.includes('view_routes')||!b.page.includes('详情')))return row;
  const step=learnBehavior(frames.slice(0,-1),action,meta);
  return step?.owner===row.owner && step.session===row.session?
    {...row,prior:{scene:step.scene,behavior:step.behavior}}:row;
}
function chooseFamily(ctx,out,history,ranking,allowed) {
  const first=out.next_actions[0], fallback=category(first);
  if(!ctx.v||!first)return null;
  const fromTop={type:fallback,basis:ranking,specificity:'ranked'};
  if(!allowed||ranking!=='model'||first.type!=='tap')return fromTop;
  const winner=familyHistory(ctx,history);
  const intent=out.user_intents[0]?.intent_type;
  if(winner?.type==='filter' && ['watch_video','check_route'].includes(intent) &&
     ['open_media','filter','mode','tab'].includes(fallback))
    return {type:'filter',basis:'family_history',evidence:winner,specificity:'family_first'};
  // 完整行为候选只有一个已知类别时，保留具体按钮排序的不确定性。
  const actions=ctx.options.filter(c=>c.type==='tap');
  const groups=new Set(actions.map(category));
  if(groups.size===1&&groups.has(fallback)&&actions.length>1&&fallback!=='other')
    return {type:fallback,basis:'page_options',specificity:'family_first'};
  // 一组按钮在模型前三中反复出现时，按名次合并支持，避免候选数量形成多数票。
  const scores=new Map();
  for(const [i,a] of out.next_actions.entries()){
    const t=category(a);
    if(t!=='other')scores.set(t,(scores.get(t)??0)+[1,0.65,0.5][i]);
  }
  if(fallback==='open_media'&&intent==='watch_video'&&scores.get('filter')>1.1 &&
     out.next_actions.slice(1).every(a=>!a.memory_refs.length))
    return {type:'filter',basis:'rank_consensus',specificity:'family_first'};
  return fromTop;
}

function rankWithin(ctx,out,mem,buttons,decision) {
  const opts=ctx.options.filter(o=>o.type==='tap'&&category(o)===decision.type);
  const first=out.next_actions[0];
  if(decision.type!=='filter' || !['family_history','rank_consensus'].includes(decision.basis) ||
    !opts.length || !opts[0].object_id || opts.some(o=>o.object_id!==opts[0].object_id))return;
  const choices=buttons.candidates.filter(c=>opts.some(o=>o.key===c.hit.key));
  const prior=out.next_actions.find(a=>category(a)==='filter');
  const option=choices.length?opts.find(c=>c.key===choices[0].hit.key):opts.find(c=>c.target_id===prior?.target_id);
  if(!option||category(first)==='filter')return;
  if(first.memory_refs.length||out.next_actions.slice(1).some(a=>a.intent_ids.length||a.expected_result))return;
  const found=out.next_actions.find(a=>a.target_id===option.target_id);
  const top = found ?? draftAction('a_family', option);
  const hit=choices[0]?.hit;
  if(hit&&!top.memory_refs.includes(hit.id)){
    if(!mem.records.some(m=>m.id===hit.id))mem.records.push(hit);
    top.memory_refs.push(hit.id);mem.version='adaptive_v1';
  }
  // 留下原首选作为跨类别备选。类别证据本身不确认具体控件。
  out.next_actions=[top,...out.next_actions.filter(a=>a!==top)].slice(0,3);
  if(out.user_intents.length===1&&out.current_task&&[first.object_id,option.object_id].includes(out.user_intents[0].object_id)){
    const intent=out.user_intents[0], item=ctx.v.entities[option.entity_ref];
    out.current_task.object={name:item.name,type:item.type,id:option.object_id};
    intent.object_id=option.object_id;
    for(const a of out.next_actions)a.intent_ids=a===top?[intent.id]:[];
  }
  out.summary='预计先筛选结果，候选为“'+option.label+'”。';
  return 'family_rank';
}

function predictLayers(ctx,raw,history,phase){
  return finalizePrediction(ctx,raw,history,(out,mem,ranking,allowed,buttons)=>{
    if(phase){
      const behavior=!out.next_actions.length && !out.next_tasks.length && pageBehavior(ctx);
      if(behavior)return {category,behavior};
      const prediction=routeEntry(ctx,out,history,ranking,allowed);
      if(prediction)return prediction;
    }
    const changed=phase&&videoStage(ctx,out,raw,ranking,allowed);
    if(changed==='post_filter')return {category,action:changed,behavior:{type:'open_media',basis:changed,
      label:behaviorLabels.open_media,specificity:'family_first'}};
    const b=chooseFamily(ctx,out,history,ranking,allowed);
    if(!b)return {category,behavior:null};
    const action=rankWithin(ctx,out,mem,buttons,b);
    if(category(out.next_actions[0])!==b.type)Object.assign(b,{type:category(out.next_actions[0]),basis:ranking,specificity:'ranked',evidence:null});
    if(changed==='media_alternative')b.alternative_basis=changed;
    return {category,action,behavior:{...b,label:behaviorLabels[b.type]}};
  });
}
export const hierarchicalPrediction=(ctx,raw,history=ctx.history??[])=>predictLayers(ctx,raw,history,false);
export const phasePrediction=(ctx,raw,history=ctx.history??[])=>predictLayers(ctx,raw,history,true);
