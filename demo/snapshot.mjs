import { accountScope, packetScope } from './identity.mjs';
import { isApp } from './app-visits.mjs';
import { isControlBehavior } from './capabilities.mjs';
import { components } from './intents.mjs';

export const outputVersion = 3;

// 在 Runtime 已完成事件对齐、任务跟踪器已生成上下文后，校验排序结果并组装快照。
// 首版只绑定已确认的前台可交互窗口。前台未知或不一致时跳过具体控件。
export function activeView(input) {
  const v = input.current_view;
  return v?.app_id && v.app_id === input.context.foreground_app_id ? v : null;
}
const viewId = v => (v ? v.window + ':' + v.id : null);
export const observedViewId = input => viewId(activeView(input));

export function isNewer(input, previous) {
  return (
    !previous ||
    (input.session === previous.session &&
      (input.seq > previous.seq || (input.seq === previous.seq && input.revision > previous.revision)))
  );
}

// 云端消费与端侧验收都对照各自最新观测。进入新会话时重置 previous。
export function isCurrent(snapshot, input) {
  if (!snapshot?.observed || !input?.context) return false;
  return (
    input.schema_version === 1 &&
    (snapshot.schema_version === 1 || snapshot.schema_version === outputVersion) &&
    snapshot.session === input.session &&
    snapshot.through_seq === input.seq &&
    snapshot.revision === input.revision &&
    snapshot.observed.view === observedViewId(input) &&
    snapshot.observed.foreground_app_id === input.context.foreground_app_id
  );
}

function control(view, objects, target_id, node, type) {
  return {
    type, target_id, label: node.label,
    ...(type === 'tap' && isControlBehavior(node.behavior) && { behavior: node.behavior }),
    operation: type === 'tap' ? (node.operation ?? null) : null,
    object_id: Object.hasOwn(view.entities, node.entity_ref) && Object.hasOwn(objects, node.entity_ref)
      ? (objects[node.entity_ref] ?? null) : null
  };
}
const systemAction = type => ({ type, target_id: null, label: null, object_id: null, operation: null });

export function candidates(input, objects) {
  const view = activeView(input);
  const controls = Object.entries(view?.targets ?? {}).flatMap(([target_id, node]) =>
    [...new Set(node.actions)].map(type => control(view, objects, target_id, node, type))
  );
  return [...controls, ...Array.from(new Set(input.system_actions), systemAction)];
}

export class SnapshotError extends Error {}

function check(ok, message) {
  if (!ok) throw new SnapshotError(message);
}

// prepare() is public. Its projected options cannot certify themselves when
// assemble() is called later. Re-read just the selected controls from the frame.
export function checkAction({ last, objects }, action) {
  const { type, target_id } = action;
  const view = activeView(last);
  const node = typeof target_id === 'string' && Object.hasOwn(view?.targets ?? {}, target_id)
    ? view.targets[target_id] : null;
  const actual = target_id === null
    ? Array.isArray(last.system_actions) && last.system_actions.includes(type) && systemAction(type)
    : view?.entities && Array.isArray(node?.actions) && node.actions.includes(type) &&
      control(view, objects, target_id, node, type);
  check(actual && actual.object_id === action.object_id && actual.operation === action.operation,
    '控件、能力、操作或对象不匹配');
}

function uniqueIds(rows) {
  const ids = rows.map(r => r.id);
  check(ids.every(id => typeof id === 'string' && id.length > 0) && ids.length === new Set(ids).size, 'ID 缺失或重复');
}

// A detached observation identity shared by early forecasts and checked proposals.
// The full trajectory and raw account context stay in prepareInput().
export function snapshotBase(input) {
  const { session, seq, revision, available_at, context } = input;
  const scope = accountScope(session, context.user_ref);
  return {
    schema_version: 1, session, through_seq: seq, revision, as_of: available_at,
    observed: { session, seq, revision, view: observedViewId(input),
      foreground_app_id: context.foreground_app_id, ...(scope && { account_scope: scope }) }
  };
}

// Proposals and replayed packets use the same prepared control set. Check
// references once, before any contextual reordering of those controls.
export function snapshot(ctx, packet) {
  const { last, memory, events, v } = ctx;
  const { current_task, suspended_tasks, user_intents, next_actions, next_tasks } = packet;
  check(last.schema_version === 1, '不支持的接口版本');
  check(memory.session === last.session && memory.seq === last.seq && memory.revision === last.revision,
    '检索结果已过期');
  const tracked = [current_task, ...suspended_tasks].filter(Boolean);
  const linked = [...user_intents, ...next_actions, ...next_tasks];
  uniqueIds(tracked);
  uniqueIds(memory.records);
  uniqueIds(linked);
  const known = new Set();
  for (const { seq } of events) {
    check(seq <= last.seq, '轨迹越界');
    known.add(seq);
  }
  const objects = new Set(Object.values(ctx.objects));
  const personal = new Set(memory.records.filter(m => m.source !== 'ui_transition').map(m => m.id));
  for (const row of [...tracked, ...user_intents, ...next_tasks]) {
    check(row.evidence.every(id => known.has(id)), '缺少事件依据');
    check(row.object_id == null || objects.has(row.object_id), '引用未知对象');
  }
  for (const row of linked) check(row.memory_refs.every(id => personal.has(id)), '找不到历史依据');
  const intents = user_intents.map((row, index) => {
    const parts = components(row);
    return {
      id: row.id, rank: index + 1, intent_type: row.intent_type,
      ...(parts && { ...parts, support: row.support }),
      ...(row.requires && { requires: row.requires }),
      ...(row.description && { description: row.description }),
      ...(row.description && row.detail && { detail: row.detail }),
      object_id: row.object_id, evidence: row.evidence, memory_refs: row.memory_refs
    };
  });
  const seen = [];
  for (const a of next_actions) {
    checkAction(ctx, a);
    check(!seen.some(c => c.type === a.type && c.target_id === a.target_id), '重复动作需先合并关联意图');
    seen.push(a);
    check(a.intent_ids.every(id => intents.some(i => i.id === id)), '操作引用未知意图');
  }
  for (const t of next_tasks) {
    check(!t.intent_id || intents.some(i => i.id === t.intent_id), '任务引用未知意图');
    check(!t.via_action_id || next_actions.some(a =>
      a.id === t.via_action_id && (!t.intent_id || a.intent_ids.includes(t.intent_id))), '任务引用旧操作');
    const prior = suspended_tasks.find(x => x.id === t.resume_task_id);
    check(t.transition === 'resume' ? prior : t.transition === 'new' && t.resume_task_id === null, '恢复目标无效');
    if (prior) {
      t.app_id = prior.app_id;
      t.task_type = prior.task_type;
    }
    check(t.app_id == null || t.app_id === v?.app_id || tracked.some(row => row.app_id === t.app_id), '未知目标应用');
  }
  return { ...snapshotBase(last), current_task, suspended_tasks, user_intents: intents, next_actions,
    next_tasks: next_actions[0]?.intent_ids.length > 1 ? [] : next_tasks };
}

// 时限以本地单调时钟计。通过此检查只允许评估预测，策略仍由下游单独校验。
export function withinWindow(packet, input, gate) {
  return (
    gate?.enabled === true &&
    !packet?.superseded &&
    (gate.observation_id == null || gate.observation_id === packet?.observation_id) &&
    Number.isFinite(gate.nowMs) &&
    Number.isFinite(gate.deadlineMs) &&
    gate.nowMs < gate.deadlineMs &&
    isCurrent(packet, input) &&
    packet.as_of === input.available_at &&
    packetScope(packet) === accountScope(input.session, input.context.user_ref)
  );
}

// Independent of a predicted tap. A conditional destination is only a candidate.
export function canUseForeground(packet, input, gate) {
  return withinWindow(packet, input, gate) && hasForeground(packet);
}

export function hasForeground(packet) {
  const app = packet?.next_app;
  if (packet?.schema_version === outputVersion) {
    const current = packet.observed?.foreground_app_id;
    const ids = app?.app_ids;
    return !packet.superseded && app?.status === 'available' && isApp(current) &&
      Array.isArray(ids) && ids.length > 0 && ids.length <= 3 &&
      Number.isSafeInteger(app.candidate_count) && app.candidate_count >= ids.length &&
      Array.from(ids).every(id => isApp(id) && id.trim() !== current.trim()) &&
      new Set(ids.map(id => id.trim())).size === ids.length;
  }
  const f = packet?.foreground_forecast;
  return (
    hasAppDestinations(f, packet?.observed?.foreground_app_id) &&
    f.current_app_id === packet.observed.foreground_app_id &&
    (!Array.isArray(f.recent_app_ids) || f.recent_app_ids.every(isApp)) &&
    (!f.outside || (Array.isArray(f.recent_app_ids) && !f.recent_app_ids.includes(f.outside.app_id)))
  );
}

// Validate the main ranking and any internal out-of-history choice.
export function hasAppDestinations(f, current) {
  if (
    f?.given_next_in_session !== true ||
    !isApp(current) ||
    !Array.isArray(f.destinations) ||
    !f.destinations.length ||
    f.destinations.length > 3
  )
    return false;
  const valid = x =>
    isApp(x?.app_id) &&
    x.app_id.trim() !== current.trim() &&
    Number.isFinite(x.rank_weight) &&
    x.rank_weight >= 0 &&
    x.rank_weight <= 1;
  return (
    f.destinations.every(valid) &&
    new Set(f.destinations.map(x => x.app_id)).size === f.destinations.length &&
    (!f.outside || valid(f.outside))
  );
}
