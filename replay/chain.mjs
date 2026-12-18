import {isApp} from '../demo/app-visits.mjs';

// 在 Runtime 已完成事件对齐、任务跟踪器已生成上下文后，校验排序结果并组装快照。
// 首版只绑定已确认的前台可交互窗口。前台未知或不一致时跳过具体控件。
function activeView(input) {
  const v = input.current_view;
  return v?.app_id && v.app_id === input.context.foreground_app_id ? v : null;
}
const viewId = v => v ? v.window + ':' + v.id : null;
export const observedViewId = input => viewId(activeView(input));
const ranked = items => items.map((item, index) => ({ ...item, rank: index + 1 }));

export function isNewer(input, previous) {
  return !previous || (input.session === previous.session &&
    (input.seq > previous.seq ||
      (input.seq === previous.seq && input.revision > previous.revision)));
}

// 云端消费与端侧验收都对照各自最新观测。进入新会话时重置 previous。
export function isCurrent(snapshot, input) {
  if (!snapshot?.observed || !input?.context) return false;
  return input.schema_version === 1 && snapshot.schema_version === 1 &&
    snapshot.session === input.session && snapshot.through_seq === input.seq &&
    snapshot.revision === input.revision && snapshot.observed.view === observedViewId(input) &&
    snapshot.observed.foreground_app_id === input.context.foreground_app_id;
}

export function candidates(input, objects) {
  const view = activeView(input);
  const controls = Object.entries(view?.targets ?? {}).flatMap(([target_id, node]) =>
    [...new Set(node.actions)].map(type => ({ type, target_id, label: node.label,
      operation: type === 'tap' ? node.operation ?? null : null,
      object_id: Object.hasOwn(view.entities,node.entity_ref) && Object.hasOwn(objects,node.entity_ref)
        ? objects[node.entity_ref] ?? null : null })));
  const system = [...new Set(input.system_actions)].map(type => ({ type, target_id: null, label: null, object_id: null, operation: null }));
  return [...controls, ...system];
}

// 回放中的示例页面规则。输入为端侧对齐后的控件与区域，原始无障碍树不出端。
export function placeEvent(input, objects) {
  const a = input.action;
  const v = activeView(input);
  if (input.kind !== 'user_action' || a?.type !== 'tap') return null;
  const event = { seq: input.seq, app_id: a.app_id, kind: 'tap', fact: a.label ? '点击' + a.label : '发生点击' };
  if (!v || a.app_id !== v.app_id || v.app_id !== 'app_map' || v.app_build !== 'demo-1' ||
      a.label !== '详情' || v.page !== '门店详情') return event;
  const entities = Object.entries(v.entities).filter(([ref, obj]) =>
    objects[ref] && obj.type === '餐厅门店' && obj.name && obj.branch && a.region === obj.name + '·' + obj.branch);
  if (entities.length !== 1) return event;
  const [ref, obj] = entities[0];
  const taps = Object.values(v.targets).filter(t => t.entity_ref === ref && t.actions.includes('tap'));
  const complete = ['分享', '路线', '电话'].every(label => taps.some(t => t.label === label));
  if (!complete) return event;
  return { ...event, kind: 'place_details_opened', object_id: objects[ref],
    fact: '点击' + obj.branch + '的详情按钮，页面显示分享、路线和电话入口' };
}

// 本例的端侧检索条件。关联标识只在本次会话内比较，无需保存剪贴板原文。
export function lookupPlaceMemory(input, prefix, index) {
  const v = activeView(input);
  const { copied, searched, entity_ref } = prefix;
  const opened = v?.entities[entity_ref];
  const fromGroup = prefix.session === input.session && copied?.kind === 'place_name_copied' && copied.app_id === 'app_chat' &&
    searched?.kind === 'place_searched' && !!copied.name_ref &&
    copied.name_ref === searched?.name_ref && searched.name_ref === opened?.name_ref &&
    copied.seq < searched.seq && searched.seq < input.seq &&
    searched.app_id === v?.app_id && v?.page === '门店详情';
  const canShare = Object.values(v?.targets ?? {}).some(node => node.operation === 'open_share_panel' &&
    node.actions.includes('tap') && node.entity_ref === entity_ref);
  const records = index.records.filter(r => {
    if (r.source === 'ui_transition') {
      return v && r.app_id === v.app_id && r.app_build === v.app_build && r.page === v.page &&
        Object.values(v.targets).some(t => t.operation === r.operation && t.actions.includes('tap'));
    }
    if (!fromGroup || r.scope !== 'group_place_details') return false;
    if (r.source === 'personal_L2') return true;
    return r.source === 'personal_L3' && canShare;
  }).map(({ scope, ...record }) => record);
  return { session: input.session, seq: input.seq, revision: input.revision, version: index.version, records };
}

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function uniqueIds(rows) {
  const ids = rows.map(r => r.id);
  check(ids.every(id => typeof id === 'string' && id.length > 0) &&
    ids.length === new Set(ids).size, 'ID 缺失或重复');
}

// 模型返回的是候选建议。会话、观测、对象、应用和控件能力由程序提供。
export function snapshot(input, state, memory, draft) {
  const v = activeView(input);
  const choices = candidates(input, state.objects);
  const events = state.events;
  const known = new Set(events.map(e => e.seq));
  const records = memory?.records ?? [];
  const sameVersion = x => x.session === input.session && x.seq === input.seq && x.revision === input.revision;
  check(input.schema_version === 1, '不支持的接口版本');
  check(events.every(e => e.seq <= input.seq), '轨迹越界');
  check(!memory || sameVersion(memory), '检索结果已过期');
  check(sameVersion(state) && sameVersion(draft), '任务状态或推理结果已过期');
  const tracked = [state.current, ...state.suspended].filter(Boolean);
  uniqueIds(tracked);
  uniqueIds(records);
  uniqueIds([...draft.intents, ...draft.actions, ...draft.tasks]);
  const objects = new Set([...Object.values(state.objects), ...tracked.map(t => t.object?.id),
    ...events.map(e => e.object_id)].filter(Boolean));
  for (const row of [...tracked, ...draft.intents, ...draft.tasks]) {
    check(row.evidence.every(id => known.has(id)), '缺少事件依据');
    check(row.object_id == null || objects.has(row.object_id), '引用未知对象');
  }
  for (const row of [...draft.intents, ...draft.actions, ...draft.tasks]) {
    check(row.memory_refs.every(id => records.some(m => m.id === id &&
      m.source !== 'ui_transition')), '找不到历史依据');
  }
  const intents = ranked(draft.intents.map(i => ({
    id: i.id, goal: i.goal, object_id: i.object_id, evidence: i.evidence,
    memory_refs: i.memory_refs, unconfirmed: i.unconfirmed, success_event: i.success_event
  })));
  const seen = new Set();
  const actions = ranked(draft.actions.map(a => {
    const typeOnly = a.target_id === null && ['tap', 'long_press', 'edit', 'swipe'].includes(a.type);
    const c = typeOnly ? { type: a.type, target_id: null, label: null, object_id: null, operation: null } :
      choices.find(x => x.type === a.type && x.target_id === a.target_id);
    check(c && c.object_id === a.object_id && (a.operation ?? null) === (c.operation ?? null),
      '控件、能力、操作或对象不匹配');
    const key = JSON.stringify([c.type, c.target_id, c.object_id]);
    check(!seen.has(key), '重复动作需先合并关联意图');
    seen.add(key);
    check(a.intent_ids.every(id => intents.some(i => i.id === id)), '操作引用未知意图');
    const rule = records.find(m => v && c.operation && m.source === 'ui_transition' &&
      m.app_id === v.app_id && m.app_build === v.app_build && m.page === v.page &&
      m.operation === c.operation);
    return { id: a.id, ...c, expected_foreground_app_id: rule?.foreground_app_id ?? null,
      intent_ids: a.intent_ids, expected_result: a.expected_result ?? null,
      memory_refs: rule ? [...a.memory_refs, rule.id] : a.memory_refs };
  }));
  // 仅使用回放的已知应用。真实接入时由 Runtime 提供可用应用映射。
  const apps = new Map([...tracked, v].filter(Boolean).map(row => [row.app_id, row.app]));
  const tasks = ranked(draft.tasks.map(t => {
    check(['candidate', 'supported'].includes(t.state), '无效的分支状态');
    check(t.state !== 'supported' || state.supported?.includes(t.id), '缺少分支支持证据');
    check(!t.intent_id || intents.some(i => i.id === t.intent_id), '任务引用未知意图');
    check(!t.via_action_id || actions.some(a => a.id === t.via_action_id &&
      (!t.intent_id || a.intent_ids.includes(t.intent_id))), '任务引用旧操作');
    const prior = state.suspended.find(x => x.id === t.resume_task_id);
    check(t.transition === 'resume' ? prior : t.transition === 'new' && t.resume_task_id === null,
      '恢复目标无效');
    const app_id = prior?.app_id ?? t.app_id ?? null;
    check(app_id === null || apps.has(app_id), '未知目标应用');
    const foreground_change = !input.context.foreground_app_id || !app_id ? null :
      app_id === input.context.foreground_app_id ? 'stay' : events.some(e => e.app_id === app_id) ? 'return' : 'switch';
    return { id: t.id, state: t.state, intent_id: t.intent_id, via_action_id: t.via_action_id,
      transition: t.transition, resume_task_id: t.resume_task_id, task_type: prior?.task_type ?? t.task_type,
      goal: t.goal, object_id: t.object_id, app_id, app: apps.get(app_id) ?? null, foreground_change,
      evidence: t.evidence, memory_refs: t.memory_refs };
  }));
  const used = new Set([...intents, ...actions, ...tasks].flatMap(row => row.memory_refs));
  const scene = draft.scene && { macro_scene: draft.scene.macro_scene, micro_scene: draft.scene.micro_scene,
    interaction: draft.scene.interaction, unresolved: draft.scene.unresolved };
  return structuredClone({
    schema_version: 1, session: input.session, through_seq: input.seq, revision: input.revision,
    as_of: input.available_at, prediction_status: actions.length || tasks.length ? 'ranked' : 'abstained',
    summary: draft.summary,
    observed: { ...input.context, view: viewId(v), page: v?.page ?? null, events },
    scene, current_task: state.current, suspended_tasks: state.suspended,
    memory_version: memory?.version ?? null, memory_evidence: records.filter(m => used.has(m.id)),
    user_intents: intents, next_actions: actions, next_tasks: tasks
  });
}

// 时限以本地单调时钟计。通过此检查只允许评估预测，策略仍由下游单独校验。
export function withinWindow(packet, input, gate) {
  return gate?.enabled === true && Number.isFinite(gate.nowMs) && Number.isFinite(gate.deadlineMs) &&
    gate.nowMs < gate.deadlineMs && isCurrent(packet, input);
}

// Independent of a predicted tap. A conditional destination is only a candidate.
export function canUseForeground(packet,input,gate){
  return withinWindow(packet,input,gate) && hasForeground(packet);
}

export function hasForeground(packet) {
  const f=packet?.foreground_forecast;
  return hasAppDestinations(f,packet?.observed?.foreground_app_id) &&
    f.current_app_id===packet.observed.foreground_app_id &&
    (!Array.isArray(f.recent_app_ids) || f.recent_app_ids.every(isApp)) &&
    (!f.outside || (Array.isArray(f.recent_app_ids) && !f.recent_app_ids.includes(f.outside.app_id)));
}

// Agent 2 omits the private recent-app list. Its public destination check
// still applies to both the main ranking and the independent outside choice.
export function hasAppDestinations(f,current) {
  if(f?.given_next_in_session!==true || !isApp(current) || !Array.isArray(f.destinations) ||
    !f.destinations.length || f.destinations.length>3)return false;
  const valid=x=>isApp(x?.app_id) && x.app_id.trim()!==current.trim() &&
    Number.isFinite(x.rank_weight) && x.rank_weight>=0 && x.rank_weight<=1;
  return f.destinations.every(valid) &&
    new Set(f.destinations.map(x=>x.app_id)).size===f.destinations.length &&
    (!f.outside || valid(f.outside));
}

export function canUsePrediction(packet, input, gate) {
  return withinWindow(packet, input, gate) && packet.prediction_status === 'ranked' &&
    Array.isArray(packet.next_actions) && Array.isArray(packet.next_tasks) &&
    (packet.next_actions.length > 0 || packet.next_tasks.length > 0);
}

// 行为层可独立消费。具体动作仍由 canUsePrediction 检查，空答时不可使用。
export function canUseBehavior(packet,input,gate) {
  return withinWindow(packet,input,gate) && hasBehavior(packet);
}

export function hasBehavior(packet) {
  const b=packet?.next_behavior;
  if(!b?.type || b.type==='other' ||
     !Array.isArray(b.action_ids) || !Array.isArray(packet.next_actions))return false;
  if(b.specificity==='behavior_only')return packet.prediction_status==='abstained' &&
    !b.action_ids.length && !packet.next_actions.length;
  const top=packet.next_actions[0];
  return packet.prediction_status==='ranked' && top?.behavior_type===b.type &&
    b.action_ids.includes(top.id) && b.action_ids.every(id=>packet.next_actions.some(a=>a?.id===id&&a?.behavior_type===b.type));
}

// 当前前台、是否恢复原群、本次发送结果独立记录。没有可判定结果时保留 null。
export function shareProgress(task, intent, { foregroundApp, view, attempt, events = [] }) {
  const foreground = foregroundApp == null ? null : foregroundApp === task.app_id;
  let resumed = null;
  if (foreground && view?.app_id === foregroundApp && view.page === '聊天页' &&
      task.conversation_ref && view.conversation_ref && view.continued === true) {
    resumed = view.conversation_ref === task.conversation_ref;
  }
  const sent = intent.object_id && attempt && events.some(e => e.attempt === attempt &&
    e.kind === intent.success_event && e.object_id === intent.object_id) ? true : null;
  return { foreground, resumed, sent };
}

// 每条记录来自独立回标的一次机会。null 表示该项后续不可见。
export function countOutcomes(rows, field) {
  const seen = new Map();
  for (const row of rows) {
    if (row[field] == null) continue;
    check(typeof row[field] === 'boolean' && row.session && row.opportunity != null, '无效的标注或机会');
    const key = JSON.stringify([row.session, row.opportunity]);
    if (seen.has(key) && seen.get(key) !== row[field]) throw new Error('同一机会的标注冲突');
    seen.set(key, row[field]);
  }
  return { matches: [...seen.values()].filter(Boolean).length, opportunities: seen.size };
}
