import { candidates, lookupPlaceMemory, placeEvent, snapshot } from '../replay/chain.mjs';
import { invoke, labels } from './model.mjs';
import { localProposal } from './refine.mjs';
import { contextualPrediction,learnScoped } from './contextual.mjs';
import { availablePrefix } from './habits.mjs';
import { performance } from 'node:perf_hooks';

const safeText = (s,n=180) => typeof s === 'string' ? s.trim().slice(0,n) : '';
function requireValue(condition, reason) { if (!condition) throw new Error(reason); }
const record = value => value && typeof value === 'object' && !Array.isArray(value);
function normalize(frames, asOf) {
  requireValue(Array.isArray(frames) && frames.length > 0 && frames.length <= 32,'轨迹需包含 1 到 32 帧');
  const prefix = availablePrefix(frames,asOf);
  requireValue(prefix,'检查会话、事件版本、时间和预测截点');
  for (const f of prefix) {
    requireValue(f.schema_version === 1 && safeText(f.session) &&
      record(f.context) && Array.isArray(f.system_actions) && f.system_actions.every(a=>typeof a==='string') &&
      ((f.kind === 'user_action' && record(f.action)) || (f.kind === 'state_change' && f.action === null)),
      '检查会话、事件版本、时间和动作格式');
    const v = f.current_view;
    requireValue(!v || (record(v.targets) && record(v.entities) && v.window && v.id &&
      Object.values(v.entities).every(record) &&
      Object.values(v.targets).every(t=>record(t) && Array.isArray(t.actions) && t.actions.every(x=>typeof x==='string'))),
      '控件树缺少版本、实体或动作能力');
  }
  return prefix;
}

// Keep existing keys for unambiguous controls. A control named "back" must
// never shadow a system action, even when "tap@back" is also a real target.
function actionOptions(frame, view, objects) {
  const system = new Set(frame.system_actions);
  const reserved = new Set([...system, ...Object.keys(view?.targets ?? {})]);
  return candidates(frame, objects).map(candidate => {
    const {type, target_id} = candidate;
    if (target_id === null) return {key:type, ...candidate, entity_ref:null};
    const target = view.targets[target_id];
    let key = target_id;
    if (target.actions.length > 1 || system.has(key)) {
      const base = type + '@' + target_id;
      key = base;
      for (let n = 2; reserved.has(key); n++) key = base + '#' + n;
      reserved.add(key);
    }
    return {key, ...candidate, entity_ref:target.entity_ref};
  });
}

// 页面适配产生可选路径，模型判断是否发生，允许无后续任务。
// 这里的业务规则只读取已出现的操作能力和任务来源，不读取测试样例 ID 或标注。
function branches(options, events, foreground) {
  const byOperation = {
    view_routes:['route_planning','比较路线和出行方式',foreground],
    open_share_panel:['chat','转入新会话沟通分享的内容',null],
    submit_order:['payment','选择支付方式并完成付款',null],
    edit_address:['address_selection','维护收货地址',foreground],
    join_conference:['video_call','进入会议并参加通话',null],
    open_conversation:['chat','继续对话',foreground]
  };
  const items=[];
  for(const c of options) {
    const rule=Object.hasOwn(byOperation,c.operation) && byOperation[c.operation];
    if (rule) items.push({via:c.key,type:rule[0],transition:'new',goal:rule[1],app_id:rule[2]});
    for (const e of events.slice(0,-1)) {
      if(c.operation==='open_share_panel' && e.conversation_ref)
        items.push({via:c.key,type:'group_chat',transition:'resume',seq:e.seq,app_id:e.app_id,goal:'恢复之前的群聊继续沟通'});
      if(c.operation==='select_address' && /订单|结算/.test(e.fact))
        items.push({via:c.key,type:'product_purchase',transition:'resume',seq:e.seq,app_id:e.app_id,goal:'恢复先前的订单确认流程'});
    }
  }
  return items.map((b,i)=>({key:'b'+(i+1),...b}));
}

export function prepare(frames, history = [], {asOf} = {}) {
  requireValue(Array.isArray(history) && history.length <= 512 && history.every(record),'记忆必须是记录数组');
  const prefix = normalize(frames, asOf);
  const last = prefix.at(-1);
  const v = last.current_view?.app_id === last.context.foreground_app_id ? last.current_view : null;
  const objects = Object.fromEntries(Object.keys(v?.entities ?? {}).map((k,i)=>
    [k, (v.entities[k]?.type === '餐厅门店' ? 'place_' : 'obj_')+(i+1)]));
  const events = prefix.map(f=>{
    const a = f.action;
    const page = f.current_view?.app_id === f.context.foreground_app_id ? f.current_view?.page : null;
    const e = { seq:f.seq, app_id:a?.app_id ?? f.context.foreground_app_id, kind:a?.type ?? 'state_change',
      fact:[a?.label,a?.region,page && '当前页面为'+page].filter(Boolean).join(' · ') || '系统状态更新' };
    if (a?.conversation_ref) e.conversation_ref = a.conversation_ref;
    if (a?.name_ref) e.name_ref = a.name_ref;
    if (a?.type==='copy' && a.name_ref && a.conversation_ref) e.kind='place_name_copied';
    if (a?.type==='submit' && a.name_ref) e.kind='place_searched';
    const matched = f === last ? placeEvent(f,objects) : null;
    if (matched?.kind === 'place_details_opened') return matched;
    return e;
  });
  const searched = events.findLast(e=>e.kind==='place_searched');
  const copied = events.findLast(e=>e.kind==='place_name_copied' && e.seq<searched?.seq);
  const entity_ref = Object.keys(objects).find(k=>objects[k]===events.at(-1).object_id) ?? null;
  const records=history.filter(m=>m.source!=='verified_habit' &&
    (m.source==='ui_transition'||last.context.personalization!==false));
  requireValue(records.length<=24,'页面与任务记忆最多 24 条');
  const memory = lookupPlaceMemory(last,{ session:last.session, copied, searched, entity_ref },
    {version:records.length ? 'demo_1' : null, records});
  const options = actionOptions(last, v, objects);
  const {user_ref,personalization,...publicContext}=last.context;
  const payload = {
    trajectory:prefix.map((f,i)=>({event:events[i], time:f.event_at, action_type:f.action?.type,
      foreground:f.context.foreground_app_id, page:f.current_view?.app_id===f.context.foreground_app_id ? f.current_view?.page : null})),
    context:publicContext, current_view:v ? { app_id:v.app_id, page:v.page, entities:v.entities } : null,
    candidates:options, branches:branches(options,events,last.context.foreground_app_id), memory:memory.records
  };
  return { prefix, last, v, objects, events, memory, options, payload, records, history };
}

const tasks = new Set(['place_lookup','route_planning','group_chat','chat','address_selection','product_purchase',
  'payment','parcel_lookup','video_watch','join_meeting','video_call','other']);
const stages = new Set(['details','results','checkout','playing','composing','meeting_details','loading','other']);
const intents = new Set(['share_location','check_route','call_store','select_address','purchase','watch_video',
  'track_parcel','send_message','attend_meeting','other']);
const success = {share_location:'location_sent',check_route:'route_options_shown',call_store:'call_connected',
  select_address:'address_selected',purchase:'order_submitted',watch_video:'playback_started',
  track_parcel:'tracking_shown',send_message:'message_sent',attend_meeting:'meeting_joined'};
const list = a => Array.isArray(a) ? a : [];
export function assembleBase(ctx, p) {
  const { last, v, objects, events, prefix, options, memory } = ctx;
  requireValue(record(p) && Array.isArray(p.actions) && Object.hasOwn(p,'task') && Object.hasOwn(p,'intent'),
    '模型返回的字段不完整');
  const branch = ctx.payload.branches.find(b=>b.key===p.branch && b.via===p.actions[0]);
  p = { ...p, next:branch, prior:branch?.transition==='resume' ? {seq:branch.seq,type:branch.type} : p.prior };
  const version = { session:last.session, seq:last.seq, revision:last.revision };
  const known = new Set(events.map(e=>e.seq));
  const facts = [...new Set(list(p.evidence).filter(n=>known.has(n)))];
  if (!facts.length) facts.push(last.seq);
  const apps = new Map(prefix.filter(f=>f.current_view).map(f=>[f.current_view.app_id,f.current_view.app]));
  const available = new Set(memory.records.filter(m=>m.source!=='ui_transition').map(m=>m.id));
  const cited = [...new Set(list(p.memory).filter(k=>available.has(k)))];
  const references = source => cited.filter(k=>memory.records.some(m=>m.id===k && m.source===source));
  const byKey = new Map(options.map(option => [option.key, option]));
  const chosen = [...new Set(p.actions)].slice(0,3).map(k => byKey.get(k));
  requireValue(chosen.every(Boolean),'模型选择了候选集合外的操作');
  const target = Object.keys(objects).find(k=>k===p.entity || objects[k]===p.entity) ??
    chosen[0]?.entity_ref ?? (Object.keys(objects).length===1 ? Object.keys(objects)[0] : null);
  const object_id = Object.hasOwn(objects,target) ? objects[target] : null;
  const app_id = last.context.foreground_app_id;
  const suspended = [];
  const prior = prefix.find(f=>f.seq===p.prior?.seq && f.seq<last.seq);
  if (prior && tasks.has(p.prior.type) && p.prior.type !== 'other') {
    const id = prior.context.foreground_app_id;
    suspended.push({ id:'t'+prior.seq, task_type:p.prior.type, app_id:id, app:apps.get(id) ?? null,
      goal:labels[p.prior.type], stage:prior.current_view?.page ?? null, evidence:[prior.seq],
      conversation_ref:prior.action?.conversation_ref ?? null });
  }
  const active = prefix.find(f=>f.seq===p.start && f.seq>(prior?.seq ?? -1)) ??
    prefix.find(f=>f.context.foreground_app_id===app_id && f.seq>(prior?.seq ?? -1)) ?? last;
  const activeFacts = facts.filter(n=>n>=active.seq);
  const current = tasks.has(p.task) ? {
    id:'t'+active.seq, task_type:p.task, app_id, app:apps.get(app_id) ?? null,
    goal:safeText(p.goal) || labels[p.task], object:object_id ? { ...v.entities[target], id:object_id } : null,
    stage:stages.has(p.stage) ? p.stage : null, status:'active', source_task_id:suspended[0]?.id ?? null,
    evidence:activeFacts.length ? activeFacts : [last.seq]
  } : null;
  const intent = intents.has(p.intent) ? p.intent : null;
  const intentRows = !intent ? [] : [{ id:'i1', goal:safeText(p.why) || labels[intent],
    object_id, evidence:facts, memory_refs:cited, unconfirmed:'用户尚未确认最终目的', success_event:success[intent] ?? null }];
  const actions = chosen.map((c,i)=>({id:'a'+(i+1),type:c.type,target_id:c.target_id,object_id:c.object_id,
    operation:c.operation, intent_ids:intent && !i ? ['i1'] : [], memory_refs:i?[]:references('personal_L3'),
    expected_result:null}));
  const future = [];
  const resume = p.next?.transition === 'resume';
  if (tasks.has(p.next?.type) && ['new','resume'].includes(p.next.transition) &&
      (!resume || suspended[0]?.task_type===p.next.type)) {
    const targetApp = resume ? suspended[0].app_id : p.next.app_id;
    const trusted = suspended.some(t=>t.app_id===targetApp) || current?.app_id === targetApp;
    future.push({ id:branch.key, state:'candidate', intent_id:intent?'i1':null, via_action_id:actions[0]?.id ?? null,
      transition:p.next.transition, resume_task_id:resume ? suspended[0].id : null, task_type:p.next.type,
      app_id: trusted ? targetApp : null, goal:safeText(p.next.goal)||labels[p.next.type],
      object_id:actions[0]?.object_id??object_id,evidence:facts,memory_refs:references('personal_L2') });
  }
  const state = { ...version, current, suspended, events, objects };
  const draft = {...version, summary:safeText(p.summary),
    scene:{macro_scene:null,micro_scene:current?.goal ?? null,interaction:last.action?.type ?? null,
      unresolved:intent ? [] : ['目标尚不明确']}, intents:intentRows, actions, tasks:future };
  const result = snapshot(last,state,memory,draft);
  if (intent) result.user_intents[0].intent_type=intent;
  return result;
}

export function learnVerifiedMemory(frames,actual,audit,{asOf} = {}) {
  return learnScoped(normalize(frames,asOf),actual,audit);
}

export function assemble(ctx,p) {
  return contextualPrediction(ctx,assembleBase(ctx,p),ctx.history);
}

// 可复用已经配置模型的上一版本机工作台，不需要复制密钥。
async function fromPreviousServer(ctx) {
  const origin='http://127.0.0.1:8765';
  const frames=ctx.prefix.map(({context,...f})=>{
    const {user_ref,personalization,...rest}=context;
    return {...f,context:rest};
  });
  const res=await fetch(origin+'/api/predict',{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(50000),headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({frames,memory:ctx.records})});
  const run=await res.json();
  if(!res.ok||!run.output)throw Error(run.error||'原工作台未返回预测');
  if(run.output.basis)throw Error('上游已是新版，请关闭兼容转发');
  return run;
}

export async function predict(frames, history = [], call = invoke, options = {}) {
  const start = performance.now();
  const context = prepare(frames, history, options);
  const fast=call===invoke && localProposal(context);
  const relay=call===invoke && !process.env.DEEPSEEK_API_KEY && process.env.AGENT1_REUSE_V1==='1';
  const response = fast ? {proposal:fast,model:'local',tokens:{input:0,output:0}} :
    relay ? await fromPreviousServer(context) : await call(context.payload);
  const output = response.output ? contextualPrediction(context,response.output,history) : assemble(context,response.proposal);
  if(fast?.actions?.length)output.basis.action='local_search';
  return { output, latency_ms: Math.round(performance.now()-start), model:response.model,
    tokens:response.tokens, error:null,engine_version:5 };
}
