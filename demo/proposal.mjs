import { accountScope, packetScope } from './identity.mjs';
import { isCurrent, snapshot } from './snapshot.mjs';
import { publicContext, publicEntity } from './model-input.mjs';
import { vocabularyFor } from './vocabulary.mjs';
import { canResumeRequest, guardRequests, primaryIntent, resolveIntents, safeText } from './intents.mjs';
import { supplementRequest } from './requests.mjs';

const list = a => (Array.isArray(a) ? a : []);

// Invalid model fields are recoverable. Errors in our snapshot invariants are not.
export class InvalidProposal extends Error {}

// A custom adapter may return a snapshot. Verify its provenance before ranking.
function validSnapshotReply({ last, events }, packet) {
  if (!isCurrent(packet, last) || packet.as_of !== last.available_at) return false;
  const scope = packetScope(packet);
  if (scope && scope !== accountScope(last.session, last.context.user_ref)) return false;
  for (const field of ['suspended_tasks', 'user_intents', 'next_actions', 'next_tasks']) {
    if (!Array.isArray(packet[field]) || packet[field].some(row => !row || typeof row !== 'object')) return false;
  }
  const known = new Set(events.map(row => row.seq));
  const tracked = [packet.current_task, ...packet.suspended_tasks, ...packet.user_intents, ...packet.next_tasks];
  return (
    tracked.every(row => !row || (Array.isArray(row.evidence) && row.evidence.every(seq => known.has(seq)))) &&
    packet.user_intents.length <= 3 &&
    packet.next_actions.length <= 3 &&
    [...packet.user_intents, ...packet.next_tasks].every(row => Array.isArray(row.memory_refs)) &&
    packet.next_actions.every(row => Array.isArray(row.intent_ids) && Array.isArray(row.memory_refs))
  );
}

// V8 used a separate ID prefix for some entities. Migrate only an in-range
// ordinal on the same snapshot. A bound control must still match its object.
export function snapshotReply(ctx, packet) {
  if (!validSnapshotReply(ctx, packet)) return null;
  const draft = structuredClone(packet);
  const ids = new Set(Object.values(ctx.objects));
  const remap = id => (typeof id === 'string' ? id.replace(/^place_([1-9]\d*)$/, 'obj_$1') : id);
  const object = draft.current_task?.object;
  if (object != null) {
    if (typeof object !== 'object' || !ids.has(remap(object.id))) return null;
    object.id = remap(object.id);
  }
  const { user_intents, next_actions, next_tasks } = draft;
  for (const row of [...user_intents, ...next_actions, ...next_tasks]) {
    if (row.object_id == null) continue;
    row.object_id = remap(row.object_id);
    if (!ids.has(row.object_id)) return null;
  }
  for (const action of next_actions) {
    if (
      !ctx.options.some(
        c =>
          c.type === action.type &&
          c.target_id === action.target_id &&
          c.operation === action.operation &&
          c.object_id === action.object_id
      )
    )
      return null;
    if (
      user_intents.some(
        i =>
          i.action &&
          action.intent_ids.includes(i.id) &&
          i.object_id &&
          action.object_id &&
          i.object_id !== action.object_id
      )
    )
      return null;
  }
  if (ctx.requestInput || ctx.liveEvents.size !== ctx.events.length) {
    const facts = draft.current_task?.evidence.filter(n => ctx.liveEvents.has(n));
    draft.user_intents = guardRequests(ctx, user_intents, next_actions, facts);
    draft.next_tasks = draft.next_tasks.filter(t => {
      if (t.evidence.some(seq => !ctx.liveEvents.has(seq))) return false;
      if (t.intent_id && !draft.user_intents.some(i => i.id === t.intent_id)) return false;
      const step = next_actions.find(a => a.id === t.via_action_id);
      if (!step) return !t.via_action_id;
      if (t.transition !== 'resume') return true;
      const prior = draft.suspended_tasks.find(p => p.id === t.resume_task_id);
      return prior?.evidence.some(seq => canResumeRequest(ctx, step, draft.user_intents, seq));
    });
  }
  return draft;
}

export function draftAction(id, { type, target_id, operation, object_id }, memory_refs = []) {
  return { id, type, target_id, operation, object_id, intent_ids: [], memory_refs, expected_result: null };
}

// Keep the existing local V8 envelope for opted-in callers. A closed or
// ambiguous scope must not echo personal history, even in the full packet.
function snapshotFrame({ last, allowHistory }) {
  const { user_ref, personalization } = last.context;
  const context = publicContext(last.context, allowHistory);
  if (allowHistory) {
    if (user_ref != null) context.user_ref = user_ref;
    if (personalization !== undefined) context.personalization = personalization;
  } else if (user_ref != null) {
    context.account_scope = accountScope(last.session, user_ref);
  }
  return { ...last, context };
}

// Both the initial proposal and the re-ranked packet must pass the same reference checks.
export function packPrediction(ctx, memory, packet, conditional = []) {
  const { last, events, objects } = ctx;
  const version = { session: last.session, seq: last.seq, revision: last.revision };
  const task = packet.current_task;
  const current = task?.object ? { ...task, object: { ...publicEntity(task.object), id: task.object.id } } : task;
  const state = { ...version, current, suspended: packet.suspended_tasks, events, objects };
  const draft = {
    ...version,
    summary: packet.summary,
    scene: packet.scene,
    intents: packet.user_intents,
    actions: packet.next_actions,
    tasks: [...packet.next_tasks, ...conditional]
  };
  return snapshot(snapshotFrame(ctx), state, memory, draft);
}

function resolveEvidence({ liveEvents, memory }, p) {
  const facts = [...new Set(list(p.evidence).filter(n => liveEvents.has(n)))];
  const available = new Set(memory.records.filter(m => m.source !== 'ui_transition').map(m => m.id));
  const cited = [...new Set(list(p.memory).filter(k => available.has(k)))];
  const references = source => cited.filter(k => memory.records.some(m => m.id === k && m.source === source));
  return { facts, cited, references };
}

// Validate transitions against the selected step and the same open episode. A
// model cannot invent a suspended task, an application id, a branch body or a control.
function transition(ctx, p) {
  const next = p.next;
  if (!next) return p.branch && ctx.branches.find(b => b.key === p.branch && b.via === p.actions[0]);
  const { via, type, seq, transition, evidence } = next;
  if (!via || via !== p.actions[0] || !Array.isArray(evidence) || !evidence.length ||
      !evidence.every(n => ctx.liveEvents.has(n)) || !vocabularyFor(ctx.features, p).tasks.has(type) ||
      !evidence.some(n => ctx.state.active?.evidence.includes(n))) return null;
  if (transition === 'resume') {
    if (!ctx.state.progress.suspended.includes(seq) || !evidence.includes(seq)) return null;
  } else if (transition !== 'new' || seq != null || type === p.task) return null;
  return { via, type, transition, seq, key: 'next', evidence: [...new Set(evidence)] };
}

function resolveSelection(ctx, p) {
  const { options, objects } = ctx;
  const byKey = new Map(options.map(option => [option.key, option]));
  const chosen = [...new Set(p.actions)].slice(0, 3).map(k => byKey.get(k));
  if (!chosen.every(Boolean)) throw new InvalidProposal('模型选择了候选集合外的操作');
  const keys = Object.keys(objects);
  const target =
    keys.find(k => k === p.entity || objects[k] === p.entity) ??
    (p.intents ? null : chosen[0]?.entity_ref) ??
    (keys.length === 1 ? keys[0] : null);
  const object_id = Object.hasOwn(objects, target) ? objects[target] : null;
  // Only the first action can activate its own branch. Ignore model-supplied task bodies.
  const branch = transition(ctx, p);
  return { chosen, target, object_id, branch };
}

function trackTasks({ prefix, last, sources, v, state }, p, { branch, target, object_id }, facts, allowed) {
  const apps = new Map(prefix.filter(f => f.current_view).map(f => [f.current_view.app_id, f.current_view.app]));
  const source = branch?.transition === 'resume' ? branch : p.prior;
  const app_id = last.context.foreground_app_id;
  const suspended = [];
  const prior = prefix.find(f => f.seq === source?.seq && f.seq < last.seq && sources.has(f.seq) &&
    (branch?.transition === 'resume' || state.progress.suspended.includes(f.seq)));
  if (prior && allowed.tasks.has(source.type) && source.type !== 'other') {
    const id = prior.context.foreground_app_id;
    suspended.push({
      id: 't' + prior.seq,
      task_type: source.type,
      app_id: id,
      app: apps.get(id) ?? null,
      goal: allowed.labels[source.type],
      stage: prior.current_view?.page ?? null,
      evidence: [prior.seq],
      conversation_ref: prior.action?.conversation_ref ?? null
    });
  }
  const episode = state.active;
  const start = episode?.evidence.includes(p.start) ? p.start : episode?.start ?? last.seq;
  const active = prior?.seq === start ? last.seq : start;
  const activeFacts = facts.filter(n => n >= active && episode?.evidence.includes(n));
  const current = allowed.tasks.has(p.task)
    ? {
        id: 't' + active,
        task_type: p.task,
        app_id,
        app: apps.get(app_id) ?? null,
        goal: safeText(p.goal) || allowed.labels[p.task],
        object: object_id ? { ...v.entities[target], id: object_id } : null,
        stage: allowed.stages.has(p.stage) ? p.stage : null,
        status: 'active',
        source_task_id: suspended[0]?.id ?? null,
        evidence: activeFacts
      }
    : null;
  return { current, suspended };
}

function nextTasks({ branch, object_id }, { current, suspended }, { facts, references }, top, { tasks, labels }) {
  if (!tasks.has(branch?.type) || !['new', 'resume'].includes(branch.transition)) return [];
  const resume = branch.transition === 'resume';
  if (resume && suspended[0]?.task_type !== branch.type) return [];
  const targetApp = resume ? suspended[0].app_id : branch.app_id;
  const trusted = suspended.some(t => t.app_id === targetApp) || current?.app_id === targetApp;
  return [
    {
      id: branch.key,
      state: 'candidate',
      intent_id: top?.intent_ids.length === 1 ? top.intent_ids[0] : null,
      via_action_id: top?.id ?? null,
      transition: branch.transition,
      resume_task_id: resume ? suspended[0].id : null,
      task_type: branch.type,
      app_id: trusted ? targetApp : null,
      goal: safeText(branch.goal) || labels[branch.type],
      object_id: top?.object_id ?? object_id,
      evidence: branch.evidence ?? facts,
      memory_refs: references('personal_L2')
    }
  ];
}

export function assembleBase(ctx, p) {
  if (
    !p ||
    typeof p !== 'object' ||
    Array.isArray(p) ||
    !Array.isArray(p.actions) ||
    !Object.hasOwn(p, 'task') ||
    (Object.hasOwn(p, 'intents')
      ? !Array.isArray(p.intents) || p.intents.length > 3 || Object.hasOwn(p, 'intent')
      : !Object.hasOwn(p, 'intent'))
  )
    throw new InvalidProposal('模型返回的字段不完整');
  p = supplementRequest(ctx, p);
  const evidence = resolveEvidence(ctx, p);
  const selection = resolveSelection(ctx, p);
  const { facts, references } = evidence;
  const { chosen } = selection;
  const allowed = vocabularyFor(ctx.features, p);
  const actions = chosen.map((c, i) => draftAction('a' + (i + 1), c));
  const first = actions[0];
  const intentRows = resolveIntents(ctx, p, selection, evidence, allowed, actions);
  if (actions[0] !== first || (selection.branch?.transition === 'resume' &&
      !canResumeRequest(ctx, first, intentRows, selection.branch.seq))) selection.branch = null;
  else if (first) first.memory_refs = references('personal_L3');
  const tracked = trackTasks(ctx, p, selection, facts, allowed);
  return packPrediction(ctx, ctx.memory, {
    current_task: tracked.current,
    suspended_tasks: tracked.suspended,
    summary: safeText(p.summary),
    scene: {
      macro_scene: null,
      micro_scene: tracked.current?.goal ?? null,
      interaction: ctx.last.action?.type ?? null,
      unresolved: primaryIntent({ user_intents: intentRows }) ? [] : ['目标尚不明确']
    },
    user_intents: intentRows,
    next_actions: actions,
    next_tasks: nextTasks(selection, tracked, evidence, actions[0], allowed)
  });
}
