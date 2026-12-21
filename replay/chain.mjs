// Historical replay consumers keep the same imports. The runtime no longer
// imports replay or the scoring helpers below.
export * from '../demo/snapshot.mjs';
export {placeEvent, lookupPlaceMemory} from '../demo/scenes/places.mjs';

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
    if (typeof row[field] !== 'boolean' || !row.session || row.opportunity == null) throw Error('无效的标注或机会');
    const key = JSON.stringify([row.session, row.opportunity]);
    if (seen.has(key) && seen.get(key) !== row[field]) throw new Error('同一机会的标注冲突');
    seen.set(key, row[field]);
  }
  return { matches: [...seen.values()].filter(Boolean).length, opportunities: seen.size };
}
