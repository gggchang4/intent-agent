import { intentObject, intentVerb } from '../shared/vocabulary.mjs';
import { isApp } from './visits.mjs';
import { recordKey } from '../shared/identity.mjs';
import { publicEntity } from './public.mjs';

const historyMs = 5 * 60_000;
function recent(step, last) {
  if (step.clock === 'ordinal' || last.clock === 'ordinal') return step.clock === last.clock;
  const elapsed = Date.parse(last.time) - Date.parse(step.time);
  return elapsed >= 0 && elapsed <= historyMs;
}

// Only an observed, contiguous interval. Neither this ordinal nor a geometry
// match can become a task_ref, a foreground visit or a device receipt.
export function organizeActivity(state, surfaces) {
  let current = null, previous = null;
  for (const [index, observation] of state.trajectory.entries()) {
    const { event, foreground, before } = observation;
    const { frame, ui, records } = surfaces[index];
    const fact = state.facts.get(event.seq);
    fact.event = event;
    fact.observation = observation;
    const v = frame.current_view;
    const readable = ui.kind === 'window' || ui.kind === 'single_tree';
    const local = foreground == null || foreground === 'unresolved.app';
    const content = records.length || v.page || Object.keys(v.entities).length || event.input || event.source_text;
    fact.readable = readable && !!content && state.liveEvents.has(event.seq) && event.change !== 'unassigned';
    const usable = fact.readable && recent(observation, state.trajectory.at(-1)) && (isApp(foreground) || local);
    // Screen identity is local and deliberately excludes timestamps, transient
    // view IDs and image bytes. A changed image alone has no readable meaning.
    fact.screen = recordKey(foreground, v.app_build, v.page, Object.values(v.entities).map(publicEntity),
      ui.kind, ui.title, ui.size, ui.nodes, ui.modal, ui.ime, ui.overlay, ui.keys);
    const join = current && before != null && previous.observation.foreground === foreground &&
      previous.event.thread === event.thread && event.kind !== 'switch_app';
    if (!usable) current = null;
    else {
      if (!join) current = { start: event.seq, evidence: [] };
      current.evidence.push(event.seq);
      fact.activity = current.start;
    }
    fact.origin = usable && join && !frame.action && previous.screen === fact.screen
      ? previous.origin : event.seq;
    if (fact.origin !== event.seq) event.repeat_of = fact.origin;
    previous = fact;
  }
  // Preserve the raw event on both sides of a gap, but never use an
  // unconfirmed crossing as a verified source for a request or a resume.
  for (const n of state.sources) {
    if (!current || !continuousApps(state, n)) state.sources.delete(n);
  }
  state.progress.suspended = state.progress.suspended.filter(n => state.sources.has(n));
  state.activity = current;
  if (current) current.intent_sources = historyForIntent(state);
}

// A visible handoff can explain an intent without binding tasks or entities.
// Keep the existing source requirements for every operational consumer.
export function contextualOnly(state, n) {
  if (!state.activity || state.activity.evidence.includes(n)) return false;
  return !(state.sources.has(n) && state.active &&
    (state.active.evidence.includes(n) || state.progress.suspended.includes(n)));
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
    if (contextualOnly(ctx.state, seq)) return false;
    const fact = ctx.state.facts.get(seq);
    const hit = fact?.hit;
    return ctx.liveEvents.has(seq) && fact?.event.thread === ctx.state.progress.active &&
      hit?.control.operation === verb && hit.entity?.type === type && fact.event.kind === 'tap' &&
      (hit.control.recipient_type ?? null) === (row.target ?? null) &&
      (!row.object_id || (!!ref && fact.event.acted === ref));
  });
}

const gestures = new Set(['tap', 'long_press', 'swipe', 'enter']);
const interacted = e => gestures.has(e.kind) || !!e.input;

function historyForIntent(state) {
  const { trajectory, facts, liveEvents, activity } = state;
  const last = trajectory.at(-1), past = new Set(), result = [];
  let emptyActions = 0;
  // "before" has already checked the source app, predecessor, user and timestamps.
  // A gesture can substantiate both the screen it acted on and the resulting view.
  for (let i = trajectory.length - 2; i >= 0; i--) {
    const { event, foreground, before } = trajectory[i];
    const next = trajectory[i + 1], n = event.seq;
    if (next.before !== n || facts.get(next.event.seq).endedBefore || next.delta?.content === 'gap' || !liveEvents.has(n) ||
        event.change === 'unassigned' || event.change === 'closed') break;
    if (!recent(trajectory[i], last)) break;
    if (foreground !== next.foreground && (!isApp(foreground) || !isApp(next.foreground)) &&
        !interacted(next.event) && next.event.kind !== 'switch_app') break;
    if (n >= activity.start) continue;
    const fact = facts.get(n);
    // A present but unreadable transition can include a recorded wait.
    // Preserve the existing bound. Neither blank nor absent pages are evidence.
    if (!fact.readable) {
      const waiting = event.kind === 'wait' && before != null &&
        (interacted(trajectory[i - 1].event) || interacted(next.event));
      if ((!gestures.has(event.kind) && !waiting) || ++emptyActions > 2) break;
      continue;
    }
    past.add(fact.activity ?? foreground);
    // Two preceding activities allow one intermediate step or interruption.
    // Strongly linked work remains subject to the session and time boundaries.
    const used = interacted(next.event) || (interacted(event) && (before != null || event.app_id === foreground));
    if (!contextualOnly(state, n) || (past.size <= 2 && used)) result.push(n);
  }
  return result.reverse();
}

export function continuousApps(state, start) {
  return state.trajectory.every(t => t.event.seq <= start ||
    (!state.facts.get(t.event.seq).endedBefore && !t.discontinuity && t.delta?.content !== 'gap' && isApp(t.foreground)));
}

// Use the same scope on the wire and on receipt. Cropping removes a passive
// screen as evidence, but leaves an observed action (e.g. an edit) intact.
export function visibleActivity(activity, trajectory, omitted) {
  if (!activity || !omitted) return activity;
  const cropped = new Set(omitted);
  const originals = new Set();
  for (const { event } of trajectory) {
    if (event.input || event.source_text) originals.add(event.seq);
  }
  const retained = n => !cropped.has(n) || originals.has(n);
  return { ...activity, evidence: activity.evidence.filter(retained),
    intent_sources: activity.intent_sources.filter(retained) };
}

export function inScope(scope, ids, scene = false) {
  return !!scope && Array.isArray(ids) && ids.length > 0 &&
    Array.from(ids).every(n => scope.evidence.includes(n) || (!scene && scope.intent_sources.includes(n)));
}

export function visibleEvidence(ctx, ids, scene = false) {
  const { activity, trajectory, facts } = ctx.state;
  const scope = visibleActivity(activity, trajectory, ctx.omitted);
  if (!inScope(scope, ids, scene)) return false;
  if (scene) return ids.some(n => facts.get(n).origin === facts.get(ctx.last.seq).origin);
  return ids.some(n => scope.evidence.includes(n));
}
