import { activeAction, foreground, requestedVerb } from './capabilities.mjs';
import { recordKey } from './identity.mjs';
import { components } from './intents.mjs';
import { publicEntity } from './model-input.mjs';

const clean = value => (typeof value === 'string' ? value.replace(/\s+/g, '') : '');
const name = entity => clean(entity.name) + clean(entity.branch);

// Associate an observed action with a current entity only when the reference is unique.
// Window-local control IDs from the previous screen cannot establish this link.
export function observedEntity(frame, view) {
  const a = activeAction(frame);
  if (!view || !a || a.window !== view.window) return null;
  const region = clean(a.region).replaceAll('·', '');
  const matches = Object.entries(view.entities).filter(([, e]) => {
    if (a.name_ref && e.name_ref !== a.name_ref) return false;
    if (a.object_ref) return a.object_ref === e.object_ref;
    return region && region === name(e);
  });
  return matches.length === 1 ? matches[0][0] : null;
}

// A source can outlive a change of page, app or control IDs. Only stable,
// typed references participate in a cross-view identity check.
const refs = ['object_ref', 'name_ref'];
const conflicts = (a, entity) => refs.some(k => clean(a[k]) && clean(entity[k]) && a[k] !== entity[k]);
const references = (a, entity) => !conflicts(a, entity) && refs.some(k => clean(a[k]) && a[k] === entity[k]);
const utterance = a => a && (a.conversation_ref || a.type === 'copy' || a.type === 'instruction');

export function linkedObject(ctx) {
  const entity = ctx.v?.entities[ctx.entityRef];
  if (!entity) return null;
  const source = ctx.prefix.findLast(f => {
    const a = activeAction(f);
    return ctx.sources.has(f.seq) && f.seq < ctx.last.seq && a?.conversation_ref && references(a, entity);
  });
  return source ? { source, entity, ref: ctx.entityRef } : null;
}

// Share a vocabulary, not the predictor's ranking, proposed answers or history.
export function requestInput(ctx) {
  const entities = Object.entries(ctx.v?.entities ?? {});
  const events = [];
  if (!entities.length) return null;
  for (const frame of ctx.prefix) {
    const a = activeAction(frame);
    if (!ctx.sources.has(frame.seq) || !utterance(a) || !clean(a.region)) continue;
    const text = clean(a.region);
    if (entities.some(([, e]) => text === clean(e.name) || text === name(e))) continue;
    const objects = entities.filter(([, e]) => !conflicts(a, e) &&
      (references(a, e) || (name(e) && text.includes(name(e))) || !refs.some(k => clean(a[k]))));
    if (!objects.length) continue;
    events.push({ seq: frame.seq, text: a.region, source: !!a.conversation_ref, objects: objects.map(([k]) => k) });
  }
  if (!events.length) return null;
  const objects = Object.fromEntries(entities.map(([key, entity]) => {
    const { name, branch, type } = publicEntity(entity);
    const capabilities = ctx.options.filter(c => c.entity_ref === key && requestedVerb(c))
      .map(c => ({ action: requestedVerb(c), label: c.label })).sort((a,b) => a.action.localeCompare(b.action));
    return [key, { name, branch, type, capabilities }];
  }));
  return { events, objects };
}

// Caller-provided structured observations are separate from model proposals.
// Binding detects stale data, it does not authenticate a caller.
export function bindRequestEvidence(ctx, directives) {
  const origins = ctx.prefix.filter(f => ctx.requestInput?.events.some(e => e.seq === f.seq))
    .map(f => [f.seq, f.revision, f.event_at, f.available_at, f.action]);
  const scope = recordKey(ctx.last.session, ctx.last.context.user_ref, origins, ctx.v?.app_id, ctx.v?.entities);
  return { scope, directives };
}

const states = new Set(['affirm', 'deny', 'withdraw', 'uncertain']);
export function readDirectives(ctx, directives) {
  if (!ctx.requestInput || !Array.isArray(directives) || directives.length > 32) return null;
  const rows = [];
  for (const row of directives) {
    const event = ctx.requestInput.events.find(e => e.seq === row?.seq);
    const parts = components(row);
    if (!event || !parts || !states.has(row.state) || !event.objects.includes(row.entity) ||
        !clean(row.quote) || !event.text.includes(row.quote)) continue;
    // Resolve a linguistic reference only against unambiguous live sources.
    const origins = ctx.requestInput.events.filter(e => e.source && e.seq <= event.seq && e.objects.includes(row.entity));
    const reference = row.reference ?? 'unknown';
    if (!['prior', 'distinct', 'unknown'].includes(reference)) continue;
    const recipient_seq = row.recipient_seq ?? (parts.target === 'source' ? event.seq :
      parts.target && reference === 'prior' && origins.length === 1 ? origins[0].seq : null);
    if (recipient_seq != null && (!parts.target || reference === 'distinct' || !origins.some(e => e.seq === recipient_seq))) continue;
    rows.push({ ...parts, recipient_seq, reference, state: row.state, seq: row.seq, object: ctx.objects[row.entity], entity: row.entity });
  }
  rows.sort((a, b) => a.seq - b.seq);
  if (rows.length === directives.length) return rows;
  // An incomplete reading cannot authorize a shortcut or certify a positive.
  const constraints = rows.filter(row => row.state === 'deny' || row.state === 'withdraw');
  return constraints.length ? constraints : null;
}

// The same identity and capability checks apply to both paths.
function groundedRequest(ctx) {
  const affirmations = ctx.directives?.filter(d => d.state === 'affirm');
  if (affirmations?.length !== 1 || ctx.last.context.explicit_action) return null;
  const [row] = affirmations;
  const { action, object_type, target, entity, seq } = row;
  const source = ctx.prefix.find(f => f.seq === seq);
  const object = ctx.v.entities[entity];
  // A split decision on one operation needs corroboration of the recipient
  // from the predictor. The reader alone cannot introduce that step.
  if (action === 'other' || entity !== ctx.entityRef ||
      ctx.directives.some(d => d !== row && d.seq >= seq && d.object === row.object && d.action === action) ||
      source.current_view?.app_id !== foreground(source) || !references(source.action, object)) return null;
  const evidence = [];
  for (const f of ctx.prefix) {
    const a = activeAction(f);
    if (!a || f.seq < seq) continue;
    if (conflicts(a, object)) return null;
    if (!references(a, object) && f !== ctx.last) continue;
    if (a.match !== 'event_source') return null;
    evidence.push(f.seq);
  }
  const choices = ctx.options.filter(c => c.entity_ref === entity && requestedVerb(c) === action);
  if (choices.length !== 1) return null;
  const actions = [choices[0].key];
  const branch = ctx.branches.find(b => b.via === actions[0] &&
    (row.recipient_seq != null ? b.transition === 'resume' && b.seq === row.recipient_seq : b.transition === 'new'));
  if (row.recipient_seq != null && !branch) return null;
  return {
    task: null, entity, actions, evidence, branch: branch?.key,
    intents: [{ action, object_type, entity, target, evidence, support: ctx.providedEvidence ? 'supported' : 'inferred', actions }],
    summary: '已关联到有结构化依据的明确请求。'
  };
}

// Only bound observations may skip the prediction call.
export function explicitRequest(ctx) {
  return ctx.providedEvidence && ctx.directives.length === 1 ? groundedRequest(ctx) : null;
}

// A self-reported support grade has not been validated at this point.
// Preserve existing guesses and steps, without inferring a task or a branch.
export function supplementRequest(ctx, proposal) {
  const { intents, actions } = proposal;
  if (!Array.isArray(intents) || intents.length >= 3) return proposal;
  const request = groundedRequest(ctx);
  if (!request) return proposal;
  const [goal] = request.intents;
  if ((proposal.entity != null && proposal.entity !== goal.entity) || (actions.length && actions[0] !== request.actions[0]) ||
      intents.some(i => i?.action === goal.action && (i.entity == null || i.entity === goal.entity))) return proposal;
  return { ...proposal, intents: [...intents, goal], ...(!actions.length && { actions: request.actions, branch: null }) };
}

// Interpret old, externally supplied context summaries only on matching evidence.
// These are not the hashed records learned by the local behavior ranker.
export function matchesContext(row, ctx, link) {
  if (!link || row.scope !== 'group_place_details') return false;
  if (['app_id', 'app_build', 'page'].some(k => row[k] != null && row[k] !== ctx.v[k])) return false;
  const controls = ctx.options.filter(c => c.entity_ref === link.ref && c.type === 'tap');
  return (
    controls.some(c => requestedVerb(c) === 'navigate') &&
    (row.source === 'personal_L2' ||
      controls.some(c => (row.operation ? c.operation === row.operation : requestedVerb(c) === 'share')))
  );
}

// Incomplete typing and a visible search box can predict a step, not a final goal.
export function localProposal({ prefix, v, last, options, requestInput }) {
  if (requestInput) return null;
  const controls = options.filter(c => c.target_id !== null);
  if (
    !prefix.some(f => f.action) &&
    !v?.page &&
    !Object.keys(v?.entities ?? {}).length &&
    !controls.length &&
    Array.isArray(last.context.ongoing) &&
    !last.context.ongoing.length
  )
    return { task: null, intent: null, actions: [], summary: '缺少可判断的交互。' };
  const a = activeAction(last);
  if (
    !v ||
    a?.type !== 'edit' ||
    a.window !== v.window ||
    !clean(a.region) ||
    last.context.explicit_action ||
    prefix.some(f => foreground(f) !== v.app_id) ||
    controls.some(c => c.type !== 'tap' || !['search', 'suggestion'].includes(c.operation))
  )
    return null;
  const submits = controls.filter(c => c.operation === 'search');
  if (submits.length !== 1 || v.entities[submits[0].entity_ref]?.name !== a.region) return null;
  const same = controls.filter(c => c.operation === 'suggestion' && v.entities[c.entity_ref]?.name === a.region);
  return {
    task: null,
    intent: null,
    evidence: [last.seq],
    entity: submits[0].entity_ref,
    actions: [submits[0].key, ...(same.length === 1 ? [same[0].key] : [])],
    summary: '已输入查询内容，可能继续提交检索。'
  };
}

// Free-form source text is not a habitual choice. A tap may describe an
// unverified utterance if its region is unrelated to the displayed objects.
export function constrained(prefix) {
  return prefix.some(f => {
    const a = activeAction(f);
    if (f.context.explicit_action || utterance(a)) return true;
    if (a?.type !== 'tap' || !clean(a.region) || a.label === a.region) return false;
    const entities = Object.values(f.current_view?.entities ?? {});
    return entities.length > 0 && !entities.some(e => references(a, e) || clean(a.region) === clean(e.name) ||
      clean(a.region).replaceAll('·', '') === name(e));
  });
}
