import { category } from '../behavior.mjs';
import { focus, inView } from './controls.mjs';

// Only an explicit exclusion in the active query blocks ranking. A title can contain a negation.
export function excludesSort(frame) {
  const query = frame?.action?.region;
  return (
    typeof query === 'string' &&
    /(?:不要|不想|不按|别按|排除)\s*(?:再|按|用|看|选|以|切换到|采用|\s){0,6}(?:最新发布|新发布|发布时间|时间排序|播放量最[高多]|播放最多|播放多|最多播放|弹幕多|排序)/.test(
      query
    ) &&
    Object.values(frame.current_view?.entities ?? {}).some(e => e.type === '搜索词' && e.name === query)
  );
}

export function videoSearch(ctx) {
  const { last, v, prefix, options } = ctx;
  const a = last.action;
  if (
    !v ||
    a?.type !== 'edit' ||
    a.app_id !== v.app_id ||
    a.window !== v.window ||
    !a.region?.trim?.() ||
    last.context.explicit_action ||
    prefix.some(f => f.context.foreground_app_id !== v.app_id)
  )
    return null;
  const controls = options.filter(c => c.target_id);
  if (controls.some(c => c.type !== 'tap' || !['search', 'suggestion'].includes(c.operation))) return null;
  const submits = controls.filter(c => c.operation === 'search' && focus(ctx, c)?.name === a.region);
  if (submits.length !== 1 || controls.filter(c => c.operation === 'search').length !== 1) return null;
  const submit = submits[0],
    query = focus(ctx, submit);
  if (!['视频关键词', '视频搜索词'].includes(query.type)) return null;
  const same = controls.filter(c => c.operation === 'suggestion' && focus(ctx, c)?.name === query.name);
  return {
    task: 'video_watch',
    stage: 'results',
    intent: 'watch_video',
    goal: '查找与输入关键词相关的视频',
    summary: '视频关键词已输入，预计提交搜索。',
    why: '用户正在按关键词查找可观看的视频。',
    entity: submit.entity_ref,
    start: last.seq,
    evidence: [last.seq],
    actions: [submit.key, ...(same.length === 1 ? [same[0].key] : [])]
  };
}

export function queryChoice(ctx, out) {
  const prev = ctx.prefix.at(-2),
    a = ctx.last.action,
    q = prev?.action?.region;
  if (
    out.current_task?.task_type !== 'video_watch' ||
    out.user_intents[0]?.intent_type !== 'watch_video' ||
    prev?.action?.type !== 'edit' ||
    typeof q !== 'string' ||
    a?.type !== 'tap' ||
    a.region !== q ||
    !prev.current_view ||
    prev.current_view.id !== a.view ||
    a.app_id !== ctx.v.app_id ||
    prev.action.app_id !== a.app_id ||
    prev.current_view.app_id !== a.app_id ||
    prev.current_view.window !== a.window ||
    a.window !== ctx.v.window ||
    prev.current_view.targets[a.target_id]?.operation !== 'search' ||
    /不要|不想|不按|别按|排除/.test(q)
  )
    return;
  const fresh = /本周|这周|今天|今日|近期发布|最新发布|刚发布|最新消息|最新进展/.test(q);
  const popular = /高播放量|播放量最[高多]|播放量过亿|播放最多/.test(q);
  if (fresh === popular) return;
  const labels = fresh ? ['新发布', '最新发布', '按时间排序'] : ['播放多', '最多播放', '播放量最高'];
  const choices = ctx.options.filter(
    c =>
      c.operation === 'filter' &&
      labels.includes(c.label) &&
      focus(ctx, c)?.name === q &&
      focus(ctx, c)?.type === '搜索词'
  );
  return choices.length === 1 ? choices[0] : null;
}

export function sortedChoice(ctx, ordered) {
  const { last, v } = ctx;
  const a = last.action,
    prev = ctx.prefix.at(-2)?.current_view;
  if (
    !v ||
    !prev ||
    a?.type !== 'tap' ||
    a.view !== prev.id ||
    a.window !== prev.window ||
    a.app_id !== prev.app_id ||
    v.app_id !== prev.app_id ||
    v.window !== prev.window ||
    v.page !== prev.page ||
    !Array.isArray(v.visible_order) ||
    ordered.length < 2 ||
    !ordered.every(c => c.operation === 'open_video')
  )
    return;
  const control = prev.targets[a.target_id];
  if (
    control?.operation !== 'filter' ||
    control.label !== a.label ||
    !['播放多', '新发布', '弹幕多', '最新发布', '最多播放'].includes(a.label)
  )
    return;
  const query = prev.entities[control.entity_ref]?.name;
  if (
    !query ||
    !Object.values(v.entities).some(e => e.type === '搜索词' && e.name === query) ||
    ordered.some(c => focus(ctx, c)?.name === query)
  )
    return;
  const first = ordered.find(c => c.target_id === v.visible_order[0]);
  if (first && first !== ordered[0] && typeof first.label === 'string' && !first.label.startsWith('其他公开视频'))
    return first;
}

export function alignVideo(ctx, out, ranking) {
  const intent = out.user_intents[0];
  if (
    out.current_task?.task_type !== 'video_watch' ||
    !intent ||
    !['verified_habit', 'recent_habit', 'query_preference', 'sorted_position'].includes(ranking)
  )
    return;
  const top = out.next_actions[0],
    selected = focus(ctx, inView(ctx, top));
  if (!selected || intent.object_id === top.object_id) return;
  out.current_task.object = { ...selected, id: top.object_id };
  out.current_task.goal = '筛选或查看视频搜索结果';
  intent.object_id = top.object_id;
  intent.goal = '查找要观看的视频';
  for (const action of out.next_actions) action.intent_ids = action === top ? [intent.id] : [];
}

// 只在同一窗口、同一检索对象、结果确实发生变化后，才把连续两次相同排序视为弱候选。
export function videoStage(ctx, out, raw, ranking, allowed) {
  const prev = ctx.prefix.at(-2)?.current_view,
    v = ctx.v,
    a = ctx.last.action;
  if (
    !allowed ||
    !prev ||
    a?.type !== 'tap' ||
    a.view !== prev.id ||
    a.window !== prev.window ||
    v.window !== a.window ||
    prev.app_id !== v.app_id ||
    v.app_id !== a.app_id ||
    out.current_task?.task_type !== 'video_watch' ||
    out.user_intents.length !== 1 ||
    out.user_intents[0].intent_type !== 'watch_video' ||
    !v.visible_order?.length
  )
    return;
  const key = prev.targets[a.target_id],
    q = prev.entities[key?.entity_ref]?.name;
  if (
    !key ||
    !q ||
    q !== a.region ||
    key.label !== a.label ||
    !Object.values(v.entities).some(e => e.type === '搜索词' && e.name === q)
  )
    return;
  const priorFilter = category(key) === 'filter' && prev.page === v.page && prev.visible_order?.length > 0;
  const labels = view => view.visible_order.slice(0, 3).map(k => view.targets[k]?.label);
  const top = out.next_actions[0];
  const repeated =
    priorFilter &&
    JSON.stringify(labels(prev)) !== JSON.stringify(labels(v)) &&
    ranking === 'model' &&
    top.operation === 'filter' &&
    v.targets[top.target_id]?.label === a.label;
  const alternative =
    key.operation === 'search' &&
    ['recent_habit', 'verified_habit', 'query_preference', 'family_rank'].includes(ranking) &&
    top.operation === 'filter';
  if (!repeated && !alternative) return;
  const hasTitle = c => typeof v.targets[c.target_id]?.label === 'string';
  const candidates = raw.next_actions.filter(
    c =>
      c.operation === 'open_video' &&
      v.visible_order.includes(c.target_id) &&
      !c.memory_refs.length &&
      !c.expected_result &&
      hasTitle(c) &&
      !v.targets[c.target_id].label.startsWith('其他公开视频')
  );
  if (!candidates.length) return;
  // 只在模型已召回的卡片里比较匹配程度和可见顺序，不从未知条目补造目标。
  const terms = [...new Set([...q.replace(/纪录片|视频|电影|合集|\s/g, '')])];
  const score = c => {
    const title = v.targets[c.target_id].label;
    const overlap = terms.filter(ch => title.includes(ch)).length / Math.max(1, terms.length);
    return overlap + 0.35 / (1 + v.visible_order.indexOf(c.target_id));
  };
  const best = candidates.sort((a, b) => score(b) - score(a))[0];
  const current = out.next_actions.find(c => c.target_id === best.target_id);
  if (repeated) {
    if (!current || top.memory_refs.length) return;
    out.next_actions = [current, ...out.next_actions.filter(c => c !== current && c !== top), top];
    return 'post_filter';
  }
  const slot = out.next_actions.findIndex(
    (c, i) =>
      i > 0 &&
      c.operation === 'open_video' &&
      hasTitle(c) &&
      !c.intent_ids.length &&
      !c.memory_refs.length &&
      !c.expected_result
  );
  if (!current && slot > 0 && score(best) > score(out.next_actions[slot])) {
    out.next_actions[slot] = {
      ...structuredClone(best),
      id: out.next_actions[slot].id,
      intent_ids: [],
      memory_refs: []
    };
    return 'media_alternative';
  }
}

export function videoGoal({ task, intent, src, ranking, ctx, selected, top, label, q }) {
  if (
    task.task_type !== 'video_watch' ||
    intent.intent_type !== 'watch_video' ||
    !(src.operation === 'search' || (ranking === 'post_filter' && src.operation === 'filter')) ||
    !Object.values(ctx.v.entities).some(e => e.type === '搜索词' && e.name === q)
  )
    return;
  const filter = top.operation === 'filter' && selected.type === '搜索词' && selected.name === q;
  const video = top.operation === 'open_video' && selected.type === '视频';
  if (!filter && !video) return;
  intent.goal = '观看与“' + q + '”相关的视频';
  if (filter && ['播放多', '新发布', '弹幕多', '最新发布', '最多播放'].includes(label)) {
    top.expected_result = '搜索结果按“' + label + '”重新排序';
  }
  return '在“' + q + '”的搜索结果中挑选视频';
}
