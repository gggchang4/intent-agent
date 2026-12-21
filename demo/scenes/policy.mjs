// Scene-specific precedence is explicit here. Generic ranking owns memory,
// candidate validation and promotion, and never has to pick an application.
import { behaviorLabels, category } from '../behavior.mjs';
import { focus, inView, phase, phases } from './controls.mjs';
import { afterReturn, linkRoutes, routeEntry, routeGoal } from './navigation.mjs';
import { queryChoice, sortedChoice, videoGoal, videoSearch, videoStage } from './video.mjs';

// 只在已输入非空查询、仅剩一个提交入口和同类检索建议时走本地路径。
export function localProposal(ctx) {
  const { v, last, options, prefix } = ctx;
  if (
    !prefix.some(f => f.action) &&
    !v?.page &&
    !Object.keys(v?.entities ?? {}).length &&
    !options.some(c => c.target_id) &&
    Array.isArray(last.context.ongoing) &&
    !last.context.ongoing.length
  )
    return { task: null, intent: null, actions: [], summary: '只有系统刷新，缺少可判断的交互。' };
  return videoSearch(ctx);
}

export function supportsFilters(intent) {
  return ['watch_video', 'check_route'].includes(intent);
}

export function compatibleHabit(out, option) {
  if (
    !option ||
    !['filter', 'route_option', 'tab', 'search', 'nearby_search', 'view_routes'].includes(option.operation)
  )
    return false;
  // 涉及独立任务时，保留现场的明确目标。个人习惯只参与动作排序。
  const intent = out.user_intents[0]?.intent_type;
  if (![undefined, 'other', 'watch_video', 'check_route'].includes(intent)) return false;
  if (intent === 'watch_video' && !['filter', 'search'].includes(option.operation)) return false;
  if (intent === 'check_route' && !['filter', 'route_option', 'view_routes'].includes(option.operation))
    return false;
  if (
    !['filter', 'tab'].includes(option.operation) &&
    out.current_task?.object?.id &&
    out.current_task.object.id !== option.object_id
  )
    return false;
  return true;
}

export function queryPreference(ctx, out, ranking) {
  const option = ranking && queryChoice(ctx, out);
  if (option) return { option, reason: 'query_preference', ranking };
}

// Apply only when no stronger history or explicit request exists.
export function contextualChoice(ctx, out, ordered) {
  const intent = out.user_intents[0]?.intent_type;
  if (!intent || intent === 'other') {
    const option = afterReturn(ctx, ordered);
    if (option) return { option, kind: 'return', reason: 'avoid_reopen' };
  }
  if (out.current_task?.task_type === 'video_watch' && intent === 'watch_video') {
    const option = sortedChoice(ctx, ordered);
    if (option) return { option, kind: 'sort', reason: 'sorted_position' };
  }
}

export function sceneBehavior(ctx, out, raw, history, ranking, allowed) {
  const prediction = routeEntry(ctx, out, history, ranking, allowed);
  if (prediction) return { prediction };
  const changed = videoStage(ctx, out, raw, ranking, allowed);
  if (changed === 'post_filter')
    return {
      prediction: {
        category,
        action: changed,
        behavior: {
          type: 'open_media',
          basis: changed,
          label: behaviorLabels.open_media,
          specificity: 'family_first'
        }
      }
    };
  return { alternative: changed };
}

export function filterConsensus(intent, fallback, scores, actions) {
  return (
    fallback === 'open_media' &&
    intent === 'watch_video' &&
    scores.get('filter') > 1.1 &&
    actions.slice(1).every(a => !a.memory_refs.length)
  );
}

// 当前目标与第一步操作分开描述。重排后重新绑定，不沿用模型原首选的动作描述。
function alignGoal(ctx, out, ranking) {
  const task = out.current_task,
    top = out.next_actions[0],
    intent = out.user_intents[0];
  if (
    !top ||
    !task ||
    out.user_intents.length !== 1 ||
    out.next_tasks.length ||
    task.app_id !== ctx.v.app_id ||
    top.type !== 'tap'
  )
    return;
  const prior = ctx.prefix.at(-2)?.current_view,
    a = ctx.last.action;
  if (
    !prior ||
    a?.type !== 'tap' ||
    prior.id !== a.view ||
    a.window !== prior.window ||
    a.window !== ctx.v.window ||
    a.app_id !== prior.app_id ||
    a.app_id !== ctx.v.app_id
  )
    return;
  const src = prior.targets[a.target_id],
    q = prior.entities[src?.entity_ref]?.name;
  const control = inView(ctx, top),
    selected = focus(ctx, control);
  if (!q || q !== a.region || !selected?.name || !control?.label || !top.object_id) return;
  const label = control.label;
  const scene = { task, intent, src, ranking, ctx, selected, top, label, q };
  const goal = videoGoal(scene) ?? routeGoal(scene);
  if (!goal) return;
  task.goal = goal;
  task.object = { name: selected.name, type: selected.type, id: top.object_id };
  intent.object_id = top.object_id;
  for (const x of out.next_actions) x.intent_ids = x === top ? [intent.id] : [];
  if (out.scene) out.scene.micro_scene = goal;
  out.summary = goal + '，预计点击“' + label + '”。';
}

export function bindScene(ctx, out, ranking, align) {
  if (align) alignGoal(ctx, out, ranking);
  const links = linkRoutes(ctx, out, ranking);
  const key = phase(ctx);
  return { ...links, phase: key ? { type: key, label: phases[key] } : null };
}

export { alignVideo as alignSelection } from './video.mjs';
