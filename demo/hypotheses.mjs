import { recordKey } from './identity.mjs';
import { continuousApps, contextualOnly, visibleEvidence } from './activity.mjs';
import { components, directiveFor, guardRequests, sourceOf } from './intents.mjs';
import { expanded, projectIntent } from './vocabulary.mjs';

const terminal = status => ['withdrawn', 'completed'].includes(status);
const lastOf = list => list.length ? Math.max(...list) : -1;

// Snapshot ordinals (obj_1, node 7, etc.) are never cross-view identities.
// Require a unique stable typed reference. Otherwise the binding dies with
// the view. A null binding means a category, not a claim about an entity.
function bindings(ctx) {
  const byId = new Map(), byKey = new Map();
  for (const [name, id] of Object.entries(ctx.objects)) {
    const e = ctx.v.entities[name];
    const refs = ['object_ref', 'order_ref', 'media_ref', 'conversation_ref']
      .filter(k => typeof e[k] === 'string' && e[k].trim()).map(k => [k, e[k]]);
    const scope = refs.length ? refs : [ctx.last.seq, ctx.last.revision, name];
    const key = recordKey(ctx.v.app_id, ctx.v.app_build, e.type, scope);
    byId.set(id, key);
    byKey.set(key, byKey.has(key) ? null : id);
  }
  return { byId, byKey };
}

// A user may veto a goal before it is ever proposed. Preserve only scoped
// negative checks, never an affirmative instruction or a previous model label.
// Rebinding requires both the same live utterance and a unique current entity.
export function applyVetoes(turn, ctx) {
  const { byId, byKey } = bindings(ctx);
  const readings = ctx.directives ?? [];
  for (const row of readings) {
    const binding = byId.get(row.object);
    if (!binding || !byKey.get(binding)) continue;
    const key = recordKey(binding, row.action, row.object_type, row.target);
    const old = turn.vetoes.get(key);
    if (row.state === 'affirm' && old && row.seq > old.seq) turn.vetoes.delete(key);
    if (['deny', 'withdraw'].includes(row.state) && (!old || row.seq > old.seq)) {
      turn.vetoes.set(key, { ...components(row), seq: row.seq, state: row.state, binding });
    }
  }
  const carry = [];
  for (const [key, veto] of turn.vetoes) {
    if (!ctx.liveEvents.has(veto.seq)) {
      turn.vetoes.delete(key);
      continue;
    }
    const object = byKey.get(veto.binding);
    if (!object || !ctx.sources.has(veto.seq)) continue;
    const entity = Object.keys(ctx.objects).find(k => ctx.objects[k] === object);
    if (!ctx.requestInput?.events.some(e => e.seq === veto.seq && e.objects.includes(entity))) continue;
    if (readings.some(r => r.seq === veto.seq && r.object === object && r.action === veto.action &&
        r.target === veto.target && r.state === veto.state)) continue;
    carry.push({ ...components(veto), seq: veto.seq, state: veto.state, object, entity });
  }
  if (carry.length) ctx.directives = [...readings, ...carry].sort((a,b) => a.seq - b.seq);
}

function change(turn, h, status, reason) {
  if (status !== h.status || reason !== h.reason) turn.changes.push({ id: h.id, status, reason });
  h.status = status;
  h.reason = reason;
  if (status !== 'active') h.rank = null;
  if (terminal(status) || status === 'conflict') h.description = null;
}

function mergeEvidence(ctx, first, more) {
  const origins = new Set(), result = [];
  for (const seq of [...first, ...more]) {
    const origin = ctx.state.facts.get(seq).origin;
    if (origins.has(origin)) continue;
    origins.add(origin);
    result.push(seq);
  }
  return result.sort((a, b) => a - b);
}

function sameActivity(ctx, h) {
  const { activity, active } = ctx.state;
  if (!activity || ctx.last.ui.app_id !== h.app) return false;
  if (h.activity === activity.start) return true;
  // Re-entering an app is insufficient. Resume only a tracked, uniquely
  // referenced thread, never an unknown package or an unobserved gap.
  if (h.thread == null || active?.start !== h.thread || !(active.tag || active.focus)) return false;
  return continuousApps(ctx.state, h.activity);
}

function refresh(turn, ctx, h, objects) {
  const { state } = ctx;
  h.currentObject = null;
  if (terminal(h.status)) return;
  const closure = state.trajectory.find(t => t.event.seq > lastOf(h.evidence) &&
    t.event.change === 'closed' && (t.event.thread === h.thread ||
      (h.thread == null && t.event.thread == null && t.foreground === h.app &&
        state.facts.get(t.before)?.activity === h.activity)));
  if (closure || h.evidence.some(n => !ctx.liveEvents.has(n))) {
    if (closure) h.conflicts = mergeEvidence(ctx, h.conflicts, [closure.event.seq]);
    return change(turn, h, closure?.event.kind.endsWith('completed') ? 'completed' : 'withdrawn', 'closed');
  }
  if (!sameActivity(ctx, h)) return change(turn, h, 'paused', 'activity_changed');
  if ((h.contextual || h.description) && (!visibleEvidence(ctx, h.evidence) ||
      h.evidence.some(n => ctx.omitted?.has(n))))
    return change(turn, h, 'paused', 'history_unavailable');
  h.currentObject = objects.byKey.get(h.binding) ?? null;
  if (h.binding && !h.currentObject) return change(turn, h, 'paused', 'object_unconfirmed');
  const directive = directiveFor(ctx, h.action, h.currentObject, h.target);
  if (directive === false) {
    const denied = ctx.directives.filter(d => d.action === h.action && (!h.currentObject || d.object === h.currentObject)
      && ['deny','withdraw'].includes(d.state) && (!d.target || d.target === h.target));
    h.conflicts = mergeEvidence(ctx, h.conflicts, denied.map(d => d.seq));
    return change(turn, h, 'withdrawn', 'directive');
  }
  if (h.conflicts.length) return change(turn, h, 'conflict', 'contrary_evidence');
  const anchor = lastOf(h.evidence);
  const relevant = state.trajectory.filter(t => t.foreground === h.app && (h.thread == null
    ? state.facts.get(t.event.seq).activity === h.activity : t.event.thread === h.thread));
  const lastInput = relevant.findLast(t => t.event.seq <= anchor && t.event.input != null);
  const changed = relevant.some(t => t.event.seq > anchor && t.event.kind === 'edit' &&
    (t.event.input == null || t.event.input !== lastInput?.event.input));
  if (changed) return change(turn, h, 'paused', 'input_changed');
  if (relevant.some(t => t.event.seq > anchor && (t.event.source_text != null || t.event.kind === 'instruction')) && !directive)
    return change(turn, h, 'paused', 'request_unresolved');
  if (h.status === 'paused') change(turn, h, 'active', 'resumed');
}

function remember(turn, ctx, row, objects, contrary = []) {
  const parts = components(row), activity = ctx.state.activity;
  if (!parts || !activity) return null;
  const binding = objects.byId.get(row.object_id) ?? null;
  // Ambiguous stable references cannot create a reusable object binding.
  if (binding && !objects.byKey.get(binding)) return null;
  const thread = ctx.state.progress.active;
  const source = sourceOf(ctx, row);
  if (source === undefined) return null;
  const scope = [ctx.last.ui.app_id, thread, thread == null ? activity.start : null,
    parts.object_type, parts.target, binding, source];
  const key = recordKey(...scope, parts.action);
  // Exact matches may reuse their evidence. Different wording carries
  // no evidence, support or permission across turns.
  const variant = row.description ? recordKey(...scope, row.description) : null;
  const matches = item => (item.key === key || (variant && item.variant === variant)) && sameActivity(ctx, item) &&
    (binding || item.reason !== 'input_changed' || row.evidence.some(n => item.evidence.includes(n)));
  // A scoped conflict invalidates only that purpose. A conflict without
  // a grounded distinction blocks the entire binding, including later rewordings.
  const applies = item => matches(item) && (item.variant === variant ||
    (!variant && contrary.length) || (!item.variant && item.conflicts.length));
  let h = turn.bank.findLast(applies);
  const newSource = row.evidence.some(seq => ctx.state.facts.get(seq).origin > turn.considered);
  const newConflict = contrary.some(seq => ctx.state.facts.get(seq).origin > turn.considered);
  if (!h && !newSource && !newConflict) return null;
  if (contrary.length && !newConflict && !newSource) return null;
  if (h && !contrary.length && (terminal(h.status) || h.conflicts.length)) {
    const positive = directiveFor(ctx, h.action, row.object_id, h.target);
    if (!positive || positive.seq <= lastOf(h.conflicts) || !row.evidence.includes(positive.seq)) return null;
    h.conflicts = [];
  }
  if (!h || (contrary.length && !variant && h.variant)) {
    h = { key, variant, id: 'h' + (++turn.serial), ...parts, activity: activity.start, thread,
      app: ctx.last.ui.app_id, binding, evidence: [], conflicts: [], support: 'inferred' };
    turn.bank.push(h);
  }
  if (!contrary.length && h.action !== parts.action) {
    // Never bind links for a new action to old evidence or stronger support.
    if (!newSource) return null;
    h.key = key;
    h.action = parts.action;
    h.evidence = [];
  }
  // A new sentence stands on its own citations. Combining older receipts
  // remains useful only for legacy code-only hypotheses.
  const contextual = row.evidence.some(n => contextualOnly(ctx.state, n));
  const prior = h.contextual || contextual || (newSource && row.description) ? [] : h.evidence;
  const evidence = mergeEvidence(ctx, prior, row.evidence);
  const independent = newSource && evidence.length > prior.length;
  if (independent || contrary.length) {
    h.evidence = evidence;
    h.contextual = contextual;
  }
  h.currentObject = row.object_id ?? null;
  if (contrary.length) {
    for (const item of turn.bank) if (applies(item) && !terminal(item.status)) {
      item.conflicts = mergeEvidence(ctx, item.conflicts, contrary);
      change(turn, item, 'conflict', 'contrary_evidence');
    }
    return null;
  }
  if (independent) {
    // A new guess cannot borrow a stronger grade from an earlier turn.
    h.support = row.support;
    h.description = row.description;
    change(turn, h, 'active', h.status ? 'updated' : 'new');
  }
  refresh(turn, ctx, h, objects);
  if (h.status !== 'active') return null;
  const checked = guardRequests(ctx, [{
    ...row, evidence: h.evidence, support: h.support, description: h.description
  }], [], [])[0];
  if (!checked) return null;
  return { h, independent, row: checked };
}

function retained(ctx, h) {
  const type = projectIntent(h.action, h.object_type, expanded);
  const candidate = { id: h.id, ...components(h), intent_type: type, object_id: h.currentObject,
    evidence: h.evidence, support: h.support, memory_refs: [], description: h.description };
  // Recheck original references and support. Never inherit an action link,
  // model rationale, memory reference, receiver permission or a control ID.
  return guardRequests(ctx, [candidate], [], [])[0];
}

export function reconcile(turn, ctx, packet, review) {
  const objects = bindings(ctx);
  if (turn.scene && (!ctx.state.activity || ctx.state.facts.get(ctx.last.seq).origin !== turn.scene.origin))
    turn.scene = null;
  for (const h of turn.bank) refresh(turn, ctx, h, objects);
  for (const row of review?.conflicts ?? []) {
    remember(turn, ctx, { ...row, object_id: row.entity == null ? null : ctx.objects[row.entity] }, objects, row.conflicts);
  }
  const fresh = new Map();
  for (const row of packet?.user_intents ?? []) {
    const item = remember(turn, ctx, row, objects);
    if (item) fresh.set(item.h.id, item);
  }
  // A proposal describes the whole current set, not additions to earlier
  // guesses. Replace on independent evidence, including an explicit empty
  // answer on a new observation. A conflict alone only retracts its target.
  const abstained = packet && ctx.state.activity && !review.proposal.intents.length &&
    !review.conflicts.length && !review.issues.some(k => k === 'intent' || k === 'intent.description') &&
    ctx.state.facts.get(ctx.last.seq).origin > turn.considered;
  const replace = abstained || [...fresh.values()].some(item => item.independent);
  // A failed validation must leave the same observation open for a
  // corrected reply. An accepted judgment consumes it exactly once.
  if (replace || review?.conflicts?.length) turn.considered = ctx.last.seq;
  if (replace) {
    turn.bank = turn.bank.filter(h => {
      if (fresh.has(h.id) || (h.status !== 'active' && h.reason !== 'object_unconfirmed')) return true;
      change(turn, h, 'expired', 'replaced');
      return false;
    });
  }
  // On failure or an equivalent refresh, use only the still-valid last
  // judgment. A bare category cannot bypass a more specific conflict.
  const specific = new Set(turn.bank.filter(h => h.variant &&
    (h.status === 'active' || h.status === 'conflict')).map(h => h.key));
  const eligible = [];
  for (const h of turn.bank) {
    if (h.status !== 'active' || (!h.variant && specific.has(h.key))) continue;
    const item = fresh.get(h.id);
    // On a changed screen, the last sentence is at most a model hint.
    // Do not deliver it as the current goal without a verified common thread.
    if (!item && h.description && ctx.state.facts.get(ctx.last.seq).origin > turn.considered &&
        !h.currentObject && !(ctx.state.active?.tag && h.thread === ctx.state.active.start)) continue;
    const row = item?.row ?? retained(ctx, h);
    if (!row) continue;
    h.effective = row.support;
    eligible.push({ h, row, origin: item?.independent ? 'current' : 'retained',
      order: replace ? row.rank : h.rank });
  }
  const rows = eligible.sort((a,b) => a.order - b.order).slice(0,3).map(({ h, row, origin }, i) => {
    h.rank = i + 1;
    return { ...row, id: h.id, rank: h.rank, origin };
  });
  if (packet) {
    packet.user_intents = rows;
    // A proposal's i1 may describe a different purpose on the next turn.
    // Preserve the hypothesis identity across reordering and retained rows.
    const ids = new Map([...fresh.values()].map(({ h, row }) => [row.id, h.id]));
    for (const a of packet.next_actions) a.intent_ids = a.intent_ids.map(id => ids.get(id));
    for (const t of packet.next_tasks) if (t.intent_id) t.intent_id = ids.get(t.intent_id);
    // Never recycle an action attached to a rejected or displaced goal.
    if (packet.next_actions.some(a => a.intent_ids.some(id => !rows.some(r => r.id === id)))) {
      packet.next_actions = [];
      packet.next_tasks = [];
      packet.basis = { action: 'abstained' };
    }
  }
  return rows;
}
