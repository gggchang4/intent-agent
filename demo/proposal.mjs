import { expanded } from './semantic-options.mjs';
import { accountScope, packetScope } from './identity.mjs';
import { isCurrent, snapshot } from './snapshot.mjs';
import { publicContext, publicEntity } from './model-input.mjs';
import { intents, labels, stages, success, tasks } from './vocabulary.mjs';

const safeText = s => (typeof s === 'string' ? s.trim().slice(0, 180) : '');
const list = a => (Array.isArray(a) ? a : []);

// Invalid model fields are recoverable. Errors in our snapshot invariants are not.
export class InvalidProposal extends Error {}

// V1 and offline replay adapters can return an assembled packet. Check its
// provenance before using it as a draft. The V1 relay strips user identity.
export function validSnapshotReply({ last, events }, packet) {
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
    packet.next_actions.every(row => Array.isArray(row.intent_ids) && Array.isArray(row.memory_refs))
  );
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
  const result = snapshot(snapshotFrame(ctx), state, memory, draft);
  result.user_intents.forEach((row, i) => (row.intent_type = packet.user_intents[i].intent_type));
  return result;
}

function resolveEvidence({ events, memory }, p) {
  const known = new Set(events.map(e => e.seq));
  const facts = [...new Set(list(p.evidence).filter(n => known.has(n)))];
  const available = new Set(memory.records.filter(m => m.source !== 'ui_transition').map(m => m.id));
  const cited = [...new Set(list(p.memory).filter(k => available.has(k)))];
  const references = source => cited.filter(k => memory.records.some(m => m.id === k && m.source === source));
  return { facts, cited, references };
}

function resolveSelection({ options, objects, payload }, p) {
  const byKey = new Map(options.map(option => [option.key, option]));
  const chosen = [...new Set(p.actions)].slice(0, 3).map(k => byKey.get(k));
  if (!chosen.every(Boolean)) throw new InvalidProposal('模型选择了候选集合外的操作');
  const keys = Object.keys(objects);
  const target =
    keys.find(k => k === p.entity || objects[k] === p.entity) ??
    chosen[0]?.entity_ref ??
    (keys.length === 1 ? keys[0] : null);
  const object_id = Object.hasOwn(objects, target) ? objects[target] : null;
  // Only the first action can activate its own branch. Ignore model-supplied task bodies.
  const branch = payload.branches.find(b => b.key === p.branch && b.via === p.actions[0]);
  return { chosen, target, object_id, branch };
}

function trackTasks({ prefix, last, sources, v, features }, p, { branch, target, object_id }, facts) {
  const allowed = features?.vocabulary ? expanded : { tasks, stages, labels };
  const apps = new Map(prefix.filter(f => f.current_view).map(f => [f.current_view.app_id, f.current_view.app]));
  const source = branch?.transition === 'resume' ? branch : p.prior;
  const app_id = last.context.foreground_app_id;
  const suspended = [];
  const prior = prefix.find(f => f.seq === source?.seq && f.seq < last.seq && sources.has(f.seq));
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
  const after = prior?.seq ?? -1;
  const active =
    prefix.find(f => f.seq === p.start && f.seq > after) ??
    prefix.find(f => f.context.foreground_app_id === app_id && f.seq > after) ??
    last;
  const activeFacts = facts.filter(n => n >= active.seq);
  const current = allowed.tasks.has(p.task)
    ? {
        id: 't' + active.seq,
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

function nextTasks({ branch, object_id }, { current, suspended }, { facts, references }, top) {
  if (!tasks.has(branch?.type) || !['new', 'resume'].includes(branch.transition)) return [];
  const resume = branch.transition === 'resume';
  if (resume && suspended[0]?.task_type !== branch.type) return [];
  const targetApp = resume ? suspended[0].app_id : branch.app_id;
  const trusted = suspended.some(t => t.app_id === targetApp) || current?.app_id === targetApp;
  return [
    {
      id: branch.key,
      state: 'candidate',
      intent_id: top?.intent_ids[0] ?? null,
      via_action_id: top?.id ?? null,
      transition: branch.transition,
      resume_task_id: resume ? suspended[0].id : null,
      task_type: branch.type,
      app_id: trusted ? targetApp : null,
      goal: safeText(branch.goal) || labels[branch.type],
      object_id: top?.object_id ?? object_id,
      evidence: facts,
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
    !Object.hasOwn(p, 'intent')
  )
    throw new InvalidProposal('模型返回的字段不完整');
  const evidence = resolveEvidence(ctx, p);
  const selection = resolveSelection(ctx, p);
  const { facts, cited, references } = evidence;
  const { chosen, object_id } = selection;
  const tracked = trackTasks(ctx, p, selection, facts);
  const allowed = ctx.features?.vocabulary ? expanded : { intents, labels };
  const intent = allowed.intents.has(p.intent) ? p.intent : null;
  const intentRows = !intent
    ? []
    : [
        {
          id: 'i1',
          goal: safeText(p.why) || allowed.labels[intent],
          object_id,
          evidence: facts,
          memory_refs: cited,
          unconfirmed: '用户尚未确认最终目的',
          success_event: success[intent] ?? null,
          intent_type: intent
        }
      ];
  const actions = chosen.map((c, i) => draftAction('a' + (i + 1), c, i ? [] : references('personal_L3')));
  if (intent && actions.length) actions[0].intent_ids.push('i1');
  return packPrediction(ctx, ctx.memory, {
    current_task: tracked.current,
    suspended_tasks: tracked.suspended,
    summary: safeText(p.summary),
    scene: {
      macro_scene: null,
      micro_scene: tracked.current?.goal ?? null,
      interaction: ctx.last.action?.type ?? null,
      unresolved: intent ? [] : ['目标尚不明确']
    },
    user_intents: intentRows,
    next_actions: actions,
    next_tasks: nextTasks(selection, tracked, evidence, actions[0])
  });
}
