import { isCurrent } from './chain.mjs';

// 每行对应独立标注的一次机会。input 是下一次动作前仍有效的最后一版观测。
// 记录到达与准备完成时刻时，使用同一手机的单调时钟。只统计获准主动评测的片段。
function matches(action, truth, input) {
  if (action.type !== truth.type) return false;
  if (input.system_actions.includes(truth.type)) return action.target_id === null;
  const view = input.current_view;
  return !!view && truth.app_id === view.app_id && truth.window === view.window &&
    truth.view === view.id && action.target_id === truth.target_id &&
    action.object_id === truth.object_id;
}

export function evaluateActions(rows, k = 1) {
  if (!Number.isInteger(k) || k < 1) throw new Error('K 必须为正整数');
  const seen = new Set();
  const totals = { opportunities: 0, unlabelled: 0, exact: 0, onTime: 0, ready: 0 };
  for (const row of rows) {
    const { input, packet, actual, targetMs, arrivalMs, deadlineMs, readyMs } = row;
    const key = JSON.stringify([input.session, row.opportunity]);
    if (row.opportunity == null || seen.has(key)) throw new Error('缺失或重复的评测机会');
    seen.add(key);
    const system = actual && input.system_actions.includes(actual.type);
    if (!actual?.type || !Number.isFinite(targetMs) || (!system && (!actual.target_id ||
        !actual.app_id || !actual.view || !actual.window || !actual.object_id))) {
      totals.unlabelled++;
      continue;
    }
    totals.opportunities++;
    if (!packet || !isCurrent(packet, input) || packet.prediction_status !== 'ranked') continue;
    if (!packet.next_actions.slice(0, k).some(a => matches(a, actual, input))) continue;
    totals.exact++;
    if (!Number.isFinite(arrivalMs) || !Number.isFinite(deadlineMs) ||
        arrivalMs >= targetMs || arrivalMs >= deadlineMs) continue;
    totals.onTime++;
    if (Number.isFinite(readyMs) && arrivalMs <= readyMs && readyMs < targetMs) totals.ready++;
  }
  return { ...totals, onTimeRate: totals.opportunities ? totals.onTime / totals.opportunities : null };
}
