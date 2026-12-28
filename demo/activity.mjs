import { isApp } from './app-visits.mjs';
import { recordKey } from './identity.mjs';
import { publicEntity } from './model-input.mjs';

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
    const usable = readable && content && (isApp(foreground) || local) &&
      state.liveEvents.has(event.seq) && event.change !== 'unassigned';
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
  if (current) {
    const { active, sources, liveEvents, progress } = state;
    current.intent_sources = active ? [...sources].filter(n =>
      liveEvents.has(n) && !current.evidence.includes(n) &&
      (active.evidence.includes(n) || progress.suspended.includes(n))) : [];
  }
  state.activity = current;
}

export function continuousApps(state, start) {
  return state.trajectory.every(t => t.event.seq <= start ||
    (!t.discontinuity && t.delta?.content !== 'gap' && isApp(t.foreground)));
}

// Use the same scope on the wire and on receipt. Cropping removes a passive
// screen as evidence, but leaves an observed action (e.g. an edit) intact.
export function visibleActivity(activity, trajectory, omitted) {
  if (!activity || !omitted) return activity;
  const hidden = new Set(omitted);
  for (const { event } of trajectory) {
    if (event.kind !== 'state_change' && event.kind !== 'wait') hidden.delete(event.seq);
  }
  const visible = n => !hidden.has(n);
  return { ...activity, evidence: activity.evidence.filter(visible),
    intent_sources: activity.intent_sources.filter(visible) };
}

export function visibleEvidence(ctx, ids, scene = false) {
  const { activity, trajectory, facts } = ctx.state;
  if (!Array.isArray(ids) || !ids.length || !activity) return false;
  const scope = visibleActivity(activity, trajectory, ctx.omitted);
  const here = n => scope.evidence.includes(n);
  if (!ids.every(n => here(n) || (!scene && scope.intent_sources.includes(n)))) return false;
  if (scene) return ids.some(n => facts.get(n).origin === facts.get(ctx.last.seq).origin);
  return ids.some(here);
}
