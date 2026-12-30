import { appPrefix, isApp } from './app-visits.mjs';
import { publicView, suppressText } from './model-input.mjs';
import { foreground, activeAction as action } from './capabilities.mjs';
import { allowsDeviceControl } from './ui-observation.mjs';
export { explicitRequest as linkedRequest, linkedObject as objectLink } from './prediction/requests.mjs';

// Only stable, typed references can link two visits. Window-local IDs are reused.
const refs = ['object_ref', 'order_ref', 'media_ref', 'name_ref', 'conversation_ref'];
const closed = new Set(['cancel', 'task_cancelled', 'task_completed', 'order_cancelled', 'order_completed']);
const text = x => typeof x === 'string' && x.trim().length > 0;
const ends = f => closed.has(action(f)?.type);

function anchor(frame) {
  const a = action(frame);
  const v = frame.current_view?.app_id === foreground(frame) ? frame.current_view : null;
  const entries = Object.values(v?.entities ?? {});
  const entity = entries.length === 1 ? entries[0] : null;
  // A control event describes the page the user left. Prefer a unique current object.
  for (const obj of [entity, a]) {
    const kind = refs.find(k => text(obj?.[k]));
    if (kind) return { kind, value: obj[kind] };
  }
  return null;
}

function visits(prefix) {
  const owners = new Set(prefix.map(f => f.context.user_ref).filter(text));
  return owners.size > 1 ? [] : appPrefix(prefix);
}

// The returned object describes observations only, never a probability of task resumption.
export function taskContext(prefix) {
  const path = visits(prefix);
  if (path.length < 2) return null;
  const current = path.pop(),
    previous = path.at(-1);
  const earlier = path.findLast(v => v.app === current.app);
  const context = {
    from_app_id: previous.app,
    entry_seq: current.frames[0].seq,
    source_seq: previous.frames.at(-1).seq,
    return_state: 'first_in_prefix',
    reference_type: null
  };
  if (!earlier) return context;
  const before = earlier.frames.at(-1),
    now = current.frames.at(-1);
  context.previous_visit_seq = before.seq;
  if (ends(before) || current.frames.some(ends)) return { ...context, return_state: 'closed' };
  const left = anchor(before),
    right = anchor(now);
  if (!left || left.kind !== right?.kind) return { ...context, return_state: 'unconfirmed' };
  return {
    ...context,
    reference_type: left.kind,
    return_state: left.value === right.value ? 'same_reference' : 'different_reference'
  };
}

// A tap belongs to the old tree. Never infer the operation from a reused target in the result.
export function previousControl(previous, frame) {
  const a = frame.action, view = previous?.current_view;
  // Image timestamps and synthetic ordinals cannot certify a device event.
  if (!allowsDeviceControl(previous, frame)) return null;
  if (!view || !a || !['event_source', 'hdc_tree'].includes(a.match) || !a.target_id || !view.app_build ||
      previous.seq + 1 !== frame.seq || !(Date.parse(previous.available_at) < Date.parse(frame.event_at)) ||
      view.app_id !== foreground(previous) || view.app_id !== a.app_id ||
      view.id !== a.view || view.window !== a.window || !Object.hasOwn(view.targets, a.target_id) ||
      (frame.current_view?.app_id === view.app_id && frame.current_view.app_build !== view.app_build)) return null;
  const control = view.targets[a.target_id];
  if (!control.actions.includes(a.type) || !text(control.label) || control.label !== a.label) return null;
  const entity = Object.hasOwn(view.entities, control.entity_ref) ? view.entities[control.entity_ref] : null;
  if (refs.some(k => text(a[k]) && text(entity?.[k]) && a[k] !== entity[k])) return null;
  return { control, entity };
}

function signature(f) {
  const v = f.current_view;
  return JSON.stringify([f.context, v?.window, v?.app_build, v?.page, v?.entities, v?.targets,
    v?.visible_order, f.system_actions]);
}

// Rebuild from the normalized prefix. Ordinals live for one snapshot only; a revised or
// withdrawn frame cannot leave behind an alias, task or vote in a process-global cache.
export function sessionState(prefix, objects, entityRef) {
  const ids = new Map(), tasks = new Set(), facts = new Map();
  const liveEvents = new Set(), sources = new Set();
  const last = prefix.at(-1);
  let active = null, justClosed = null;
  function token(obj, fields = refs) {
    const key = fields.find(k => text(obj?.[k]));
    if (!key) return null;
    const value = JSON.stringify([key, obj[key]]);
    if (!ids.has(value)) ids.set(value, 'r' + (ids.size + 1));
    return ids.get(value);
  }

  const signatures = prefix.map(signature);
  const trajectory = prefix.map((frame, i) => {
    const { seq } = frame, app = foreground(frame), a = action(frame), prev = prefix[i - 1];
    const view = frame.current_view?.app_id === app ? frame.current_view : null;
    const items = Object.values(view?.entities ?? {});
    const unidentified = frame.ui && !isApp(app);
    const shown = !unidentified && items.length === 1 ? token(items[0]) : null;
    const hit = previousControl(prev, frame);
    const acted = unidentified ? null : token(hit?.entity) ?? token(a);
    const closing = ends(frame);
    const focus = closing ? acted : shown ?? acted;
    const explicit = unidentified ? null : token(a, ['task_ref']);
    const context = unidentified ? null : token(frame.context, ['task_ref']);
    const tag = explicit ?? context;
    // Structured observations get typed fields from executed(). In older traces
    // keep the original text separate from page and control labels.
    const visible = frame.ui || suppressText(frame) ? null : frame.action;
    const field = visible?.type === 'edit' ? 'input' : visible?.type === 'instruction' ? 'source_text' : null;
    const value = field && typeof visible.region === 'string' ? visible.region : null;
    const label = value && text(visible.label) && visible.label.includes(value) ? null : visible?.label;
    const event = {
      seq, app_id: frame.action?.app_id ?? app, kind: frame.action?.type ?? 'state_change',
      ...(value != null && { [field]: value }),
      fact: [label, !field && visible?.region, view?.page && '当前页面为' + view.page]
        .filter(Boolean).join(' · ') || (value == null ? '系统状态更新' : undefined)
    };
    if (acted) event.acted = acted;
    if (shown) event.shown = shown;
    if (!unidentified && a?.conversation_ref) event.conversation_ref = token(a, ['conversation_ref']);
    if (!unidentified && a?.order_ref) event.has_order = true;
    if (frame === last && entityRef != null) event.object_id = objects[entityRef];
    if (hit?.control.operation) event.operation = hit.control.operation;
    if (prev && app !== foreground(prev)) event.effect = 'foreground';
    else if (!view) event.effect = 'unknown';
    else if (prev?.current_view && prev.current_view.page !== view.page) event.effect = 'page';
    else if (prev && signatures[i - 1] !== signatures[i]) event.effect = 'update';

    // A missing task id is not a new id. Only an unambiguous object can bridge
    // a gap. A new explicit id must never close a different task by association.
    const open = [...tasks];
    const matches = focus ? open.filter(t => t.focus === focus) : [];
    const local = active?.app_id === app ? active : null;
    let task = tag ? open.find(t => t.tag === tag) : focus ? matches[0] : local;
    const ambiguous = (explicit && context && explicit !== context) || (!tag &&
      (matches.length > 1 || (closing && !focus && open.filter(t => t.app_id === app).length > 1)));
    // A passive repeat of the closing view cannot resurrect it or resume a peer.
    if (justClosed && (frame.action || (tag && tag !== justClosed.tag) || app !== foreground(prev) ||
        JSON.stringify(frame.current_view) !== JSON.stringify(prev.current_view))) justClosed = null;
    if (ambiguous || justClosed) {
      // Keep the observation in the trajectory, outside every task's evidence.
      event.change = 'unassigned';
      if (ambiguous && !closing) active = null;
    } else if (closing) {
      if (task) {
        justClosed = task;
        for (const n of task.evidence) { sources.delete(n); liveEvents.delete(n); }
        tasks.delete(task);
        if (task === active) active = null;
        event.thread = task.start;
      }
      event.change = 'closed';
    } else {
      liveEvents.add(seq);
      if (a && isApp(app)) sources.add(seq);
      if (isApp(app) && (view || a)) {
        if (!task && tag && matches.length === 1 && matches[0] === local && !local.tag) {
          task = local;
          task.tag = tag;
        }
        if (!task) {
          task = { tag, start: seq, evidence: [] };
          tasks.add(task);
          event.change = 'start';
        } else if (task !== active) event.change = 'resume';
        active = task;
        task.app_id = app;
        if (focus) task.focus = focus;
        task.evidence.push(seq);
        if (a) task.source = seq;
        event.thread = task.start;
      } else active = null;
    }
    // An exit action can belong to the screen just left. Never cancel a
    // different foreground task or infer an association across this boundary.
    const endedBefore = !!frame.ui && !closing && closed.has(frame.action?.type);
    facts.set(seq, { event, hit, endedBefore });
    return { event, time: frame.event_at, foreground: app, page: view?.page ?? null };
  });
  const current = publicView(last.current_view?.app_id === foreground(last) ? last.current_view : null);
  for (const entity of Object.values(current?.entities ?? {})) {
    const ref = last.ui && !isApp(foreground(last)) ? null : token(entity);
    for (const k of refs) delete entity[k];
    if (ref) entity.ref = ref;
  }
  // Unassigned gestures without an object or bound control are not resumable work.
  const suspended = [...tasks].filter(t => t !== active && t.source != null &&
    (t.tag || t.focus || t.evidence.some(n => facts.get(n).hit)));
  const previous = prefix.at(-2);
  const unchanged = !!previous && !last.action && last.seq === previous.seq + 1 &&
    last.revision === previous.revision && Date.parse(last.event_at) >= Date.parse(previous.event_at) &&
    Date.parse(last.available_at) >= Date.parse(previous.available_at) && signatures.at(-2) === signatures.at(-1) &&
    JSON.stringify(last.current_view) === JSON.stringify(previous.current_view) &&
    !!active && trajectory.at(-1).event.thread === trajectory.at(-2).event.thread;
  // A source conversation can remain pending while its referenced object
  // continues in a different app. This does not establish the recipient.
  const origins = prefix.filter(f => sources.has(f.seq) && f.action.conversation_ref &&
    foreground(f) !== foreground(last)).map(f => f.seq);
  const progress = { active: active?.start ?? null, suspended: [...new Set([...suspended.map(t => t.source), ...origins])] };
  return { trajectory, current, facts, active, progress, unchanged, liveEvents, sources };
}

// The compatibility server reconstructs branches independently. Apply the same
// source check to its snapshots before the contextual ranker consumes them.
export function filterResumes(ctx, raw) {
  const removed = new Set();
  for (const t of raw.suspended_tasks ?? []) {
    if (!t.evidence?.some(seq => ctx.sources.has(seq) && seq < ctx.last.seq)) removed.add(t.id);
  }
  if (!removed.size) return raw;
  const packet = structuredClone(raw);
  packet.suspended_tasks = packet.suspended_tasks.filter(t => !removed.has(t.id));
  packet.next_tasks = packet.next_tasks.filter(t => !removed.has(t.resume_task_id));
  if (removed.has(packet.current_task?.source_task_id)) packet.current_task.source_task_id = null;
  return packet;
}
