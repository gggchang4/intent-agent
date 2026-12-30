import { currentSession } from './visits.mjs';

export function requireValue(condition, reason) {
  if (!condition) throw new Error(reason);
}
export const record = value => value && typeof value === 'object' && !Array.isArray(value);
const scalarFields = (row, fields) =>
  fields.every(field => row?.[field] == null || ['string', 'number', 'boolean'].includes(typeof row[field]));

export const eventTime = value => (typeof value === 'string' && value.trim() ? Date.parse(value) : NaN);

export function isNewer(input, previous) {
  return (
    !previous ||
    (input.session === previous.session &&
      (input.seq > previous.seq || (input.seq === previous.seq && input.revision > previous.revision)))
  );
}

// 同一版本重传不应推迟观测时刻。
function preferred(frame, prior) {
  return (
    isNewer(frame, prior) ||
    (frame.seq === prior.seq &&
      frame.revision === prior.revision &&
      eventTime(frame.available_at) < eventTime(prior.available_at))
  );
}

// asOf 只限制可选的触发帧。快照的实际截点仍是触发帧自己的 available_at。
export function availablePrefix(frames, asOf) {
  if (!Array.isArray(frames) || !frames.length) return null;
  const limit = asOf === undefined ? Infinity : eventTime(asOf);
  let trigger;
  for (const frame of frames) {
    const at = eventTime(frame?.available_at);
    if (
      !Number.isInteger(frame?.seq) ||
      !Number.isInteger(frame.revision) ||
      frame.revision < 0 ||
      frame.session !== frames[0].session ||
      !(eventTime(frame.event_at) <= at)
    )
      return null;
    if (at <= limit && preferred(frame, trigger)) trigger = frame;
  }
  if (!trigger) return null;
  // 先排除晚到的历史修订，再选版本，保留当时已经可用的旧版。
  const cutoff = eventTime(trigger.available_at);
  const latest = new Map();
  for (const frame of frames) {
    if (eventTime(frame.available_at) > cutoff) continue;
    if (preferred(frame, latest.get(frame.seq))) latest.set(frame.seq, frame);
  }
  return [...latest.values()].sort((a, b) => a.seq - b.seq);
}

export function normalize(frames, asOf) {
  requireValue(Array.isArray(frames) && frames.length > 0 && frames.length <= 32, '轨迹需包含 1 到 32 帧');
  const prefix = availablePrefix(frames, asOf);
  requireValue(prefix, '检查会话、事件版本、时间和预测截点');
  for (const f of prefix) {
    requireValue(
      f.schema_version === 1 &&
        typeof f.session === 'string' &&
        f.session.trim() &&
        record(f.context) &&
        Array.isArray(f.system_actions) &&
        f.system_actions.every(a => typeof a === 'string') &&
        ((f.kind === 'user_action' && record(f.action)) || (f.kind === 'state_change' && f.action === null)),
      '检查会话、事件版本、时间和动作格式'
    );
    const { user_ref, personalization } = f.context;
    requireValue(
      (user_ref == null || (typeof user_ref === 'string' && user_ref.trim())) &&
        (personalization === undefined || typeof personalization === 'boolean'),
      '用户标识或个性化开关无效'
    );
    const v = f.current_view;
    // Candidate labels and action references are copied into typed model fields.
    // Reject nested extensions here instead of stringifying arbitrary objects.
    requireValue(
      scalarFields(f.context, ['foreground_app_id', 'task_ref']) &&
        scalarFields(f.action, [
          'app_id',
          'type',
          'label',
          'region',
          'conversation_ref',
          'name_ref',
          'task_ref',
          'media_ref',
          'order_ref',
          'object_ref',
          'target_id',
          'view',
          'window'
        ]) &&
        scalarFields(v, ['app', 'app_id', 'page', 'window', 'id', 'app_build']),
      '页面、操作或前台字段格式无效'
    );
    requireValue(
      !v ||
        (record(v.targets) &&
          record(v.entities) &&
          v.window &&
          v.id &&
          Object.values(v.entities).every(record) &&
          Object.values(v.targets).every(
            t =>
              record(t) &&
              scalarFields(t, ['label', 'operation', 'entity_ref', 'behavior', 'recipient_type']) &&
              Array.isArray(t.actions) &&
              t.actions.every(x => typeof x === 'string')
          )),
      '控件树缺少版本、实体或动作能力'
    );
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
  isolated[isolated.length - 1] = { ...last, context: { ...last.context, personalization: false } };
  return isolated;
}
