import { candidates, isNewer } from './snapshot.mjs';
import { observedEntity, requestInput, bindRequestEvidence, readDirectives } from './requests.mjs';
import { legacyBranches, matchesContext } from './legacy.mjs';
import { currentSession, isApp } from './app-visits.mjs';
import { linkedRequest, objectLink, sessionState, taskContext } from './task-context.mjs';
import { publicContext, publicMemory, displayName } from './model-input.mjs';
import { interactionContext, readSurfaces } from './interaction-context.mjs';
import { versionOf } from './session.mjs';

function requireValue(condition, reason) {
  if (!condition) throw new Error(reason);
}
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const scalarFields = (row, fields) =>
  fields.every(field => row?.[field] == null || ['string', 'number', 'boolean'].includes(typeof row[field]));

export const eventTime = value => (typeof value === 'string' && value.trim() ? Date.parse(value) : NaN);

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

// Keep existing keys for unambiguous controls. A control named "back" must
// never shadow a system action, even when "tap@back" is also a real target.
function actionOptions(frame, view, objects) {
  const system = new Set(frame.system_actions);
  const reserved = new Set([...system, ...Object.keys(view?.targets ?? {})]);
  return candidates(frame, objects).map(candidate => {
    const { type, target_id } = candidate;
    if (target_id === null) return { key: type, ...candidate, entity_ref: null };
    const target = view.targets[target_id];
    let key = target_id;
    if (target.actions.length > 1 || system.has(key)) {
      const base = type + '@' + target_id;
      key = base;
      for (let n = 2; reserved.has(key); n++) key = base + '#' + n;
      reserved.add(key);
    }
    return { key, ...candidate, entity_ref: target.entity_ref };
  });
}

const matchesForeground = f => f.current_view?.app_id === f.context.foreground_app_id;

function contextMemory(ctx, link) {
  const { last, v } = ctx;
  const summaries = ctx.history.filter(row => row.source !== 'verified_habit').map(publicMemory);
  requireValue(summaries.length <= 24, '页面与任务记忆最多 24 条');
  const records = summaries
    .filter(row => {
      if (row.source !== 'ui_transition') return matchesContext(row, ctx, link);
      return (
        v &&
        row.app_id === v.app_id &&
        row.app_build === v.app_build &&
        row.page === v.page &&
        ctx.options.some(c => c.type === 'tap' && c.operation === row.operation)
      );
    })
    .map(({ scope, ...row }) => row);
  return {
    session: last.session,
    seq: last.seq,
    revision: last.revision,
    records
  };
}

function scopedHistory(history, owner, allowed) {
  return history.filter(row => {
    if (row.source === 'verified_habit') return allowed; // Locally matched by hashed owner in habits.
    if (row.user_ref != null && row.user_ref !== owner) return false;
    if (row.source === 'ui_transition') return allowed || row.user_ref == null;
    // Anonymous L2/L3 fixtures are valid only in anonymous sessions.
    return (
      allowed && (row.user_ref ?? null) === owner && (row.source === 'personal_L2' || row.source === 'personal_L3')
    );
  });
}

export function prepareInput(frames, history = [], asOf, { prefixOnly = false, requestEvidence, retainSurfaces = false } = {}) {
  requireValue(Array.isArray(history) && history.length <= 512 && history.every(record), '记忆必须是记录数组');
  const prefix = normalize(frames, asOf);
  const surfaces = readSurfaces(prefix);
  const last = prefix.at(-1);
  const allowHistory = !prefixOnly && prefix.every(f => f.context.personalization !== false);
  history = scopedHistory(history, last.context.user_ref ?? null, allowHistory);
  const v = matchesForeground(last) ? last.current_view : null;
  const objects = Object.fromEntries(Object.keys(v?.entities ?? {}).map((key, i) => [key, 'obj_' + (i + 1)]));
  const entityRef = observedEntity(last, v);
  const state = sessionState(prefix, objects, entityRef);
  const interaction = surfaces && interactionContext(surfaces, state);
  const { trajectory, sources, liveEvents } = state;
  const events = trajectory.map(step => step.event);
  const options = actionOptions(last, v, objects);
  let branches;
  const ctx = {
    structured: !!surfaces,
    ...(retainSurfaces && surfaces && { surfaces }),
    get branches() {
      return branches ??= legacyBranches(options, trajectory, last.context.foreground_app_id)
        .filter(b => b.transition !== 'resume' || sources.has(b.seq));
    },
    prefix,
    last,
    v,
    objects,
    entityRef,
    events,
    liveEvents,
    state,
    options,
    history,
    allowHistory,
    sources,
    taskContext: taskContext(prefix)
  };
  const link = objectLink(ctx);
  ctx.requestInput = requestInput(ctx);
  ctx.directives = null;
  if (ctx.requestInput && requestEvidence && requestEvidence.scope === bindRequestEvidence(ctx).scope)
    ctx.directives = readDirectives(ctx, requestEvidence.directives);
  ctx.providedEvidence = ctx.directives !== null;
  ctx.memory = contextMemory(ctx, link);
  const context = publicContext(last.context, allowHistory);
  // A matched foreground view may supply a name when the catalog has none.
  const title = isApp(v?.app_id) && displayName(v.app);
  if (title && title !== v.app_id && !Object.hasOwn(context.apps ?? {}, v.app_id))
    context.apps = { ...context.apps, [v.app_id]: title };
  ctx.payload = {
    trajectory,
    context,
    current_view: state.current,
    ...interaction,
    progress: state.progress,
    candidates: options,
    get branches() {
      return ctx.branches.map(({ key, via, transition, seq }) => ({ key, via, transition, ...(seq != null && { seq }) }));
    },
    memory: ctx.memory.records
  };
  ctx.request = linkedRequest(ctx);
  if (surfaces) ctx.version = versionOf(ctx);
  return ctx;
}
