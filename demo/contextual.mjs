import {eligibleHistory} from './habits.mjs';
import {learnTrajectory,phasePrediction} from './hierarchy.mjs';
import {contradicts} from './memory-policy.mjs';

// Keep coarse entity types only. A name is never used as a persistent key.
const kinds=[
  ['transport',/车站|机场|码头|客运|交通枢纽|火车站|地铁|高铁|站$/],
  ['education',/校园|大学|学院|中学|小学|学校|教育/],
  ['leisure',/景区|景点|景观|公园|游乐|展馆|博物|动物园|植物园|水族|海洋|美术|剧院|游览|文旅|休闲/],
  ['health',/医院|诊所|药店|医疗|卫生院/],
  ['retail',/购物|商场|超市|商店|便利店/],
  ['food',/餐厅|饭店|餐饮|咖啡|茶馆/]
];
export function focus(view,action){
  if(!view || !action?.region)return null;
  const entity=Object.values(view.entities).find(e=>e.name===action.region);
  if(!entity||entity.type!=='地点')return null;
  for(const source of [entity.category,entity.name]){
    const kind=typeof source==='string'&&kinds.find(([,re])=>re.test(source))?.[0];
    if(kind)return kind;
  }
  return null;
}

// Only an explicit exclusion in the active query blocks ranking. A title can contain a negation.
function excludesSort(frame){
  const query=frame?.action?.region;
  return typeof query==='string' &&
    /(?:不要|不想|不按|别按|排除)\s*(?:再|按|用|看|选|以|切换到|采用|\s){0,6}(?:最新发布|新发布|发布时间|时间排序|播放量最[高多]|播放最多|播放多|最多播放|弹幕多|排序)/.test(query) &&
    Object.values(frame.current_view?.entities??{}).some(e=>e.type==='搜索词' && e.name===query);
}

export function learnScoped(frames,actual,meta) {
  if(excludesSort(frames.at(-1)))return null;
  const row=learnTrajectory(frames,actual,meta);
  if(!row?.behavior)return row;
  const last=frames.find(f=>f.current_view?.id===actual.view&&f.current_view.window===actual.window);
  const kind=focus(last?.current_view,last?.action);
  return kind?{...row,focus:kind}:row;
}

export function scopedEvidence(ctx,history,proposed,baseline) {
  const kind=focus(ctx.v,ctx.last.action);
  if(!kind||!proposed||!baseline||proposed===baseline)return null;
  const records=eligibleHistory(ctx,history)?.records??[];
  const sessions=new Map();
  for(const {focus:f,session,behavior:b} of records){
    if(f!==kind||!Array.isArray(b?.offered)||!b.offered.includes(proposed)||!b.offered.includes(baseline)||
      !b.offered.includes(b.selected))continue;
    if(sessions.has(session)&&sessions.get(session)!==b.selected)sessions.set(session,null);
    else sessions.set(session,b.selected);
  }
  const votes=[...sessions.values()].filter(Boolean);
  const support=votes.filter(v=>v===proposed).length,rival=votes.filter(v=>v===baseline).length;
  const total=votes.length;
  return {kind,total,support,rival,priorMargin:0,recent:0,recentRival:0};
}

function rankWithContext(ctx,raw,history) {
  if(excludesSort(ctx.last))return phasePrediction({...ctx,lockRanking:true},raw,[]);
  const ranked=phasePrediction(ctx,raw,history);
  if(!['trajectory_history','verified_habit','recent_habit','family_rank'].includes(ranked.basis.action) ||
    !history.some(r=>r.focus) || !focus(ctx.v,ctx.last.action))return ranked;
  const plain=phasePrediction({...ctx,history:[]},raw,[]);
  const evidence=scopedEvidence(ctx,history,ranked.next_behavior?.type,plain.next_behavior?.type);
  if(!evidence||!contradicts(evidence))return ranked;
  // Reuse the full packet, including consistent intent links and conditional tasks.
  plain.basis.memory_gate={decision:'keep_context',kind:evidence.kind,
    for_memory:evidence.support,for_context:evidence.rival};
  return plain;
}

export function contextualPrediction(ctx,raw,history=ctx.history??[]) {
  const out=rankWithContext(ctx,raw,history);
  const top=out.next_actions[0],task=out.current_task,intent=out.user_intents[0];
  // Keep the route conditional. The old recommendation to open details no longer describes the top action.
  if(['recent_habit','verified_habit'].includes(out.basis.action) &&
     raw.next_actions[0]?.operation==='open_place' && top?.operation==='view_routes' &&
     task?.task_type==='place_lookup' && task.object?.name && task.object.id===top.object_id &&
     intent?.intent_type==='other' && intent.object_id===top.object_id && top.intent_ids.includes(intent.id)){
    task.goal='查找“'+task.object.name+'”的地点信息';
    if(out.scene)out.scene.micro_scene=task.goal;
    intent.goal='了解“'+task.object.name+'”的位置';
  }
  return out;
}
