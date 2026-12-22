import { requestedVerb } from './capabilities.mjs';
import { intentObject, intentVerb, objectTypes, projectIntent, success, targets, verbs } from './vocabulary.mjs';

export const safeText = s => (typeof s === 'string' ? s.trim().slice(0, 180) : '');
const level = row => (row.support === 'supported' ? 2 : row.support === 'inferred' ? 1 : 0);

// Equal evidence cannot distinguish competing ends. Order remains useful for display.
export function primaryIntent(packet) {
  const rows = packet.user_intents ?? [];
  if (rows.length < 2) return rows[0] ?? null;
  const highest = Math.max(...rows.map(level));
  const best = rows.filter(row => level(row) === highest);
  return best.length === 1 ? best[0] : null;
}

// An old label may be unavailable even for a fully specified new combination.
export function semanticKey(row) {
  const parts = components(row);
  if (!parts) return row?.intent_type;
  if (parts.action === 'other' || parts.object_type === 'other') return 'other';
  return [parts.action, parts.object_type, parts.target];
}

// Also used at the Agent 2 boundary. Never pass arbitrary model text as a code.
export function components(row) {
  if (!verbs.has(row?.action) || !objectTypes.has(row.object_type) || (row.target != null && !targets.has(row.target)))
    return null;
  return { action: row.action, object_type: row.object_type, target: row.target ?? null };
}

function intentRow(id, type, object_id, evidence, memory_refs, why, allowed) {
  return {
    id,
    intent_type: type,
    object_id,
    evidence,
    memory_refs,
    goal: safeText(why) || allowed.labels[type] || null,
    unconfirmed: '用户尚未确认最终目的',
    success_event: success[type] ?? null
  };
}

// Event order resolves revisions of the same instruction. A broader recipient
// label cannot prove a different destination. Require its own affirmative evidence.
function directiveFor(ctx, verb, object, target = null, linked = null) {
  const relevant = ctx.directives?.filter(d => d.action === verb && (!object || d.object === object));
  if (!relevant?.length) return null;
  const matches = d => d.target === target || (target === 'source' && d.recipient_seq != null);
  const last = relevant.findLast(d => d.object === object && matches(d));
  const positive = last?.state === 'affirm' && verb !== 'other' ? last : null;
  const blocked = relevant.some(d => {
    if (d.state !== 'deny' && d.state !== 'withdraw') return false;
    if (positive && d.seq < positive.seq) return false;
    if (!d.target || matches(d)) return true;
    // A step can serve a different goal. Only explicit, distinct recipients
    // separate their scopes when the operation and the goal differ.
    if (positive) return d.recipient_seq != null && d.recipient_seq === positive.recipient_seq;
    return !linked?.target || !((d.reference === 'distinct' && linked.recipient_seq != null) ||
      (linked.reference === 'distinct' && d.recipient_seq != null));
  });
  if (blocked) return false;
  return positive ?? null;
}

// Distinguish a known, closed source from a malformed reference.
const expired = (ctx, row) => Array.isArray(row?.evidence) &&
  row.evidence.some(n => !ctx.liveEvents.has(n) && ctx.events.some(e => e.seq === n));
const affected = (ctx, object, evidence = []) => ctx.requestInput?.events.some(e =>
  !object || evidence.includes(e.seq) || e.objects.some(key => ctx.objects[key] === object));
const stepVerb = (ctx, step) => {
  const choice = ctx.options.find(c => c.type === step.type && c.target_id === step.target_id);
  return choice && requestedVerb(choice);
};
function recipient(ctx, row, object, action = row?.action) {
  if (!row?.target) return null;
  const fact = directiveFor(ctx, action, object, row.target);
  return fact && row.evidence.includes(fact.seq) ? fact : null;
}

// A destination category cannot identify a particular previous conversation.
export function canResumeRequest(ctx, step, rows, seq) {
  const object = step.object_id;
  const verb = stepVerb(ctx, step);
  if (!affected(ctx, object) || !verb) return true;
  return rows.some(row => {
    if (!step.intent_ids.includes(row.id)) return false;
    // Destination evidence for the step cannot certify a different end goal.
    const fact = recipient(ctx, row, object) ?? recipient(ctx, row, object, verb);
    return fact?.recipient_seq === seq;
  });
}

// The predictor cannot certify its own goal. Only an already executed, matching
// operation can ground an implicit goal. A visible operation is not a receipt.
export function observedGoal(ctx, row) {
  const verb = row.action ?? intentVerb(row.intent_type);
  const type = row.object_type ?? intentObject(row.intent_type);
  if (!verb || verb === 'other' || !type || !ctx.state.active || !Array.isArray(row.evidence)) return false;
  const key = Object.keys(ctx.objects).find(k => ctx.objects[k] === row.object_id);
  const ref = ctx.state.current?.entities[key]?.ref;
  return row.evidence.some(seq => {
    const fact = ctx.state.facts.get(seq);
    const hit = fact?.hit;
    return ctx.liveEvents.has(seq) && fact?.event.thread === ctx.state.progress.active &&
      hit?.control.operation === verb && hit.entity?.type === type && fact.event.kind === 'tap' &&
      (hit.control.recipient_type ?? null) === (row.target ?? null) &&
      (!row.object_id || (!!ref && fact.event.acted === ref));
  });
}

function grade(ctx, row, object, fact) {
  if (row.support !== 'supported') return row.support;
  if (fact && row.evidence.includes(fact.seq) && row.object_type === fact.object_type) return 'supported';
  if (affected(ctx, object, row.evidence)) return 'inferred';
  return observedGoal(ctx, { ...row, object_id: object }) ? 'supported' : 'inferred';
}

export function guardRequests(ctx, rows, actions, facts = [], staleSteps) {
  const removed = new Set();
  const kept = rows.filter(row => {
    const object = row.object_id ?? actions.find(a => a.intent_ids.includes(row.id))?.object_id;
    const verb = row.action ?? intentVerb(row.intent_type);
    const fact = directiveFor(ctx, verb, object, row.target);
    if (fact === false || expired(ctx, row)) {
      removed.add(row.id);
      return false;
    }
    if (row.support) row.support = grade(ctx, row, object, fact);
    return true;
  });
  for (let i = actions.length - 1; i >= 0; i--) {
    const step = actions[i];
    const verb = stepVerb(ctx, step);
    const allowed = row => directiveFor(ctx, verb, step.object_id, row?.target, recipient(ctx, row, step.object_id)) !== false;
    const ids = step.intent_ids.filter(id => !removed.has(id) && allowed(kept.find(g => g.id === id)));
    // An uncertain reading can corroborate a predicted step, never establish
    // a goal or resume a conversation. Explicit denials still take precedence.
    const ungrounded = verb && step.object_id && !facts.length && affected(ctx, step.object_id) &&
      !ctx.directives?.some(d => d.action === verb && d.object === step.object_id);
    if (!ids.length && (step.intent_ids.length || staleSteps?.has(step) || !allowed(null) || ungrounded)) actions.splice(i, 1);
    else step.intent_ids = ids;
  }
  return kept.sort((a, b) => level(b) - level(a));
}

// Actions refer to current candidate keys. An intent may have no immediate action,
// and the same action can advance several different goals.
export function resolveIntents(ctx, proposal, selection, evidence, allowed, actions) {
  const { chosen, object_id } = selection;
  if (!Array.isArray(proposal.intents)) {
    const type = proposal.intent;
    const rows = allowed.intents.has(type)
      ? [intentRow('i1', type, object_id, evidence.facts, evidence.cited, proposal.why, allowed)] : [];
    if (rows.length && expired(ctx, proposal)) {
      actions.shift();
      return [];
    }
    if (rows.length && actions.length) actions[0].intent_ids.push('i1');
    return guardRequests(ctx, rows, actions, evidence.facts);
  }

  const byKey = new Map(chosen.map((c, i) => [c.key, actions[i]]));
  const unique = new Map();
  const staleSteps = new Set();
  for (const candidate of proposal.intents) {
    const parts = components(candidate);
    if (expired(ctx, candidate) && Array.isArray(candidate.actions))
      for (const key of candidate.actions) staleSteps.add(byKey.get(key));
    if (
      !parts ||
      !level(candidate) ||
      !Array.isArray(candidate.evidence) ||
      !candidate.evidence.length ||
      !candidate.evidence.every(n => ctx.liveEvents.has(n))
    )
      continue;
    const { entity, actions: keys = [] } = candidate;
    if (entity != null && (typeof entity !== 'string' || !Object.hasOwn(ctx.objects, entity))) continue;
    const object = entity == null ? null : ctx.objects[entity];
    if (parts.target === 'source' && !candidate.evidence.some(n => n < ctx.last.seq && ctx.sources.has(n))) continue;
    if (!Array.isArray(keys) || keys.length > 3 || !keys.every(k => byKey.has(k))) continue;
    const linked = new Set(keys.map(k => byKey.get(k)));
    if ([...linked].some(a => object && a.object_id && a.object_id !== object)) continue;
    const key = JSON.stringify([parts.action, parts.object_type, parts.target, object]);
    const old = unique.get(key);
    const requires = ctx.externalCapabilities?.has(candidate.requires) ? candidate.requires : null;
    const bound = object ?? [...linked][0]?.object_id;
    const support = grade(ctx, candidate, bound, directiveFor(ctx, parts.action, bound, parts.target));
    if (old && old.support === support) {
      for (const action of linked) old.linked.add(action);
      if (old.requires !== requires) old.requires = null;
      continue;
    }
    if (old?.support === 'supported') continue;
    unique.set(key, { ...parts, object, support, linked, requires, why: candidate.why, facts: [...new Set(candidate.evidence)] });
  }

  // Do not add evidence from duplicated guesses or let duplicate actions vote twice.
  const candidates = [...unique.values()]
    .sort((a, b) => level(b) - level(a))
    .map((row, i) => {
      const id = 'i' + (i + 1);
      const type = projectIntent(row.action, row.object_type, allowed);
      for (const action of row.linked) action.intent_ids.push(id);
      return {
        ...intentRow(id, type, row.object, row.facts, [], row.why, allowed),
        ...components(row),
        ...(row.requires && { requires: row.requires }),
        support: row.support
      };
    });
  const rows = guardRequests(ctx, candidates, actions, evidence.facts, staleSteps);
  // Prefer the step of a uniquely supported goal over an inferred rival.
  // An unlinked immediate step is independent and must not be displaced.
  const primary = primaryIntent({ user_intents: rows });
  if (primary?.support === 'supported' && actions[0]?.intent_ids.length) {
    const index = actions.findIndex(a => a.intent_ids.includes(primary.id));
    if (index > 0) actions.unshift(...actions.splice(index, 1));
  }
  return rows;
}
