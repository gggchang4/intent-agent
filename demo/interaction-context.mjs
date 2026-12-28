import { isApp } from './app-visits.mjs';
import { continuous, executed, readSurface } from './ui-observation.mjs';
import { organizeActivity, visibleActivity } from './activity.mjs';

// A transport frame holds compact node tuples. The model receives named fields,
// occurrence-local node numbers and app identity independent of hit confidence.
export function readSurfaces(prefix) {
  if (!prefix.some((f) => f.ui !== undefined)) return null;
  return prefix.map(readSurface);
}

function surface(s) {
  const { ui } = s;
  return {
    seq: ui.seq,
    app_status: isApp(ui.app_id) ? 'identified' : 'unconfirmed',
    ...(ui.title && { title: ui.title }),
    surface: ui.kind,
    size: ui.size,
    modal: ui.modal,
    keyboard: ui.ime === null ? null : !!ui.ime.length,
    ...(ui.ime?.length && { keyboard_bounds: ui.ime }),
    ...(ui.overlay.length && { system_bounds: ui.overlay })
  };
}

const order = (a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0] || a.node - b.node;
function item(n, detailed) {
  return {
    node: n.node,
    ...(n.parent != null && { parent: n.parent }),
    ...(n.ancestor != null && { ancestor: n.ancestor }),
    ...(detailed && { role: n.role, box: n.box }),
    ...n.fields,
    ...(n.state.length && { state: n.state }),
    ...(n.can.length && { can: n.can })
  };
}
function past(s) {
  // Repeated labels retain their individual positions, even in older summaries.
  const ordered = s.records.toSorted(order);
  const annotated = ordered.filter((n) => n.state.length);
  const locations = new Map();
  for (const n of ordered) {
    if (n.state.length) continue;
    for (const word of n.words) {
      if (!locations.has(word)) locations.set(word, []);
      locations.get(word).push({ node: n.node, parent: n.parent });
    }
  }
  const texts = [],
    repeated = [];
  for (const [text, at] of locations) {
    if (at.length === 1) texts.push(text);
    else repeated.push({ text, at });
  }
  return {
    ...surface(s),
    texts,
    ...(repeated.length && { repeated }),
    ...(annotated.length && { states: annotated.map((n) => item(n, false)) })
  };
}
function page(s, detailed) {
  return { ...surface(s), items: s.records.toSorted(order).map((n) => item(n, detailed)) };
}

function different(from, to) {
  return from.records.filter((n) => n.words.some((w) => !to.terms.has(w))).map((n) => n.node);
}
function marked(s) {
  return s.records.filter((n) => n.state.length);
}
function stateChange(from, to) {
  // Exact observations only. A disappearing state does not prove that an object was toggled.
  const key = (n) => JSON.stringify([n.words, n.state]);
  const other = new Map();
  for (const n of marked(to)) other.set(key(n), (other.get(key(n)) ?? 0) + 1);
  return marked(from)
    .filter((n) => {
      const k = key(n),
        count = other.get(k);
      if (!count) return true;
      other.set(k, count - 1);
      return false;
    })
    .map((n) => n.node);
}
function changes(before, after, detailed) {
  const a = before.ui,
    b = after.ui;
  const result = {
    ...(a.app_id !== b.app_id && {
      foreground: isApp(a.app_id) && isApp(b.app_id) ? 'changed' : 'evidence_changed'
    }),
    ...(a.ime &&
      b.ime &&
      !!a.ime.length !== !!b.ime.length && { keyboard: b.ime.length ? 'appeared' : 'disappeared' }),
    ...(a.modal != null &&
      b.modal != null &&
      a.modal !== b.modal && { modal: b.modal ? 'appeared' : 'disappeared' }),
    ...(b.tree_bytes && { app_tree_bytes: b.tree_bytes }),
    ...(b.image_bytes && { image_bytes: b.image_bytes })
  };
  if ([a, b].some((x) => x.kind === 'shifted' || x.kind === 'no_window'))
    return { ...result, content: 'gap' };
  const added = different(after, before),
    removed = different(before, after);
  const incoming = stateChange(after, before),
    outgoing = stateChange(before, after);
  if (detailed) {
    result.new_text_at = added;
    result.lost_text_at = removed;
    if (incoming.length) result.new_state_at = incoming;
    if (outgoing.length) result.lost_state_at = outgoing;
  } else {
    result.text_nodes_added = added.length;
    result.text_nodes_lost = removed.length;
    if (incoming.length || outgoing.length) result.state_nodes_changed = [outgoing.length, incoming.length];
  }
  return result;
}

export function interactionContext(surfaces, state) {
  const last = surfaces.at(-1);
  const current = { ...state.current, ...page(last, true) };
  let previousSnapshot, originalSeq;
  const trajectory = surfaces.map((s, i) => {
    const { ui, frame } = s;
    const prior = surfaces[i - 1];
    const before = continuous(prior, s) ? prior : null;
    const fact = state.facts.get(frame.seq);
    const { seq, app_id, thread, change, acted, shown, conversation_ref, has_order, operation } = fact.event;
    const event = {
      seq,
      app_id,
      ...executed(before, s, fact),
      thread,
      change,
      acted,
      shown,
      conversation_ref,
      has_order,
      ...(operation && { operation })
    };
    const detailed = s === last;
    let after;
    if (detailed) after = { ref: 'current_view' };
    else if (i === surfaces.length - 2) after = page(s, false);
    else {
      const full = past(s);
      const { seq: ignored, ...content } = full;
      const snapshot = JSON.stringify(content);
      if (before && before.ui.app_id === ui.app_id && previousSnapshot === snapshot)
        after = { ...surface(s), same_summary_as: originalSeq };
      else {
        previousSnapshot = snapshot;
        originalSeq = seq;
        after = full;
      }
    }
    return {
      event,
      page: frame.current_view.page ?? null,
      foreground: ui.app_id,
      clock: ui.clock,
      ...(ui.clock === 'ordinal' ? {} : { time: frame.event_at }),
      before: before?.frame.seq ?? null,
      after,
      ...(before && { delta: changes(before, s, detailed) }),
      ...(!before && (prior || ui.before) && { discontinuity: true })
    };
  });
  // One event per seq, shared by the verifier, local state and model projection.
  // The compatibility thread and its strong device receipt remain separate.
  state.current = current;
  state.trajectory = trajectory;
  organizeActivity(state, surfaces);
  return { observation_version: 1, current_view: current, trajectory, local_activity: state.activity };
}

// A separate provider budget, not the HTTP body limit and not a token estimate.
// Drop only historical page detail. Never truncate an action, a current view or a quoted input.
export const userBudgetBytes = 48000;
export function fitUserMessage(input, limit = userBudgetBytes) {
  const bytes = () => Buffer.byteLength(JSON.stringify(input));
  if (bytes() <= limit) return true;
  // Optional model hypotheses never displace observations or survive cropping.
  if (input.previous_goal) {
    delete input.previous_goal;
    if (bytes() <= limit) return true;
  }
  const omitted = (input.omitted_history_views = []);
  const history = input.trajectory.slice(0, -1);
  for (const row of history) {
    const view = row.after;
    if (!view.items && !view.texts && !view.states && !view.same_summary_as) continue;
    const { items, texts, repeated, states, same_summary_as, ...kept } = view;
    row.after = { ...kept, omitted: true };
    omitted.push(row.event.seq);
    for (const follow of history) {
      if (follow.after.same_summary_as === row.event.seq) {
        delete follow.after.same_summary_as;
        follow.after.omitted = true;
        omitted.push(follow.event.seq);
      }
    }
    input.local_activity = visibleActivity(input.local_activity, input.trajectory, omitted);
    const delta = input.trajectory.at(-1).delta;
    if (view.items && delta) {
      // Node references to the omitted side must not dangle.
      const counts = { ...delta };
      for (const [from, to] of [
        ['lost_text_at', 'text_nodes_lost'],
        ['lost_state_at', 'state_nodes_lost']
      ]) {
        if (delta[from]) {
          counts[to] = delta[from].length;
          delete counts[from];
        }
      }
      input.trajectory.at(-1).delta = counts;
    }
    if (bytes() <= limit) return true;
  }
  return false;
}
