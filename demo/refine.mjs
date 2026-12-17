import { isCurrent } from '../replay/chain.mjs';
import { draftAction, packPrediction } from './proposal.mjs';
import { rankHabit, recentChoices } from './habits.mjs';

const inView = (ctx,action) => ctx.options.find(c=>c.target_id===action?.target_id &&
  c.type===action.type && c.object_id===action.object_id && c.operation===action.operation);
const focus = (ctx,choice) => ctx.v?.entities[choice?.entity_ref];
const phases = {
  search_suggestions:'搜索建议', browsing_results:'浏览结果', refined_results:'筛选后浏览',
  comparing_routes:'比较出行方案', selecting_mode:'查看出行方式', reviewing_details:'查看详情'
};

function phase(ctx) {
  const ops = new Set(ctx.options.map(c=>c.operation));
  const prev = ctx.prefix.at(-2)?.current_view;
  const a = ctx.last.action;
  const priorOp = prev && prev.app_id===a?.app_id && prev.id===a.view && prev.window===a.window
    ? prev.targets[a.target_id]?.operation : null;
  if (ops.has('route_option')) return priorOp==='route_option'?'comparing_routes':'selecting_mode';
  if (ops.has('open_video')) return priorOp==='filter'?'refined_results':'browsing_results';
  if (ops.has('search') && (ops.has('open_place')||ops.has('suggestion'))) return 'search_suggestions';
  if (ops.has('view_routes') && ops.has('open_share_panel')) return 'reviewing_details';
  return null;
}

// 只在已输入非空查询、仅剩一个提交入口和同类检索建议时走本地路径。
export function localProposal(ctx) {
  const {v,last,options,prefix}=ctx;
  if(!prefix.some(f=>f.action) && !v?.page && !Object.keys(v?.entities??{}).length &&
      !options.some(c=>c.target_id) && Array.isArray(last.context.ongoing) && !last.context.ongoing.length)
    return {task:null,intent:null,actions:[],summary:'只有系统刷新，缺少可判断的交互。'};
  const a=last.action;
  if (!v || a?.type!=='edit' || a.app_id!==v.app_id || a.window!==v.window ||
      !a.region?.trim?.() || last.context.explicit_action || prefix.some(f=>f.context.foreground_app_id!==v.app_id)) return null;
  const controls=options.filter(c=>c.target_id);
  if(controls.some(c=>c.type!=='tap'||!['search','suggestion'].includes(c.operation)))return null;
  const submits=controls.filter(c=>c.operation==='search' && focus(ctx,c)?.name===a.region);
  if (submits.length!==1 || controls.filter(c=>c.operation==='search').length!==1) return null;
  const submit=submits[0], query=focus(ctx,submit);
  if(!['视频关键词','视频搜索词'].includes(query.type)) return null;
  const same=controls.filter(c=>c.operation==='suggestion'&&focus(ctx,c)?.name===query.name);
  return {task:'video_watch',stage:'results',intent:'watch_video',goal:'查找与输入关键词相关的视频',
    summary:'视频关键词已输入，预计提交搜索。',why:'用户正在按关键词查找可观看的视频。',
    entity:submit.entity_ref,start:last.seq,evidence:[last.seq],
    actions:[submit.key,...(same.length===1?[same[0].key]:[])]};
}

// 返回刚打开的同一对象后，降低立刻重复打开它的优先级。只在模型已有的备选里选。
function afterReturn(ctx,choices) {
  const a=ctx.last.action, top=choices[0];
  if (!ctx.v || a?.type!=='back' || a.app_id!==ctx.v.app_id || a.window!==ctx.v.window ||
      top?.operation!=='open_place' || !a.region || a.region!==focus(ctx,top)?.name) return;
  const prior=ctx.prefix.at(-2)?.current_view;
  if(a.view!=='detail' && !(prior && prior.app_id===a.app_id && prior.window===a.window &&
      prior.id===a.view && typeof prior.page==='string' && prior.page.includes('详情')))return;
  return choices.slice(1).find(c=>c.type==='tap'&&c.operation && c.operation!==top.operation &&
    c.object_id===top.object_id && c.operation!=='search');
}

function queryChoice(ctx,out){
  const prev=ctx.prefix.at(-2), a=ctx.last.action, q=prev?.action?.region;
  if(out.current_task?.task_type!=='video_watch' || out.user_intents[0]?.intent_type!=='watch_video' ||
     prev?.action?.type!=='edit' || typeof q!=='string' || a?.type!=='tap' || a.region!==q ||
     !prev.current_view || prev.current_view.id!==a.view || a.app_id!==ctx.v.app_id || prev.action.app_id!==a.app_id ||
     prev.current_view.app_id!==a.app_id || prev.current_view.window!==a.window || a.window!==ctx.v.window ||
     prev.current_view.targets[a.target_id]?.operation!=='search'|| /不要|不想|不按|别按|排除/.test(q))return;
  const fresh=/本周|这周|今天|今日|近期发布|最新发布|刚发布|最新消息|最新进展/.test(q);
  const popular=/高播放量|播放量最[高多]|播放量过亿|播放最多/.test(q);
  if(fresh===popular)return;
  const labels=fresh?['新发布','最新发布','按时间排序']:['播放多','最多播放','播放量最高'];
  const choices=ctx.options.filter(c=>c.operation==='filter' && labels.includes(c.label) &&
    focus(ctx,c)?.name===q && focus(ctx,c)?.type==='搜索词');
  return choices.length===1?choices[0]:null;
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

function sortedChoice(ctx,ordered) {
  const {last,v}=ctx;
  const a=last.action,prev=ctx.prefix.at(-2)?.current_view;
  if (!v || !prev || a?.type!=='tap' || a.view!==prev.id || a.window!==prev.window ||
     a.app_id!==prev.app_id || v.app_id!==prev.app_id || v.window!==prev.window ||
     v.page!==prev.page || !Array.isArray(v.visible_order) || ordered.length<2 ||
     !ordered.every(c=>c.operation==='open_video'))return;
  const control=prev.targets[a.target_id];
  if(control?.operation!=='filter'||control.label!==a.label||
    !['播放多','新发布','弹幕多','最新发布','最多播放'].includes(a.label))return;
  const query=prev.entities[control.entity_ref]?.name;
  if (!query || !Object.values(v.entities).some(e=>e.type==='搜索词'&&e.name===query) ||
      ordered.some(c=>focus(ctx,c)?.name===query))return;
  const first=ordered.find(c=>c.target_id===v.visible_order[0]);
  if(first && first!==ordered[0] && typeof first.label==='string' && !first.label.startsWith('其他公开视频'))return first;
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

// 有明确入口的一步业务转移。分享面板、多义入口和订单确认仍需独立证据。
function routeBranch(ctx,out,action) {
  const c=inView(ctx,action);
  if(!c?.object_id || c.operation!=='view_routes' || out.current_task?.task_type!=='place_lookup' ||
     out.current_task.app_id!==ctx.v?.app_id || !focus(ctx,c))return;
  const branches=ctx.payload.branches.filter(b=>b.via===c.key);
  if(branches.length!==1 || branches[0].type!=='route_planning' || branches[0].transition!=='new' ||
     branches[0].app_id!==ctx.v.app_id) return;
  const b=branches[0];
  return {id:b.key,state:'candidate',intent_id:null,via_action_id:action.id,
    transition:b.transition,resume_task_id:null,task_type:b.type,app_id:b.app_id,
    goal:b.goal,object_id:c.object_id,evidence:[ctx.last.seq],memory_refs:[]};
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
  const video=task.task_type==='video_watch' && intent.intent_type==='watch_video' &&
    (src.operation==='search'||(ranking==='post_filter'&&src.operation==='filter')) &&
    Object.values(ctx.v.entities).some(e=>e.type==='搜索词' && e.name===q);
  const route=task.task_type==='route_planning' && intent.intent_type==='check_route' && src.operation==='view_routes' &&
    selected.type==='路线目的地' && selected.name===q;
  let goal;
  if(video && top.operation==='filter' && selected.type==='搜索词' && selected.name===q){
    goal='在“'+q+'”的搜索结果中挑选视频';
    intent.goal='观看与“'+q+'”相关的视频';
    if(['播放多','新发布','弹幕多','最新发布','最多播放'].includes(label))
      top.expected_result='搜索结果按“'+label+'”重新排序';
  }else if(video && top.operation==='open_video' && selected.type==='视频'){
    goal='在“'+q+'”的搜索结果中挑选视频';
    intent.goal='观看与“'+q+'”相关的视频';
  }else if(route && top.operation==='filter'){
    goal='比较前往“'+q+'”的出行方案';
    intent.goal='选择合适的路线前往“'+q+'”';
    if(label==='高级筛选')top.expected_result='展开路线筛选面板';
    if(label==='耗时最短')top.expected_result='优先显示耗时较短的方案';
  }else return;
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

function alignVideo(ctx, out, ranking) {
  const intent = out.user_intents[0];
  if (out.current_task?.task_type !== 'video_watch' || !intent ||
      !['verified_habit','recent_habit','query_preference','sorted_position'].includes(ranking)) return;
  const top = out.next_actions[0], selected = focus(ctx, inView(ctx,top));
  if (!selected || intent.object_id === top.object_id) return;
  out.current_task.object = {...selected, id:top.object_id};
  out.current_task.goal = '筛选或查看视频搜索结果';
  intent.object_id = top.object_id;
  intent.goal = '查找要观看的视频';
  for (const action of out.next_actions) action.intent_ids = action === top ? [intent.id] : [];
}

// Only the leading action can start a task. Preserve the remaining routes as conditional branches.
function linkRoutes(ctx, out, ranking) {
  const {last} = ctx;
  const intent = out.user_intents[0];
  const top=out.next_actions[0];
  const conditional=[];
  let transition=out.next_tasks.length?'model':null;
  if(!out.next_tasks.length && (!intent || ['other','check_route'].includes(intent.intent_type))){
    for(const a of out.next_actions){
      const task=routeBranch(ctx,out,a);
      if(!task)continue;
      if(a!==top || ranking==='verified_habit' || ranking==='recent_habit'){
        conditional.push(task);
        continue;
      }
      if(intent?.intent_type==='check_route' && a.intent_ids.includes(intent.id) &&
          (!intent.object_id || intent.object_id===a.object_id))task.intent_id=intent.id;
      a.expected_result='进入该地点的路线规划页';
      out.next_tasks.push(task);
      transition='direct_entry';
    }
  }
  const linked=out.next_tasks.find(t=>t.task_type==='route_planning' && t.via_action_id===top?.id &&
    top?.operation==='view_routes' && top.object_id && t.object_id===top.object_id);
  if(linked && intent?.intent_type==='other' && (!intent.object_id || intent.object_id===top.object_id)){
    Object.assign(intent,{intent_type:'check_route',goal:'可能想查看前往该地点的路线',object_id:top.object_id,
      unconfirmed:'根据首选路线入口推断，尚未点击',success_event:'route_options_shown',memory_refs:[],
      evidence:[last.seq]});
    top.intent_ids=[intent.id];
    linked.intent_id=intent.id;
    out.summary='正在查看地点信息，首选操作指向路线规划，出行方式尚未确定。';
  }
  return {conditional, transition};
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
