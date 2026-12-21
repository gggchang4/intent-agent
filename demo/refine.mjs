import { isCurrent } from './snapshot.mjs';
import { draftAction, packPrediction } from './proposal.mjs';
import { rankHabit, recentChoices } from './habits.mjs';

import {focus, inView, phase, phases} from './scenes/controls.mjs';
import {afterReturn, linkRoutes, routeGoal} from './scenes/navigation.mjs';
import {alignVideo, queryChoice, sortedChoice, videoGoal, videoSearch} from './scenes/video.mjs';

// 只在已输入非空查询、仅剩一个提交入口和同类检索建议时走本地路径。
export function localProposal(ctx) {
  const {v,last,options,prefix}=ctx;
  if(!prefix.some(f=>f.action) && !v?.page && !Object.keys(v?.entities??{}).length &&
      !options.some(c=>c.target_id) && Array.isArray(last.context.ongoing) && !last.context.ongoing.length)
    return {task:null,intent:null,actions:[],summary:'只有系统刷新，缺少可判断的交互。'};
  return videoSearch(ctx);
}

function canReorder(ctx,out){
  return !ctx.lockRanking && ctx.v && out.next_actions.length && !out.next_tasks.length && !ctx.last.context.explicit_action &&
      !ctx.prefix.some(f=>f.action?.conversation_ref || f.action?.type==='copy' ||
        /请|帮我|需要|务必|不要/.test(f.action?.region??''));
}
function habitChoice(ctx,out,history,ranking){
  const cue=ranking&&queryChoice(ctx,out);
  if(cue)return {option:cue,reason:'query_preference',ranking};
  const hit=ranking?ranking.leader?.hit:rankHabit(ctx,history);
  if(!hit)return;
  const option=ctx.options.find(c=>c.key===hit.key);
  if(!option || !['filter','route_option','tab','search','nearby_search','view_routes'].includes(option.operation))return;
  // 涉及独立任务时，保留现场的明确目标。个人习惯只参与动作排序。
  const intent=out.user_intents[0]?.intent_type;
  if(![undefined,'other','watch_video','check_route'].includes(intent))return;
  if(intent==='watch_video' && !['filter','search'].includes(option.operation))return;
  if(intent==='check_route' && !['filter','route_option','view_routes'].includes(option.operation))return;
  if(!['filter','tab'].includes(option.operation) && out.current_task?.object?.id &&
     out.current_task.object.id!==option.object_id)return;
  return {hit,option,ranking,reason:ranking&&!ranking.leader.stable?'recent_habit':'verified_habit'};
}

// 没有明确领先者时，只用同一对象上的竞争性偏好补全备选，保留模型首选。
function reserveFilters(ctx,out,mem,choices) {
  if(!choices || choices.leader || !['watch_video','check_route'].includes(out.user_intents[0]?.intent_type))return;
  const {candidates}=choices;
  const pair=candidates.filter(c=>c.hit.operation==='filter' && c.hit.support>=2 &&
    c.hit.total>=6 && c.recent>=0.25);
  if(pair.length!==2)return;
  const opts=pair.map(c=>ctx.options.find(o=>o.key===c.hit.key));
  if(!opts[0]?.object_id || opts[0].object_id!==opts[1]?.object_id ||
     out.next_actions.slice(1).some(a=>a.intent_ids.length || a.memory_refs.length || a.expected_result))return;
  const items=out.next_actions.slice();
  for(const [i,c] of opts.entries()){
    if(items.some(a=>a.target_id===c.target_id))continue;
    const hit=pair[i].hit;
    const slot=items.findLastIndex((a,j)=>j>0 && !opts.some(o=>o.target_id===a.target_id));
    if(items.length===3 && slot<1)break;
    if(items.length===3)items.splice(slot,1);
    items.push(draftAction('a_filter_'+i, c, [hit.id]));
    mem.records.push(hit);
  }
  if(items.some((a,i)=>a!==out.next_actions[i])){
    mem.version='adaptive_v1';
    out.next_actions=items;
    return 'competing_habits';
  }
}

// 只在同一组筛选控件里补充一个真实出现过的备选。保留模型首选和已绑定的动作。
function keepAlternative(ctx,out,habit,mem){
  if(habit.option.operation!=='filter'||!habit.ranking)return;
  const a=habit.ranking.candidates.find(c=>c.hit.key!==habit.option.key && c.hit.operation==='filter' &&
    c.recent>=0.04 && ctx.options.some(o=>o.key===c.hit.key && o.object_id===habit.option.object_id));
  if(!a || mem.records.some(m=>m.id===a.hit.id))return;
  const opt=ctx.options.find(c=>c.key===a.hit.key);
  if(out.next_actions.some(c=>c.target_id===opt.target_id))return;
  if(out.next_actions.length===3 && out.next_actions[2].intent_ids.length)return;
  mem.records.push(a.hit);
  mem.version='adaptive_v1';
  out.next_actions=out.next_actions.slice(0,2);
  out.next_actions.push(draftAction('a_backup', opt, [a.hit.id]));
}

function promote(out,c,kind) {
  const idx=out.next_actions.findIndex(a=>a.target_id===c.target_id&&a.type===c.type);
  if (idx===0)return;
  const first = idx > 0 ? out.next_actions.splice(idx,1)[0] : draftAction('a_local', c);
  const former=out.next_actions[0];
  if(former && former.object_id===first.object_id) {
    first.intent_ids=former.intent_ids;
    former.intent_ids=[];
  }
  out.next_actions=[first,...out.next_actions].slice(0,3);
  out.summary=({habit:'参考相似页面的已核验操作，',query:'根据刚提交的搜索词，',sort:'列表刚按用户选择重新排序，',return:'从详情返回列表后，'})[kind]+'预计点击“'+c.label+'”。';
}

// 当前目标与第一步操作分开描述。重排后重新绑定，不沿用模型原首选的动作描述。
function alignGoal(ctx,out,ranking) {
  const task=out.current_task, top=out.next_actions[0], intent=out.user_intents[0];
  if(!top || !task || out.user_intents.length!==1 || out.next_tasks.length ||
      !canReorder(ctx,out) || task.app_id!==ctx.v.app_id || top.type!=='tap')return;
  const prior=ctx.prefix.at(-2)?.current_view, a=ctx.last.action;
  if(!prior || a?.type!=='tap' || prior.id!==a.view || a.window!==prior.window ||
    a.window!==ctx.v.window || a.app_id!==prior.app_id || a.app_id!==ctx.v.app_id)return;
  const src=prior.targets[a.target_id], q=prior.entities[src?.entity_ref]?.name;
  const control=inView(ctx,top), selected=focus(ctx,control);
  if(!q || q!==a.region || !selected?.name || !control?.label || !top.object_id)return;
  const label=control.label;
  const scene = {task, intent, src, ranking, ctx, selected, top, label, q};
  const goal = videoGoal(scene) ?? routeGoal(scene);
  if (!goal) return;
  task.goal=goal;
  task.object={name:selected.name,type:selected.type,id:top.object_id};
  intent.object_id=top.object_id;
  for(const x of out.next_actions)x.intent_ids=x===top?[intent.id]:[];
  if(out.scene)out.scene.micro_scene=goal;
  out.summary=goal+'，预计点击“'+label+'”。';
}

// 历次实测使用各自冻结的策略，以便从同一模型输出复核结果。
export const refine=(ctx,base,history=[])=>applyRanking(ctx,base,history,{});
export const refineAdaptive=(ctx,base,history=[])=>applyRanking(ctx,base,history,{adaptive:true});
export const refineOnline=(ctx,base,history=[])=>applyRanking(ctx,base,history,{adaptive:true,reserve:true});
export const finalizePrediction=(ctx,base,history=[],ranker=null)=>applyRanking(ctx,base,history,{adaptive:true,reserve:true,align:true,ranker});
function rankActions(ctx, out, history, adaptive) {
  const {last} = ctx;
  const intent = out.user_intents[0];
  const ordered=out.next_actions.map(a=>inView(ctx,a));
  if(!ordered.every(Boolean))throw Error('当前页面无对应候选');
  const allowed=canReorder(ctx,out);
  // Button evidence is valid for this input and history only. Reuse it across the three ranking passes.
  const choices=adaptive && allowed ? (history.length ? recentChoices(ctx,history) : {leader:null,candidates:[]}) : null;
  const habit=allowed && habitChoice(ctx,out,history,choices);
  const canAdjust = !habit && !out.next_tasks.length && !last.context.explicit_action;
  const repeat = canAdjust &&
    (!intent||intent.intent_type==='other') && afterReturn(ctx,ordered);
  const sorted = canAdjust &&
    out.current_task?.task_type==='video_watch' && intent?.intent_type==='watch_video' && sortedChoice(ctx,ordered);
  const mem=structuredClone(ctx.memory);
  // snapshot reattaches UI rules after ranking. Only carry personal references between passes.
  const rules = new Set(mem.records.filter(m => m.source === 'ui_transition').map(m => m.id));
  for (const a of out.next_actions) a.memory_refs = a.memory_refs.filter(id => !rules.has(id));
  let ranking='model';
  if(habit && (!habit.hit||!mem.records.some(m=>m.id===habit.hit.id))) {
    promote(out,habit.option,habit.hit?'habit':'query');
    if(habit.hit){
      mem.records.push(habit.hit);
      mem.version=adaptive?'adaptive_v1':'verified_v1';
      out.next_actions[0].memory_refs.push(habit.hit.id);
    }
    keepAlternative(ctx,out,habit,mem);
    ranking=habit.reason;
  }else if(repeat){
    promote(out,repeat,'return');
    ranking='avoid_reopen';
  }else if(sorted){
    promote(out,sorted,'sort');
    ranking='sorted_position';
  }
  return {ranking, mem, allowed, choices};
}

function applyRanking(ctx, base, history, {adaptive, reserve, align, ranker}) {
  if (!isCurrent(base, ctx.last)) throw Error('模型返回过期的页面版本');
  const {last} = ctx;
  const out=structuredClone(base);
  if(!ctx.v && !last.context.explicit_action && out.next_actions.length &&
     out.next_actions.every(a=>['back','switch_app'].includes(a.type))){
    out.next_actions=[];
    out.next_tasks=[];
    out.summary='当前页面尚未就绪，等待控件树更新。';
  }
  const {ranking, mem, allowed, choices} = rankActions(ctx, out, history, adaptive);
  alignVideo(ctx, out, ranking);
  const alternatives = reserve && ranking === 'model' && reserveFilters(ctx, out, mem, choices);
  const decision = ranker?.(out, mem, ranking, allowed, choices);
  const action = decision?.action || ranking;
  if (align) alignGoal(ctx, out, action);
  const {conditional, transition} = linkRoutes(ctx, out, action);
  const result = packPrediction(ctx, mem, out, conditional);
  result.conditional_tasks = result.next_tasks.splice(out.next_tasks.length).map((t,i) => ({...t,rank:i+1}));
  const key=phase(ctx);
  if(key)result.scene.phase={type:key,label:phases[key]};
  result.basis={action:result.next_actions.length?action:'abstained',transition};
  if(alternatives)result.basis.alternatives=alternatives;
  if(decision){
    result.next_behavior=decision.behavior;
    result.next_actions.forEach(a=>a.behavior_type=decision.category(a));
    if(result.next_behavior)result.next_behavior.action_ids=result.next_actions.filter(a=>
      a.behavior_type===result.next_behavior.type).map(a=>a.id);
  }
  return result;
}
