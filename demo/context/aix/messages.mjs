import { InferenceError } from '../../shared/inference-error.mjs';
import { userBudgetBytes } from '../budget.mjs';
import { aixPrompt } from '../prompt.mjs';
import { quote } from './text.mjs';
import { trace } from './trace.mjs';

const marker = '\n\n【上轮假设，未经核实，不可作证】\n';
const range = '\n\n【可引用的帧】\n';
const screenTitle = seq => '【当前屏 · 第 ' + seq + ' 帧】\n';
const bytes = text => Buffer.byteLength(text, 'utf8');

// Only a pure observation request can use the text-only contract. Preserve
// all native bindings, device context, memory and extension fields otherwise.
const supported = new Set([
  'observation_version', 'context', 'current_view', 'trajectory', 'local_activity',
  'memory', 'progress', 'candidates', 'previous_goal'
]);
function supportedInput({ prefix, requestInput, features }, payload) {
  if (features || requestInput || payload.observation_version !== 1 ||
      !Object.keys(payload).every(key => supported.has(key))) return false;
  if (Object.keys(payload.context).some(k => k !== 'foreground_app_id') ||
      payload.candidates.length || payload.memory.length ||
      payload.progress.active !== null || payload.progress.suspended.length) return false;
  return prefix.every(frame => frame.ui.app_id === null && !frame.system_actions.length &&
    (frame.current_view.page == null || typeof frame.current_view.page === 'string') &&
    !Object.keys(frame.current_view.targets ?? {}).length && !Object.keys(frame.current_view.entities ?? {}).length);
}

function requireInput(condition, message) {
  if (!condition) throw new TypeError(message);
}

function citationScope(activity, ids, omitted) {
  if (!activity) return '本地与补充依据均为空。';
  function refs(values) {
    requireInput(Array.isArray(values) && values.every(seq => ids.has(seq)), 'Reference outside native prefix');
    return values.filter(seq => !omitted.has(seq)).join('、') || '无';
  }
  return '本地 ' + refs(activity.evidence) + '。补充 ' + refs(activity.intent_sources) + '。';
}

// Old goals can only refer to the current local scope, never the whole history by default.
function priorHint(goal, activity, rows) {
  if (!activity?.evidence?.length || goal?.trust !== 'untrusted') return '';
  const { description, through_seq: end, evidence, earlier_activity, resumed } = goal;
  if (typeof description !== 'string' || !description.trim()) return '';
  if (![earlier_activity, resumed].every(v => v === undefined || typeof v === 'boolean')) return '';
  const ids = new Set([...activity.evidence, ...activity.intent_sources]);
  if (!ids.has(end) || end >= rows.at(-1).seq) return '';
  if (!Array.isArray(evidence) || !evidence.length || evidence.length > ids.size ||
      !evidence.every(n => ids.has(n) && n <= end) || new Set(evidence).size !== evidence.length) return '';
  if (rows.some(row => row.protected || (row.gap && row.seq > end))) return '';

  return marker + (earlier_activity ? '较早活动，' : '') + (resumed ? '恢复线索，' : '') +
    '截至第 ' + end + ' 帧，原引证为 ' + evidence.join('、') + '。\n' + quote(description);
}

function historyText(rows, active) {
  const lines = ['截至第 ' + rows.at(-1).seq + ' 帧，前台应用身份未确认。'];
  const split = active != null && active !== rows[0].seq;
  if (split) lines.push('', '【此前交互】');
  for (const row of rows) {
    if (split && row.seq === active) lines.push('', '【最近交互】');
    lines.push(row.line);
  }
  return lines.join('\n');
}

function render(rows, payload, omitted) {
  const last = rows.at(-1);
  const activity = payload.local_activity;
  const ids = new Set(rows.map(row => row.seq));
  const scope = citationScope(activity, ids, omitted);
  const body = historyText(rows, activity?.evidence?.[0]);
  const current = '\n\n' + screenTitle(last.seq) + last.current + range + scope;
  const available = userBudgetBytes - bytes(body) - bytes(current);
  if (available < 0) return null;

  // Optional parts are atomic. Keep the last readable screen ahead of the prior goal.
  let extra = '';
  if (last.priorDetail) {
    const { seq, detail } = last.priorDetail;
    requireInput(ids.has(seq) && seq < last.seq, 'Invalid last readable screen');
    extra = '\n\n【最近可读屏 · 第 ' + seq + ' 帧，非当前屏】\n' + detail;
  }
  const extraBytes = bytes(extra);
  if (extraBytes > available) return body + current;
  const hint = priorHint(payload.previous_goal, activity, rows);
  return body + extra + current + (bytes(hint) <= available - extraBytes ? hint : '');
}

// Only the native trajectory supplies facts. A detached request can further
// restrict visibility, but cannot undo an omission or shift it to another frame.
function hiddenViews(trajectory, payload) {
  const projected = payload.trajectory;
  if (projected?.length !== trajectory.length || payload.omitted_history_views != null)
    throw new InferenceError('malformed', '请求轨迹或裁剪信息与观测不匹配');
  const omitted = new Set();
  for (const [i, step] of trajectory.entries()) {
    const row = projected[i];
    if (row?.event?.seq !== step.event.seq)
      throw new InferenceError('malformed', '请求帧与观测事件不匹配');
    if (step.after?.omitted || row.after?.omitted) omitted.add(step.event.seq);
  }
  return omitted;
}

export function aixMessages(ctx, payload) {
  if (!ctx?.surfaces) return null;
  const { trajectory } = ctx.state;
  const omitted = hiddenViews(trajectory, payload);
  // A JSON projection would still carry the original nodes and references.
  if (!supportedInput(ctx, payload)) {
    if (omitted.size) throw new InferenceError('malformed', '无法安全投影已隐藏的页面');
    return null;
  }
  const rows = trace(ctx.surfaces, trajectory, omitted);
  const user = render(rows, payload, omitted);
  if (user === null) {
    if (omitted.size) throw new InferenceError('input_budget', '隐藏页面后正文仍超过输入预算');
    return null;
  }
  return { system: aixPrompt, user, ...(omitted.size && { omitted: [...omitted] }) };
}
