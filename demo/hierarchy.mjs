import {eligibleHistory,learnHabit} from './habits.mjs';
import {finalizePrediction} from './refine.mjs';
import {draftAction} from './proposal.mjs';
import {fixedApplicable} from './sequence.mjs';

export const behaviorLabels={
  search:'提交检索', filter:'筛选或排序', open_media:'打开媒体内容', browse:'浏览详情',
  plan_route:'查看路线', mode:'切换出行方式', tab:'切换功能页', input:'输入内容', calculate:'执行计算',
  share:'分享', communicate:'沟通', checkout:'结算或支付', exit:'离开当前页', switch_app:'切换应用',
  scroll:'滚动浏览', playback:'控制播放', meeting:'加入会议', tracking:'查看物流', other:'其他操作'
};
const ops={
  search:'search',suggestion:'search',nearby_search:'search',filter:'filter',open_video:'open_media',
  open_place:'browse',view_routes:'plan_route',route_option:'mode',tab:'tab',digit:'input',decimal:'input',
  operator:'calculate',evaluate:'calculate',open_share_panel:'share',open_conversation:'communicate',
  call_store:'communicate',submit_order:'checkout',select_address:'checkout',edit_address:'checkout',
  fullscreen:'playback',enter_fullscreen:'playback',skip_intro:'playback',play:'playback',pause:'playback',
  start_playback:'playback',show_player_controls:'playback',cast:'playback',change_speed:'playback',
  send_message:'communicate',compose:'input',choose_emoji:'input',quote_message:'communicate',
  forward:'share',attach_image:'input',join_conference:'meeting',open_meeting_details:'browse',
  view_tracking:'tracking',open_shipments:'tracking',search_shipments:'search',edit_remark:'input',
  select_coupon:'checkout',edit_delivery_time:'checkout',invoice_settings:'checkout',save_invoice:'checkout'
};
export function category(a) {
  if(!a)return null;
  if(a.type==='back')return 'exit';
  if(a.type==='switch_app')return 'switch_app';
  if(['edit','input','type'].includes(a.type))return 'input';
  if(a.type==='swipe')return 'scroll';
  if(a.operation==='filter'){
    if(['番剧','综合','直播','用户','影视','图文'].includes(a.label))return 'tab';
    if(a.label==='搜索')return 'search';
  }
  return Object.hasOwn(ops,a.operation)?ops[a.operation]:'other';
}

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
function familyHistory(ctx,history) {
  if(!history.length)return null;
  const rows=eligibleHistory(ctx,history)?.records??[];
  const sessions=new Map();
  for(const {behavior:b,session,at} of rows){
    if(!b||!Array.isArray(b.offered)||!b.offered.includes(b.selected))continue;
    const previous=sessions.get(session);
    if(!previous||previous.at<at)sessions.set(session,{...b,at});
    else if(previous.at===at&&previous.selected!==b.selected)previous.selected=null;
  }
  const recent=[...sessions.values()].sort((a,b)=>b.at-a.at);
  const offers=new Set(ctx.options.filter(o=>o.type==='tap').map(category));
  const leaders=[];
  for(const type of offers){
    if(type==='other')continue;
    const votes=recent.filter(v=>v.offered.includes(type));
    let weight=0,positive=0,support=0;
    for(const [i,v] of votes.entries()){
      const w=0.8**i;weight+=w;
      if(v.selected===type){support++;positive+=w}
    }
    if(fixedApplicable({support,total:votes.length,recent:positive/weight}))
      leaders.push({type,support,total:votes.length,recent_share:Number((positive/weight).toFixed(4))});
  }
  return leaders.length===1?leaders[0]:null;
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

// 只在同一窗口、同一检索对象、结果确实发生变化后，才把连续两次相同排序视为弱候选。
function videoStage(ctx,out,raw,ranking,allowed){
  const prev=ctx.prefix.at(-2)?.current_view, v=ctx.v, a=ctx.last.action;
  if(!allowed || !prev || a?.type!=='tap'|| a.view!==prev.id || a.window!==prev.window ||
     v.window!==a.window||prev.app_id!==v.app_id||v.app_id!==a.app_id ||
     out.current_task?.task_type!=='video_watch'||out.user_intents.length!==1||
     out.user_intents[0].intent_type!=='watch_video'||!v.visible_order?.length)return;
  const key=prev.targets[a.target_id], q=prev.entities[key?.entity_ref]?.name;
  if(!key||!q||q!==a.region||key.label!==a.label||
     !Object.values(v.entities).some(e=>e.type==='搜索词'&&e.name===q))return;
  const priorFilter=category(key)==='filter'&&prev.page===v.page&&prev.visible_order?.length>0;
  const labels=view=>view.visible_order.slice(0,3).map(k=>view.targets[k]?.label);
  const top=out.next_actions[0];
  const repeated=priorFilter && JSON.stringify(labels(prev))!==JSON.stringify(labels(v)) &&
    ranking==='model' && top.operation==='filter' && v.targets[top.target_id]?.label===a.label;
  const alternative=key.operation==='search' && ['recent_habit','verified_habit','query_preference','family_rank'].includes(ranking)
    &&top.operation==='filter';
  if(!repeated&&!alternative)return;
  const hasTitle=c=>typeof v.targets[c.target_id]?.label==='string';
  const candidates=raw.next_actions.filter(c=>c.operation==='open_video'&&v.visible_order.includes(c.target_id)
    &&!c.memory_refs.length&&!c.expected_result&&hasTitle(c)&&!v.targets[c.target_id].label.startsWith('其他公开视频'));
  if(!candidates.length)return;
  // 只在模型已召回的卡片里比较匹配程度和可见顺序，不从未知条目补造目标。
  const terms=[...new Set([...q.replace(/纪录片|视频|电影|合集|\s/g,'')])];
  const score=c=>{
    const title=v.targets[c.target_id].label;
    const overlap=terms.filter(ch=>title.includes(ch)).length/Math.max(1,terms.length);
    return overlap+0.35/(1+v.visible_order.indexOf(c.target_id));
  };
  const best=candidates.sort((a,b)=>score(b)-score(a))[0];
  const current=out.next_actions.find(c=>c.target_id===best.target_id);
  if(repeated){
    if(!current||top.memory_refs.length)return;
    out.next_actions=[current,...out.next_actions.filter(c=>c!==current&&c!==top),top];
    return 'post_filter';
  }
  const slot=out.next_actions.findIndex((c,i)=>i>0&&c.operation==='open_video'&&hasTitle(c)&&!c.intent_ids.length&&
    !c.memory_refs.length&&!c.expected_result);
  if(!current&&slot>0&&score(best)>score(out.next_actions[slot])){
    out.next_actions[slot]={...structuredClone(best),id:out.next_actions[slot].id,intent_ids:[],memory_refs:[]};
    return 'media_alternative';
  }
}

function routeEntry(ctx,out,history,ranking,allowed){
  if(!allowed || ranking!=='model' || out.current_task?.task_type!=='place_lookup' ||
    !['other','check_route'].includes(out.user_intents[0]?.intent_type) || out.user_intents.length!==1||
    ctx.last.action?.type!=='edit'||out.next_actions[0]?.operation!=='open_place')return;
  const item=out.next_actions[0], ref=ctx.v.targets[item.target_id]?.entity_ref;
  if(!item.object_id||ctx.v.entities[ref]?.name!==ctx.last.action.region||item.memory_refs.length)return;
  const opts=ctx.options.filter(a=>a.operation==='view_routes'&&a.object_id===item.object_id);
  if(opts.length!==1)return;
  const selected=out.next_actions.find(a=>a.target_id===opts[0].target_id);
  if(!selected || selected.intent_ids.length || selected.memory_refs.length)return;
  const h=history.filter(m=>m.prior?.scene && m.prior?.behavior).map(m=>({...m,scene:m.prior.scene,behavior:m.prior.behavior}));
  const winner=familyHistory(ctx,h);
  if(winner?.type!=='plan_route')return;
  out.next_actions=[selected,...out.next_actions.filter(a=>a!==selected)];
  item.intent_ids=[];selected.intent_ids=[out.user_intents[0].id];
  out.summary='正在查找地点，依据先前路径，可能直接查看路线。';
  return {category,action:'trajectory_history',behavior:{type:'plan_route',label:behaviorLabels.plan_route,
    basis:'trajectory_history',specificity:'family_first',evidence:winner}};
}
// Shared by the local forecast and the full predictor when no specific action is available.
export function pageBehavior(ctx){
  if(!ctx.v||ctx.last.context.explicit_action)return null;
  const controls=ctx.options.filter(o=>o.type==='tap');
  let type=null;
  if(controls.length>=3&&controls.every(c=>c.operation==='tab')&&ctx.last.action?.type==='tap'&&
    ctx.prefix.at(-2)?.current_view?.id===ctx.last.action.view &&
    ctx.prefix.at(-2)?.current_view?.targets[ctx.last.action.target_id]?.operation==='tab')type='tab';
  if(new Set(controls.filter(c=>c.operation==='digit'&&/^\d$/.test(c.label)).map(c=>c.label)).size===10&&
    controls.every(c=>['digit','decimal','operator','evaluate'].includes(c.operation))&&
    (!ctx.last.action||ctx.last.action?.type==='tap'))type='input';
  return type ? {type,label:behaviorLabels[type],specificity:'behavior_only',basis:'page_affordance',action_ids:[]} : null;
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
