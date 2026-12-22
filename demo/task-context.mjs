import { appPrefix } from './app-visits.mjs';
import { foreground, activeAction as action } from './capabilities.mjs';
import { explicitRequest, linkedObject } from './requests.mjs';

// Only stable, typed references can link two visits. Window-local IDs are reused.
const refs = ['conversation_ref', 'order_ref', 'media_ref', 'object_ref', 'name_ref'];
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

export function objectLink(ctx) {
  return linkedObject(ctx, visits(ctx.prefix));
}

export function linkedRequest(ctx, link = objectLink(ctx)) {
  return explicitRequest(ctx, link);
}

export function openSources(prefix) {
  // A completed or cancelled flow must not remain a resume candidate.
  const cutoff = prefix.findLastIndex(ends);
  return new Set(
    prefix
      .slice(cutoff + 1)
      .filter(f => action(f))
      .map(f => f.seq)
  );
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
