import { behaviorLabels, category, familyHistory } from '../behavior.mjs';
import { focus, inView } from './controls.mjs';

// 返回刚打开的同一对象后，降低立刻重复打开它的优先级。只在模型已有的备选里选。
export function afterReturn(ctx, choices) {
  const a = ctx.last.action,
    top = choices[0];
  if (
    !ctx.v ||
    a?.type !== 'back' ||
    a.app_id !== ctx.v.app_id ||
    a.window !== ctx.v.window ||
    top?.operation !== 'open_place' ||
    !a.region ||
    a.region !== focus(ctx, top)?.name
  )
    return;
  const prior = ctx.prefix.at(-2)?.current_view;
  if (
    a.view !== 'detail' &&
    !(
      prior &&
      prior.app_id === a.app_id &&
      prior.window === a.window &&
      prior.id === a.view &&
      typeof prior.page === 'string' &&
      prior.page.includes('详情')
    )
  )
    return;
  return choices
    .slice(1)
    .find(
      c =>
        c.type === 'tap' &&
        c.operation &&
        c.operation !== top.operation &&
        c.object_id === top.object_id &&
        c.operation !== 'search'
    );
}

// 有明确入口的一步业务转移。分享面板、多义入口和订单确认仍需独立证据。
function routeBranch(ctx, out, action) {
  const c = inView(ctx, action);
  if (
    !c?.object_id ||
    c.operation !== 'view_routes' ||
    out.current_task?.task_type !== 'place_lookup' ||
    out.current_task.app_id !== ctx.v?.app_id ||
    !focus(ctx, c)
  )
    return;
  const branches = ctx.payload.branches.filter(b => b.via === c.key);
  if (
    branches.length !== 1 ||
    branches[0].type !== 'route_planning' ||
    branches[0].transition !== 'new' ||
    branches[0].app_id !== ctx.v.app_id
  )
    return;
  const b = branches[0];
  return {
    id: b.key,
    state: 'candidate',
    intent_id: null,
    via_action_id: action.id,
    transition: b.transition,
    resume_task_id: null,
    task_type: b.type,
    app_id: b.app_id,
    goal: b.goal,
    object_id: c.object_id,
    evidence: [ctx.last.seq],
    memory_refs: []
  };
}

export function routeEntry(ctx, out, history, ranking, allowed) {
  if (
    !allowed ||
    ranking !== 'model' ||
    out.current_task?.task_type !== 'place_lookup' ||
    !['other', 'check_route'].includes(out.user_intents[0]?.intent_type) ||
    out.user_intents.length !== 1 ||
    ctx.last.action?.type !== 'edit' ||
    out.next_actions[0]?.operation !== 'open_place'
  )
    return;
  const item = out.next_actions[0],
    ref = ctx.v.targets[item.target_id]?.entity_ref;
  if (!item.object_id || ctx.v.entities[ref]?.name !== ctx.last.action.region || item.memory_refs.length) return;
  const opts = ctx.options.filter(a => a.operation === 'view_routes' && a.object_id === item.object_id);
  if (opts.length !== 1) return;
  const selected = out.next_actions.find(a => a.target_id === opts[0].target_id);
  if (!selected || selected.intent_ids.length || selected.memory_refs.length) return;
  const h = history
    .filter(m => m.prior?.scene && m.prior?.behavior)
    .map(m => ({ ...m, scene: m.prior.scene, behavior: m.prior.behavior }));
  const winner = familyHistory(ctx, h);
  if (winner?.type !== 'plan_route') return;
  out.next_actions = [selected, ...out.next_actions.filter(a => a !== selected)];
  item.intent_ids = [];
  selected.intent_ids = [out.user_intents[0].id];
  out.summary = '正在查找地点，依据先前路径，可能直接查看路线。';
  return {
    category,
    action: 'trajectory_history',
    behavior: {
      type: 'plan_route',
      label: behaviorLabels.plan_route,
      basis: 'trajectory_history',
      specificity: 'family_first',
      evidence: winner
    }
  };
}
// Only the leading action can start a task. Preserve the remaining routes as conditional branches.
export function linkRoutes(ctx, out, ranking) {
  const { last } = ctx;
  const intent = out.user_intents[0];
  const top = out.next_actions[0];
  const conditional = [];
  let transition = out.next_tasks.length ? 'model' : null;
  if (!out.next_tasks.length && (!intent || ['other', 'check_route'].includes(intent.intent_type))) {
    for (const a of out.next_actions) {
      const task = routeBranch(ctx, out, a);
      if (!task) continue;
      if (a !== top || ranking === 'verified_habit' || ranking === 'recent_habit') {
        conditional.push(task);
        continue;
      }
      if (
        intent?.intent_type === 'check_route' &&
        a.intent_ids.includes(intent.id) &&
        (!intent.object_id || intent.object_id === a.object_id)
      )
        task.intent_id = intent.id;
      a.expected_result = '进入该地点的路线规划页';
      out.next_tasks.push(task);
      transition = 'direct_entry';
    }
  }
  const linked = out.next_tasks.find(
    t =>
      t.task_type === 'route_planning' &&
      t.via_action_id === top?.id &&
      top?.operation === 'view_routes' &&
      top.object_id &&
      t.object_id === top.object_id
  );
  if (linked && intent?.intent_type === 'other' && (!intent.object_id || intent.object_id === top.object_id)) {
    Object.assign(intent, {
      intent_type: 'check_route',
      goal: '可能想查看前往该地点的路线',
      object_id: top.object_id,
      unconfirmed: '根据首选路线入口推断，尚未点击',
      success_event: 'route_options_shown',
      memory_refs: [],
      evidence: [last.seq]
    });
    top.intent_ids = [intent.id];
    linked.intent_id = intent.id;
    out.summary = '正在查看地点信息，首选操作指向路线规划，出行方式尚未确定。';
  }
  return { conditional, transition };
}

export function routeGoal({ task, intent, src, selected, top, label, q }) {
  if (
    task.task_type !== 'route_planning' ||
    intent.intent_type !== 'check_route' ||
    src.operation !== 'view_routes' ||
    selected.type !== '路线目的地' ||
    selected.name !== q ||
    top.operation !== 'filter'
  )
    return;
  intent.goal = '选择合适的路线前往“' + q + '”';
  if (label === '高级筛选') top.expected_result = '展开路线筛选面板';
  if (label === '耗时最短') top.expected_result = '优先显示耗时较短的方案';
  return '比较前往“' + q + '”的出行方案';
}

export function alignPlaceGoal(raw, out) {
  const top = out.next_actions[0],
    task = out.current_task,
    intent = out.user_intents[0];
  // Keep the route conditional. The old recommendation to open details no longer describes the top action.
  if (
    ['recent_habit', 'verified_habit'].includes(out.basis.action) &&
    raw.next_actions[0]?.operation === 'open_place' &&
    top?.operation === 'view_routes' &&
    task?.task_type === 'place_lookup' &&
    task.object?.name &&
    task.object.id === top.object_id &&
    intent?.intent_type === 'other' &&
    intent.object_id === top.object_id &&
    top.intent_ids.includes(intent.id)
  ) {
    task.goal = '查找“' + task.object.name + '”的地点信息';
    if (out.scene) out.scene.micro_scene = task.goal;
    intent.goal = '了解“' + task.object.name + '”的位置';
  }
  return out;
}
