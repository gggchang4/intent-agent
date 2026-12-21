import { candidates, isNewer, lookupPlaceMemory, placeEvent } from '../replay/chain.mjs';
import { currentSession } from './app-visits.mjs';
import { linkedRequest, openSources, taskContext } from './task-context.mjs';
import { publicContext, publicMemory, publicView } from './model-input.mjs';

function requireValue(condition, reason) { if (!condition) throw new Error(reason); }
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const scalarFields = (row, fields) => fields.every(field => row?.[field] == null ||
  ['string', 'number', 'boolean'].includes(typeof row[field]));

export const eventTime = value => typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;

// 同一版本重传不应推迟观测时刻。
function preferred(frame, prior) {
  return isNewer(frame, prior) || (frame.seq === prior.seq && frame.revision === prior.revision &&
    eventTime(frame.available_at) < eventTime(prior.available_at));
}

// asOf 只限制可选的触发帧。快照的实际截点仍是触发帧自己的 available_at。
export function availablePrefix(frames, asOf) {
  if (!Array.isArray(frames) || !frames.length) return null;
  const limit = asOf === undefined ? Infinity : eventTime(asOf);
  let trigger;
  for (const frame of frames) {
    const at = eventTime(frame?.available_at);
    if (!Number.isInteger(frame?.seq) || !Number.isInteger(frame.revision) ||
        frame.revision < 0 || frame.session !== frames[0].session ||
        !(eventTime(frame.event_at) <= at)) return null;
    if (at <= limit && preferred(frame, trigger)) trigger = frame;
  }
  if (!trigger) return null;
  // 先排除晚到的历史修订，再选版本，保留当时已经可用的旧版。
  const cutoff = eventTime(trigger.available_at);
  const latest = new Map();
  for (const frame of frames) {
    if (eventTime(frame.available_at) > cutoff) continue;
    if (preferred(frame,latest.get(frame.seq))) latest.set(frame.seq,frame);
  }
  return [...latest.values()].sort((a,b)=>a.seq-b.seq);
}

export function normalize(frames, asOf) {
  requireValue(Array.isArray(frames) && frames.length > 0 && frames.length <= 32,'轨迹需包含 1 到 32 帧');
  const prefix = availablePrefix(frames,asOf);
  requireValue(prefix,'检查会话、事件版本、时间和预测截点');
  for (const f of prefix) {
    requireValue(f.schema_version === 1 && typeof f.session === 'string' && f.session.trim() &&
      record(f.context) && Array.isArray(f.system_actions) && f.system_actions.every(a=>typeof a==='string') &&
      ((f.kind === 'user_action' && record(f.action)) || (f.kind === 'state_change' && f.action === null)),
      '检查会话、事件版本、时间和动作格式');
    const {user_ref, personalization} = f.context;
    requireValue((user_ref == null || (typeof user_ref === 'string' && user_ref.trim())) &&
      (personalization === undefined || typeof personalization === 'boolean'), '用户标识或个性化开关无效');
    const v = f.current_view;
    // Candidate labels and action references are copied into typed model fields.
    // Reject nested extensions here instead of stringifying arbitrary objects.
    requireValue(scalarFields(f.context, ['foreground_app_id']) &&
      scalarFields(f.action, ['app_id','type','label','region','conversation_ref','name_ref']) &&
      scalarFields(v, ['app','app_id','page']), '页面、操作或前台字段格式无效');
    requireValue(!v || (record(v.targets) && record(v.entities) && v.window && v.id &&
      Object.values(v.entities).every(record) &&
      Object.values(v.targets).every(t=>record(t) && scalarFields(t,['label','operation','entity_ref']) &&
        Array.isArray(t.actions) && t.actions.every(x=>typeof x==='string'))),
      '控件树缺少版本、实体或动作能力');
  }
  // A reused session id must not join observations across an account switch.
  // Treat missing identity as a separate scope, including a logout. Keep only
  // the contiguous suffix and disable ambiguous cross-session memory for it.
  const session = currentSession(prefix);
  const last = session.at(-1);
  const owner = last.context.user_ref ?? null;
  const boundary = session.findLastIndex(f => (f.context.user_ref ?? null) !== owner);
  if (boundary < 0) return session;
  const isolated = session.slice(boundary + 1);
  isolated[isolated.length - 1] = {...last, context: {...last.context, personalization: false}};
  return isolated;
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
  const prior = events.slice(0, -1);
  const items=[];
  for(const c of options) {
    const rule=Object.hasOwn(byOperation,c.operation) && byOperation[c.operation];
    if (rule) items.push({via:c.key,type:rule[0],transition:'new',goal:rule[1],app_id:rule[2]});
    if (c.operation !== 'open_share_panel' && c.operation !== 'select_address') continue;
    for (const e of prior) {
      if(c.operation==='open_share_panel' && e.conversation_ref)
        items.push({via:c.key,type:'group_chat',transition:'resume',seq:e.seq,app_id:e.app_id,goal:'恢复之前的群聊继续沟通'});
      if(c.operation==='select_address' && /订单|结算/.test(e.fact))
        items.push({via:c.key,type:'product_purchase',transition:'resume',seq:e.seq,app_id:e.app_id,goal:'恢复先前的订单确认流程'});
    }
  }
  return items.map((b,i)=>({key:'b'+(i+1),...b}));
}

const matchesForeground = f => f.current_view?.app_id === f.context.foreground_app_id;

function describeEvent(frame, page, objects) {
  if (objects) {
    const matched = placeEvent(frame, objects);
    if (matched?.kind === 'place_details_opened') return matched;
  }
  const a = frame.action;
  const event = {
    seq: frame.seq, app_id: a?.app_id ?? frame.context.foreground_app_id,
    kind: a?.type ?? 'state_change',
    fact: [a?.label, a?.region, page && '当前页面为'+page].filter(Boolean).join(' · ') || '系统状态更新'
  };
  if (a?.conversation_ref) event.conversation_ref = a.conversation_ref;
  if (a?.name_ref) event.name_ref = a.name_ref;
  if (a?.type === 'copy' && a.name_ref && a.conversation_ref) event.kind = 'place_name_copied';
  if (a?.type === 'submit' && a.name_ref) event.kind = 'place_searched';
  return event;
}

function placeMemory(last, events, sources, objects, history) {
  const searched = events.findLast(e => e.kind === 'place_searched' && sources.has(e.seq));
  const copied = events.findLast(e => e.kind === 'place_name_copied' && sources.has(e.seq) && e.seq < searched?.seq);
  const entity_ref = Object.keys(objects).find(k => objects[k] === events.at(-1).object_id) ?? null;
  const records = history.filter(m => m.source !== 'verified_habit').map(publicMemory);
  requireValue(records.length <= 24, '页面与任务记忆最多 24 条');
  const memory = lookupPlaceMemory(last, {session:last.session, copied, searched, entity_ref},
    {version:records.length ? 'demo_1' : null, records});
  return {records, memory};
}

function scopedHistory(history, owner, allowed) {
  return history.filter(row => {
    if (row.source === 'verified_habit') return allowed; // Locally matched by hashed owner in habits.
    if (row.user_ref != null && row.user_ref !== owner) return false;
    if (row.source === 'ui_transition') return true;
    // Anonymous L2/L3 fixtures are valid only in anonymous sessions.
    return allowed && (row.user_ref ?? null) === owner &&
      (row.source === 'personal_L2' || row.source === 'personal_L3');
  });
}

export function prepareInput(frames, history = [], asOf, {prefixOnly = false} = {}) {
  requireValue(Array.isArray(history) && history.length <= 512 && history.every(record), '记忆必须是记录数组');
  const prefix = normalize(frames, asOf);
  const last = prefix.at(-1);
  const allowHistory = !prefixOnly && prefix.every(f => f.context.personalization !== false);
  history = scopedHistory(history, last.context.user_ref ?? null, allowHistory);
  const v = matchesForeground(last) ? last.current_view : null;
  const objects = Object.fromEntries(Object.entries(v?.entities ?? {}).map(([key, entity], i) =>
    [key, (entity.type === '餐厅门店' ? 'place_' : 'obj_') + (i+1)]));
  const trajectory = prefix.map(f => {
    const page = matchesForeground(f) ? f.current_view?.page : null;
    return {event:describeEvent(f, page, f === last ? objects : null), time:f.event_at,
      action_type:f.action?.type, foreground:f.context.foreground_app_id, page};
  });
  const events = trajectory.map(step => step.event);
  const sources = openSources(prefix);
  const {records, memory} = placeMemory(last, events, sources, objects, history);
  const options = actionOptions(last, v, objects);
  // Assign branch IDs before filtering. Older snapshots refer to the original keys.
  const paths = branches(options, events, last.context.foreground_app_id)
    .filter(b => b.transition !== 'resume' || sources.has(b.seq));
  const payload = {
    trajectory, context:publicContext(last.context, allowHistory),
    current_view:publicView(v),
    candidates:options, branches:paths, memory:memory.records
  };
  const ctx = {prefix,last,v,objects,events,memory,options,payload,records,history,allowHistory,
    taskContext:taskContext(prefix),sources};
  ctx.request = linkedRequest(ctx);
  return ctx;
}
