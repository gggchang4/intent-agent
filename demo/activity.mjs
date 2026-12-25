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
  state.activity = current;
  // Preserve the raw event on both sides of a gap, but never use an
  // unconfirmed crossing as a verified source for a request or a resume.
  for (const n of state.sources) {
    if (!current || !continuousApps(state, n)) state.sources.delete(n);
  }
  state.progress.suspended = state.progress.suspended.filter(n => state.sources.has(n));
}

export function continuousApps(state, start) {
  return state.trajectory.every(t => t.event.seq <= start ||
    (!t.discontinuity && t.delta?.content !== 'gap' && isApp(t.foreground)));
}

// Intent references may include a verified source in a different task, but
// need a current anchor. A scene can only cite this local interval.
export function visibleEvidence(ctx, ids, scene = false) {
  if (!Array.isArray(ids) || !ids.length || !ctx.state.activity) return false;
  const { activity, facts } = ctx.state;
  const here = n => activity.evidence.includes(n);
  if (!ids.every(n => {
    if (!ctx.liveEvents.has(n)) return false;
    // A cropped page supplied no screen evidence. Its retained user action
    // can still be cited. This does not erase the original from local state.
    if (ctx.omitted?.has(n) && ['state_change','wait'].includes(facts.get(n).event.kind)) return false;
    if (here(n)) return true;
    if (scene || !ctx.state.active || !ctx.sources.has(n)) return false;
    return ctx.state.active.evidence.includes(n) || ctx.state.progress.suspended.includes(n);
  })) return false;
  if (scene) return ids.some(n => facts.get(n).origin === facts.get(ctx.last.seq).origin);
  return ids.some(here);
}
